/**
 * MeshCore companion client: owns a transport, runs the connection sequence
 * (DEVICE_QUERY -> APP_START -> SET_DEVICE_TIME -> GET_CONTACTS), serialises
 * commands (the protocol is synchronous: one command, wait for its response),
 * and fans parsed events out to the UI.
 *
 * Transport notes:
 *  - BLE: each write/notification is one complete payload (no framing header).
 *  - Serial/USB/TCP: payloads are wrapped with encodeSerialFrame() on send and
 *    run through SerialFrameParser on receive. (USB transport is not wired in
 *    v0.1 — the parser/encoder are here and unit-tested for when it lands.)
 */

import {
  buildAppStart,
  buildDeviceQuery,
  buildGetBattAndStorage,
  buildGetContacts,
  buildSendChannelTxtMsg,
  buildSendSelfAdvert,
  buildSendTxtMsg,
  buildSetAdvertName,
  buildSetDeviceTime,
  buildSyncNextMessage,
  parsePayload,
  type Contact,
  type DeviceInfo,
  type MeshCoreEvent,
  type SelfInfo,
} from './protocol';

export interface MeshTransport {
  /** Write one complete payload to the radio. */
  write(payload: Uint8Array): Promise<void>;
  /** Subscribe to inbound payloads. Returns an unsubscribe function. */
  onPayload(cb: (payload: Uint8Array) => void): () => void;
  /** Subscribe to link-down events. Returns an unsubscribe function. */
  onDisconnect(cb: () => void): () => void;
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected';

type EventListener = (ev: MeshCoreEvent) => void;

interface PendingCommand {
  /** Response kinds that complete this command. */
  accept: (ev: MeshCoreEvent) => boolean;
  resolve: (ev: MeshCoreEvent) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const COMMAND_TIMEOUT_MS = 8000;

export class MeshCoreClient {
  state: ConnectionState = 'disconnected';
  selfInfo: SelfInfo | null = null;
  deviceInfo: DeviceInfo | null = null;
  contacts: Contact[] = [];

  private transport: MeshTransport | null = null;
  private listeners = new Set<EventListener>();
  private stateListeners = new Set<(s: ConnectionState) => void>();
  private pending: PendingCommand | null = null;
  private queue: Array<() => void> = [];
  private unsubs: Array<() => void> = [];
  private collectingContacts: Contact[] | null = null;

  onEvent(cb: EventListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  onState(cb: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }
  private setState(s: ConnectionState) {
    this.state = s;
    for (const cb of this.stateListeners) cb(s);
  }

  /** Attach a connected transport and run the protocol connection sequence. */
  async attach(transport: MeshTransport): Promise<void> {
    this.detach(false);
    this.transport = transport;
    this.setState('connecting');
    this.unsubs.push(
      transport.onPayload((payload) => this.handlePayload(payload)),
      transport.onDisconnect(() => this.handleDisconnect()),
    );
    try {
      // 1. Device query — firmware + protocol version negotiation.
      const devEv = await this.command(buildDeviceQuery(), (ev) => ev.kind === 'deviceInfo');
      if (devEv.kind === 'deviceInfo') this.deviceInfo = devEv.info;
      // 2. App start — node identity, radio config, name.
      const selfEv = await this.command(
        buildAppStart('Swarm Hub'),
        (ev) => ev.kind === 'selfInfo' || ev.kind === 'err',
      );
      if (selfEv.kind === 'selfInfo') this.selfInfo = selfEv.info;
      // 3. Sync the radio's clock to the phone (best effort).
      await this.command(buildSetDeviceTime(Math.floor(Date.now() / 1000)), (ev) => ev.kind === 'ok' || ev.kind === 'err' || ev.kind === 'currTime').catch(() => undefined);
      this.setState('connected');
      // 4. Pull the contact list (best effort — an empty radio just returns none).
      await this.refreshContacts().catch(() => undefined);
      // 5. Drain any queued offline messages.
      await this.syncNextMessage().catch(() => undefined);
    } catch (err) {
      this.detach();
      throw err;
    }
  }

  detach(notify = true): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.transport = null;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error('Disconnected'));
      this.pending = null;
    }
    this.queue = [];
    this.selfInfo = null;
    this.deviceInfo = null;
    this.contacts = [];
    if (notify) this.setState('disconnected');
  }

  private handleDisconnect(): void {
    this.detach();
  }

  private handlePayload(payload: Uint8Array): void {
    const ev = parsePayload(payload);

    // Contact-list collection is a multi-frame conversation.
    if (ev.kind === 'contactsStart') {
      this.collectingContacts = [];
    } else if (ev.kind === 'contact' && this.collectingContacts) {
      this.collectingContacts.push(ev.contact);
    } else if (ev.kind === 'endOfContacts' && this.collectingContacts) {
      this.contacts = this.collectingContacts;
      this.collectingContacts = null;
    }
    if (ev.kind === 'pushNewAdvert') {
      const idx = this.contacts.findIndex((c) => c.publicKeyHex === ev.contact.publicKeyHex);
      if (idx >= 0) this.contacts[idx] = ev.contact;
      else this.contacts.push(ev.contact);
    }

    // Complete a pending command if this event answers it. Push codes
    // (>= 0x80) never complete commands — they are delivered to listeners too.
    if (this.pending && this.pending.accept(ev)) {
      const p = this.pending;
      this.pending = null;
      clearTimeout(p.timer);
      p.resolve(ev);
      this.pumpQueue();
    }
    for (const cb of this.listeners) cb(ev);

    // A MSG_WAITING push means the radio has queued offline messages — drain.
    if (ev.kind === 'pushMsgWaiting' && this.state === 'connected') {
      void this.syncNextMessage().catch(() => undefined);
    }
  }

  /** Send one command and wait for its matching response (protocol is synchronous). */
  private command(payload: Uint8Array, accept: (ev: MeshCoreEvent) => boolean): Promise<MeshCoreEvent> {
    return new Promise((resolve, reject) => {
      const run = () => {
        if (!this.transport) {
          reject(new Error('Not connected'));
          return;
        }
        const timer = setTimeout(() => {
          if (this.pending?.resolve === resolve) {
            this.pending = null;
            reject(new Error('Radio did not respond in time'));
            this.pumpQueue();
          }
        }, COMMAND_TIMEOUT_MS);
        this.pending = { accept, resolve, reject, timer };
        this.transport.write(payload).catch((err) => {
          if (this.pending?.resolve === resolve) {
            clearTimeout(timer);
            this.pending = null;
            reject(err instanceof Error ? err : new Error(String(err)));
            this.pumpQueue();
          }
        });
      };
      if (this.pending) this.queue.push(run);
      else run();
    });
  }

  private pumpQueue(): void {
    const next = this.queue.shift();
    if (next) next();
  }

  // -------------------------------------------------------------------------
  // Public commands
  // -------------------------------------------------------------------------

  async refreshContacts(): Promise<Contact[]> {
    await this.command(buildGetContacts(0), (ev) => ev.kind === 'endOfContacts' || ev.kind === 'err');
    return this.contacts;
  }

  /** Ask for the next queued offline message; resolves when the queue is empty. */
  async syncNextMessage(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const ev = await this.command(
        buildSyncNextMessage(),
        (e) => e.kind === 'contactMsg' || e.kind === 'channelMsg' || e.kind === 'noMoreMessages' || e.kind === 'err',
      );
      if (ev.kind === 'noMoreMessages' || ev.kind === 'err') return;
      // contactMsg / channelMsg already fanned out to listeners by handlePayload.
    }
  }

  /** Send a direct text message to a contact. Resolves with the radio's SENT frame. */
  async sendText(contact: Contact, text: string): Promise<void> {
    const ev = await this.command(
      buildSendTxtMsg({ destPubKeyPrefix: contact.publicKey.slice(0, 6), text }),
      (e) => e.kind === 'sent' || e.kind === 'err',
    );
    if (ev.kind === 'err') throw new Error('Radio refused the message');
  }

  async sendChannelText(channelIdx: number, text: string): Promise<void> {
    const ev = await this.command(
      buildSendChannelTxtMsg({ channelIdx, text }),
      (e) => e.kind === 'sent' || e.kind === 'err',
    );
    if (ev.kind === 'err') throw new Error('Radio refused the channel message');
  }

  async sendSelfAdvert(flood = true): Promise<void> {
    await this.command(buildSendSelfAdvert(flood), (ev) => ev.kind === 'ok' || ev.kind === 'err').catch(() => undefined);
  }

  async setAdvertName(name: string): Promise<void> {
    await this.command(buildSetAdvertName(name), (ev) => ev.kind === 'ok' || ev.kind === 'err');
    if (this.selfInfo) this.selfInfo = { ...this.selfInfo, name };
  }

  async getBattAndStorage(): Promise<{ batteryMv: number } | null> {
    const ev = await this.command(
      buildGetBattAndStorage(),
      (e) => e.kind === 'battAndStorage' || e.kind === 'err',
    ).catch(() => null);
    return ev && ev.kind === 'battAndStorage' ? { batteryMv: ev.batteryMv } : null;
  }
}
