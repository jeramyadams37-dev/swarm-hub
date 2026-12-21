import { describe, expect, it } from 'vitest';
import {
  AckTracker,
  PeerTable,
  decodePacket,
  encodePacket,
  type LanPacket,
} from './protocol';

const hello: LanPacket = { v: 1, type: 'hello', deviceId: 'dev-a', name: 'Jeramy', ts: 1766332800 };
const msg: LanPacket = {
  v: 1,
  type: 'msg',
  deviceId: 'dev-a',
  name: 'Jeramy',
  ts: 1766332800,
  msgId: 'm-1',
  text: 'supper is ready',
};
const ack: LanPacket = {
  v: 1,
  type: 'ack',
  deviceId: 'dev-b',
  name: 'Ella',
  ts: 1766332801,
  msgId: 'm-1',
};

describe('LAN packet codec', () => {
  it('round-trips hello / msg / ack packets', () => {
    expect(decodePacket(encodePacket(hello))).toEqual(hello);
    expect(decodePacket(encodePacket(msg))).toEqual(msg);
    expect(decodePacket(encodePacket(ack))).toEqual(ack);
  });

  it('drops non-JSON and non-object payloads', () => {
    expect(decodePacket('not json at all')).toBeNull();
    expect(decodePacket('')).toBeNull();
    expect(decodePacket('42')).toBeNull();
    expect(decodePacket('"hello"')).toBeNull();
    expect(decodePacket('null')).toBeNull();
  });

  it('drops wrong-version and unknown-type packets', () => {
    expect(decodePacket(JSON.stringify({ ...hello, v: 2 }))).toBeNull();
    expect(decodePacket(JSON.stringify({ ...hello, type: 'teleport' }))).toBeNull();
  });

  it('drops packets with missing or mistyped fields', () => {
    expect(decodePacket(JSON.stringify({ v: 1, type: 'hello', name: 'X', ts: 1 }))).toBeNull();
    expect(decodePacket(JSON.stringify({ v: 1, type: 'hello', deviceId: '', name: 'X', ts: 1 }))).toBeNull();
    expect(decodePacket(JSON.stringify({ v: 1, type: 'hello', deviceId: 'd', name: 'X', ts: 'now' }))).toBeNull();
    // msg without msgId / text, ack without msgId
    expect(
      decodePacket(JSON.stringify({ v: 1, type: 'msg', deviceId: 'd', name: 'X', ts: 1, text: 'hi' })),
    ).toBeNull();
    expect(
      decodePacket(JSON.stringify({ v: 1, type: 'msg', deviceId: 'd', name: 'X', ts: 1, msgId: 'm' })),
    ).toBeNull();
    expect(
      decodePacket(JSON.stringify({ v: 1, type: 'ack', deviceId: 'd', name: 'X', ts: 1 })),
    ).toBeNull();
  });

  it('ignores extra fields instead of choking on them', () => {
    const withExtra = JSON.stringify({ ...hello, futureField: [1, 2, 3] });
    expect(decodePacket(withExtra)).toEqual(hello);
  });
});

describe('PeerTable', () => {
  it('adds peers from hellos and lists them by name', () => {
    const t = new PeerTable('me');
    expect(t.noteAlive('dev-b', 'Ella', '192.168.43.7', 1000)).toBe(true);
    expect(t.noteAlive('dev-a', 'Addy', '192.168.43.9', 1000)).toBe(true);
    expect(t.list().map((p) => p.name)).toEqual(['Addy', 'Ella']);
    expect(t.get('dev-b')?.address).toBe('192.168.43.7');
  });

  it('never lists yourself', () => {
    const t = new PeerTable('me');
    expect(t.noteAlive('me', 'Myself', '192.168.43.1', 1000)).toBe(false);
    expect(t.list()).toEqual([]);
  });

  it('refreshes lastSeen/address without reporting a visible change', () => {
    const t = new PeerTable('me');
    t.noteAlive('dev-b', 'Ella', '192.168.43.7', 1000);
    // same name/address again: no visible change, but lastSeen moves
    expect(t.noteAlive('dev-b', 'Ella', '192.168.43.7', 5000)).toBe(false);
    expect(t.get('dev-b')?.lastSeen).toBe(5000);
    // a new address (hotspot re-lease) IS a visible change
    expect(t.noteAlive('dev-b', 'Ella', '192.168.43.21', 6000)).toBe(true);
    expect(t.get('dev-b')?.address).toBe('192.168.43.21');
  });

  it('expires peers that stop saying hello', () => {
    const t = new PeerTable('me');
    t.noteAlive('dev-a', 'Addy', '192.168.43.9', 0);
    t.noteAlive('dev-b', 'Ella', '192.168.43.7', 10000);
    // at 16s: Addy silent for 16s (> 15s timeout), Ella for 6s
    expect(t.prune(16000, 15000)).toEqual(['dev-a']);
    expect(t.list().map((p) => p.deviceId)).toEqual(['dev-b']);
    expect(t.prune(16000, 15000)).toEqual([]);
  });

  it('removes peers on bye', () => {
    const t = new PeerTable('me');
    t.noteAlive('dev-b', 'Ella', '192.168.43.7', 1000);
    expect(t.noteBye('dev-b')).toBe(true);
    expect(t.noteBye('dev-b')).toBe(false);
    expect(t.list()).toEqual([]);
  });
});

describe('AckTracker', () => {
  it('resolves true when the ack arrives in time', async () => {
    const a = new AckTracker();
    const p = a.wait('m-1', 1000);
    expect(a.size).toBe(1);
    expect(a.ack('m-1')).toBe(true);
    await expect(p).resolves.toBe(true);
    expect(a.size).toBe(0);
  });

  it('resolves false on timeout — no fake delivery', async () => {
    const a = new AckTracker();
    await expect(a.wait('m-2', 10)).resolves.toBe(false);
    expect(a.size).toBe(0);
  });

  it('ignores acks nobody is waiting for', () => {
    const a = new AckTracker();
    expect(a.ack('nope')).toBe(false);
  });

  it('failAll settles every pending send as undelivered', async () => {
    const a = new AckTracker();
    const p1 = a.wait('m-3', 60000);
    const p2 = a.wait('m-4', 60000);
    a.failAll();
    await expect(p1).resolves.toBe(false);
    await expect(p2).resolves.toBe(false);
    expect(a.size).toBe(0);
  });
});
