/**
 * Swarm Hub Hotspot Mode — the running swarm.
 *
 * Wires the native SwarmLan UDP plugin to the pure protocol logic in
 * protocol.ts: broadcasts hellos, maintains the peer table, routes
 * incoming messages up to the UI, acks them, and tracks outgoing acks
 * so the UI can say "delivered" only when it is true.
 *
 * All state lives here + localStorage (via the UI layer). Nothing is
 * sent anywhere except the local LAN.
 */

import SwarmLan from 'swarmhub-lan';
import type { PluginListenerHandle } from '@capacitor/core';
import { newMessageId } from '../store';
import {
  ACK_TIMEOUT_MS,
  AckTracker,
  HELLO_INTERVAL_MS,
  LAN_PORT,
  PEER_TIMEOUT_MS,
  PeerTable,
  decodePacket,
  encodePacket,
  type LanPeer,
} from './protocol';

export type HotspotStatus = 'off' | 'starting' | 'on' | 'error';

export interface HotspotEvents {
  onPeersChanged(peers: LanPeer[]): void;
  onMessage(peer: LanPeer, text: string, msgId: string): void;
  onStatusChange(status: HotspotStatus, detail?: string): void;
}

const PRUNE_INTERVAL_MS = 2000;
const GLOBAL_BROADCAST = '255.255.255.255';

export class HotspotSwarm {
  private table: PeerTable;
  private acks = new AckTracker();
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private listener: PluginListenerHandle | null = null;
  private broadcastTargets: string[] = [GLOBAL_BROADCAST];
  status: HotspotStatus = 'off';

  constructor(
    private deviceId: string,
    private getName: () => string,
    private events: HotspotEvents,
  ) {
    this.table = new PeerTable(deviceId);
  }

  peers(): LanPeer[] {
    return this.table.list();
  }

  private setStatus(status: HotspotStatus, detail?: string): void {
    this.status = status;
    this.events.onStatusChange(status, detail);
  }

  async start(): Promise<void> {
    if (this.status === 'on' || this.status === 'starting') return;
    this.setStatus('starting');
    try {
      const res = await SwarmLan.start({ port: LAN_PORT });
      const targets = new Set<string>([GLOBAL_BROADCAST]);
      for (const a of res.addresses) {
        if (a.broadcast) targets.add(a.broadcast);
      }
      this.broadcastTargets = [...targets];
      this.listener = await SwarmLan.addListener('packet', (ev) => {
        void this.handlePacket(ev.address, ev.data);
      });
      await this.broadcastHello();
      this.helloTimer = setInterval(() => void this.broadcastHello(), HELLO_INTERVAL_MS);
      this.pruneTimer = setInterval(() => {
        const removed = this.table.prune(Date.now(), PEER_TIMEOUT_MS);
        if (removed.length) this.events.onPeersChanged(this.table.list());
      }, PRUNE_INTERVAL_MS);
      this.setStatus('on');
    } catch (err) {
      await this.teardown(false);
      this.setStatus('error', err instanceof Error ? err.message : 'Could not start Hotspot Mode');
      throw err;
    }
  }

  async stop(): Promise<void> {
    // Say goodbye first so other phones drop us instantly, not in 15 s.
    if (this.status === 'on') {
      await this.broadcastRaw({
        v: 1,
        type: 'bye',
        deviceId: this.deviceId,
        name: this.getName(),
        ts: Math.floor(Date.now() / 1000),
      }).catch(() => undefined);
    }
    await this.teardown(true);
    this.setStatus('off');
  }

  private async teardown(stopNative: boolean): Promise<void> {
    if (this.helloTimer) clearInterval(this.helloTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.helloTimer = null;
    this.pruneTimer = null;
    this.acks.failAll();
    this.table.clear();
    this.events.onPeersChanged([]);
    if (this.listener) {
      await this.listener.remove().catch(() => undefined);
      this.listener = null;
    }
    if (stopNative) {
      await SwarmLan.stop().catch(() => undefined);
    }
  }

  /**
   * Send a chat message to one peer. Resolves true ONLY if the peer's
   * app acked it in time; false means "not delivered" — the peer may
   * have left, be asleep, or the packet was dropped. Never faked.
   */
  async sendText(peer: LanPeer, text: string): Promise<boolean> {
    if (this.status !== 'on') return false;
    const msgId = newMessageId();
    const delivered = this.acks.wait(msgId, ACK_TIMEOUT_MS);
    try {
      await SwarmLan.send({
        address: peer.address,
        port: LAN_PORT,
        data: encodePacket({
          v: 1,
          type: 'msg',
          deviceId: this.deviceId,
          name: this.getName(),
          ts: Math.floor(Date.now() / 1000),
          msgId,
          text,
        }),
      });
    } catch {
      this.acks.cancel(msgId);
      return false;
    }
    return delivered;
  }

  private async broadcastHello(): Promise<void> {
    await this.broadcastRaw({
      v: 1,
      type: 'hello',
      deviceId: this.deviceId,
      name: this.getName(),
      ts: Math.floor(Date.now() / 1000),
    });
  }

  private async broadcastRaw(pkt: Parameters<typeof encodePacket>[0]): Promise<void> {
    const data = encodePacket(pkt);
    for (const target of this.broadcastTargets) {
      await SwarmLan.send({ address: target, port: LAN_PORT, data }).catch(() => undefined);
    }
  }

  private async handlePacket(address: string, raw: string): Promise<void> {
    const pkt = decodePacket(raw);
    if (!pkt || pkt.deviceId === this.deviceId) return;
    const now = Date.now();
    switch (pkt.type) {
      case 'hello': {
        if (this.table.noteAlive(pkt.deviceId, pkt.name, address, now)) {
          this.events.onPeersChanged(this.table.list());
        }
        break;
      }
      case 'bye': {
        if (this.table.noteBye(pkt.deviceId)) {
          this.events.onPeersChanged(this.table.list());
        }
        break;
      }
      case 'msg': {
        // A message is also a sign of life — refresh the sender, then
        // hand the text up and ack it so the sender can say "delivered".
        const changed = this.table.noteAlive(pkt.deviceId, pkt.name, address, now);
        const peer = this.table.get(pkt.deviceId) ?? {
          deviceId: pkt.deviceId,
          name: pkt.name,
          address,
          lastSeen: now,
        };
        this.events.onMessage(peer, pkt.text, pkt.msgId);
        if (changed) this.events.onPeersChanged(this.table.list());
        await SwarmLan.send({
          address,
          port: LAN_PORT,
          data: encodePacket({
            v: 1,
            type: 'ack',
            deviceId: this.deviceId,
            name: this.getName(),
            ts: Math.floor(Date.now() / 1000),
            msgId: pkt.msgId,
          }),
        }).catch(() => undefined);
        break;
      }
      case 'ack': {
        this.acks.ack(pkt.msgId);
        break;
      }
    }
  }
}
