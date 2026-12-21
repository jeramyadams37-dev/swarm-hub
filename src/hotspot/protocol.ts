/**
 * Swarm Hub Hotspot Mode — LAN protocol (pure logic, unit-tested).
 *
 * Everything runs on ONE UDP port, 47654, on the local WiFi/hotspot LAN:
 *
 *  - Discovery: every device broadcasts a `hello` (display name + stable
 *    device id) every HELLO_INTERVAL_MS, to 255.255.255.255 and to each
 *    subnet broadcast address. Peers that stop saying hello for
 *    PEER_TIMEOUT_MS are dropped — no fake "online" states.
 *  - Messaging: `msg` packets go by UDP unicast straight to the peer's
 *    LAN address. The receiver answers with an `ack` carrying the same
 *    msgId. A message only counts as delivered when its ack comes back;
 *    if the ack times out (ACK_TIMEOUT_MS) the send reports failure.
 *    UDP on a LAN is best-effort — the UI says so, plainly.
 *  - `bye` is a courtesy goodbye so peers vanish instantly on Leave
 *    instead of waiting for the timeout.
 *
 * Packets are small JSON documents (see LanPacket). decodePacket is
 * strict: anything malformed, from the future, or missing fields is
 * dropped silently — the LAN is a shared space and other apps' traffic
 * must never crash or confuse the swarm.
 *
 * Privacy note: packets are PLAINTEXT on the local network (v0.2 scope).
 * Anyone else on the same WiFi/hotspot can read them. Encryption is a
 * later step. Nothing here ever leaves the LAN.
 */

export const LAN_PORT = 47654;
export const HELLO_INTERVAL_MS = 4000;
export const PEER_TIMEOUT_MS = 15000;
export const ACK_TIMEOUT_MS = 4000;
/** Compose-box cap for LAN messages (a single UDP datagram, no fragmentation games). */
export const MAX_TEXT_LEN = 1000;

export interface HelloPacket {
  v: 1;
  type: 'hello';
  deviceId: string;
  name: string;
  ts: number;
}
export interface ByePacket {
  v: 1;
  type: 'bye';
  deviceId: string;
  name: string;
  ts: number;
}
export interface MsgPacket {
  v: 1;
  type: 'msg';
  deviceId: string;
  name: string;
  ts: number;
  msgId: string;
  text: string;
}
export interface AckPacket {
  v: 1;
  type: 'ack';
  deviceId: string;
  name: string;
  ts: number;
  msgId: string;
}
export type LanPacket = HelloPacket | ByePacket | MsgPacket | AckPacket;

export function encodePacket(p: LanPacket): string {
  return JSON.stringify(p);
}

export function decodePacket(raw: string): LanPacket | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  if (o.v !== 1) return null;
  if (typeof o.deviceId !== 'string' || o.deviceId.length === 0) return null;
  if (typeof o.name !== 'string') return null;
  if (typeof o.ts !== 'number' || !Number.isFinite(o.ts)) return null;
  const base = { v: 1 as const, deviceId: o.deviceId, name: o.name, ts: o.ts };
  switch (o.type) {
    case 'hello':
      return { ...base, type: 'hello' };
    case 'bye':
      return { ...base, type: 'bye' };
    case 'msg':
      if (typeof o.msgId !== 'string' || o.msgId.length === 0) return null;
      if (typeof o.text !== 'string' || o.text.length === 0) return null;
      return { ...base, type: 'msg', msgId: o.msgId, text: o.text };
    case 'ack':
      if (typeof o.msgId !== 'string' || o.msgId.length === 0) return null;
      return { ...base, type: 'ack', msgId: o.msgId };
    default:
      return null;
  }
}

export interface LanPeer {
  deviceId: string;
  name: string;
  /** Last known LAN address of the peer (can change if the hotspot re-leases). */
  address: string;
  /** ms epoch of the last hello/msg seen from this peer. */
  lastSeen: number;
}

/**
 * Who else is on the swarm right now. Fed by hello/msg packets; peers
 * expire — a peer is only "here" while it keeps proving it.
 */
export class PeerTable {
  private peers = new Map<string, LanPeer>();

  constructor(private ownDeviceId: string) {}

  /** Record a sign of life. Returns true if the visible peer list changed. */
  noteAlive(deviceId: string, name: string, address: string, now: number): boolean {
    if (deviceId === this.ownDeviceId) return false;
    const prev = this.peers.get(deviceId);
    const peer: LanPeer = { deviceId, name, address, lastSeen: now };
    this.peers.set(deviceId, peer);
    return !prev || prev.name !== name || prev.address !== address;
  }

  /** Record a goodbye. Returns true if the peer was present. */
  noteBye(deviceId: string): boolean {
    if (deviceId === this.ownDeviceId) return false;
    return this.peers.delete(deviceId);
  }

  get(deviceId: string): LanPeer | undefined {
    return this.peers.get(deviceId);
  }

  list(): LanPeer[] {
    return [...this.peers.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Drop peers not heard from within timeoutMs. Returns the removed ids. */
  prune(now: number, timeoutMs: number = PEER_TIMEOUT_MS): string[] {
    const removed: string[] = [];
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > timeoutMs) {
        this.peers.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  clear(): void {
    this.peers.clear();
  }
}

/**
 * Delivery honesty for UDP: a sent message waits for its ack. Ack in
 * time → delivered (true). Timeout → not delivered (false) — never a
 * fake "delivered" tick for a peer that has wandered off.
 */
export class AckTracker {
  private pending = new Map<
    string,
    { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }
  >();

  wait(msgId: string, timeoutMs: number = ACK_TIMEOUT_MS): Promise<boolean> {
    this.cancel(msgId);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(msgId);
        resolve(false);
      }, timeoutMs);
      this.pending.set(msgId, { resolve, timer });
    });
  }

  /** Returns true if someone was actually waiting for this ack. */
  ack(msgId: string): boolean {
    const p = this.pending.get(msgId);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(msgId);
    p.resolve(true);
    return true;
  }

  cancel(msgId: string): void {
    const p = this.pending.get(msgId);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msgId);
  }

  failAll(): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve(false);
    }
    this.pending.clear();
  }

  get size(): number {
    return this.pending.size;
  }
}
