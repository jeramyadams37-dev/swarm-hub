import { describe, expect, it } from 'vitest';
import {
  SerialFrameParser,
  buildAppStart,
  buildDeviceQuery,
  buildGetContacts,
  buildSendTxtMsg,
  buildSetDeviceTime,
  bytesToHex,
  concat,
  encodeSerialFrame,
  parsePayload,
  u32le,
} from './protocol';

function u8(...nums: number[]): Uint8Array {
  return Uint8Array.from(nums);
}
function strBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function padded(s: string, width: number): Uint8Array {
  const out = new Uint8Array(width);
  out.set(strBytes(s).slice(0, width));
  return out;
}

describe('serial framing', () => {
  it('encodes app->radio frames as [0x3C][len LE][payload]', () => {
    expect(Array.from(encodeSerialFrame(u8(1, 2, 3)))).toEqual([0x3c, 3, 0, 1, 2, 3]);
  });

  it('parses radio->app frames fed in split chunks', () => {
    const p = new SerialFrameParser();
    const payload = u8(5, 9, 9);
    const frame = concat(u8(0x3e), u8(payload.length, 0), payload);
    p.feed(frame.subarray(0, 2));
    expect(p.poll()).toBeNull();
    p.feed(frame.subarray(2, 4));
    expect(p.poll()).toBeNull();
    p.feed(frame.subarray(4));
    expect(Array.from(p.poll()!)).toEqual([5, 9, 9]);
    expect(p.poll()).toBeNull();
  });

  it('resyncs past garbage bytes before a frame', () => {
    const p = new SerialFrameParser();
    p.feed(concat(u8(0x00, 0xff, 0x13), u8(0x3e, 1, 0, 0x83)));
    expect(Array.from(p.poll()!)).toEqual([0x83]);
  });

  it('parses two frames from one chunk', () => {
    const p = new SerialFrameParser();
    p.feed(concat(u8(0x3e, 1, 0, 0x83), u8(0x3e, 2, 0, 2, 7)));
    expect(Array.from(p.poll()!)).toEqual([0x83]);
    expect(Array.from(p.poll()!)).toEqual([2, 7]);
  });
});

describe('command builders', () => {
  it('APP_START is [1][ver=3][6 reserved][name]', () => {
    const f = buildAppStart('Swarm Hub');
    expect(Array.from(f.subarray(0, 8))).toEqual([1, 3, 0, 0, 0, 0, 0, 0]);
    expect(new TextDecoder().decode(f.subarray(8))).toBe('Swarm Hub');
  });

  it('DEVICE_QUERY is [22][target ver]', () => {
    expect(Array.from(buildDeviceQuery())).toEqual([22, 3]);
    expect(Array.from(buildDeviceQuery(7))).toEqual([22, 7]);
  });

  it('SET_DEVICE_TIME is [6][epoch u32 LE]', () => {
    expect(Array.from(buildSetDeviceTime(0x01020304))).toEqual([6, 0x04, 0x03, 0x02, 0x01]);
  });

  it('GET_CONTACTS bare and delta forms', () => {
    expect(Array.from(buildGetContacts())).toEqual([4]);
    expect(Array.from(buildGetContacts(0x0a0b0c0d))).toEqual([4, 0x0d, 0x0c, 0x0b, 0x0a]);
  });

  it('SEND_TXT_MSG layout: [2][txt_type][attempt][ts][prefix6][text]', () => {
    const prefix = u8(0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff);
    const f = buildSendTxtMsg({ destPubKeyPrefix: prefix, text: 'hi', timestamp: 1700000000, attempt: 1 });
    expect(f[0]).toBe(2);
    expect(f[1]).toBe(0); // PLAIN
    expect(f[2]).toBe(1); // attempt
    expect(Array.from(f.subarray(3, 7))).toEqual(Array.from(u32le(1700000000)));
    expect(Array.from(f.subarray(7, 13))).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
    expect(new TextDecoder().decode(f.subarray(13))).toBe('hi');
  });
});

describe('response parsers', () => {
  it('parses SELF_INFO (code 5)', () => {
    const pubkey = Uint8Array.from({ length: 32 }, (_, i) => i);
    const payload = concat(
      u8(5),
      u8(1, 22, 22), // type, tx power, max tx power
      pubkey,
      (() => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, 39800000, true); return b; })(),
      (() => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, -89700000, true); return b; })(),
      u8(0, 0, 0, 0), // multi_acks, adv_loc_policy, telemetry_mode, manual_add_contacts
      u32le(910525000), // radio freq raw (Hz x1000)
      u32le(62500), // radio bw
      u8(7, 5), // SF, CR
      strBytes('SwarmHub-Jeramy'),
    );
    const ev = parsePayload(payload);
    expect(ev.kind).toBe('selfInfo');
    if (ev.kind !== 'selfInfo') throw new Error('unreachable');
    expect(ev.info.name).toBe('SwarmHub-Jeramy');
    expect(ev.info.publicKeyHex).toBe(bytesToHex(pubkey));
    expect(ev.info.radioFreqHz).toBe(910525000);
    expect(ev.info.radioBwHz).toBe(62500);
    expect(ev.info.radioSf).toBe(7);
    expect(ev.info.radioCr).toBe(5);
    expect(ev.info.advLat).toBeCloseTo(39.8);
    expect(ev.info.advLon).toBeCloseTo(-89.7);
    expect(ev.info.txPower).toBe(22);
  });

  it('parses DEVICE_INFO (code 13)', () => {
    const payload = concat(
      u8(13),
      u8(3), // fw_ver
      u8(50), // max_contacts/2 -> 100
      u8(8), // max_channels
      u32le(123456), // ble pin
      padded('Dec 01 2025', 12),
      padded('Heltec V4', 40),
      padded('v1.0.0-test', 20),
    );
    const ev = parsePayload(payload);
    expect(ev.kind).toBe('deviceInfo');
    if (ev.kind !== 'deviceInfo') throw new Error('unreachable');
    expect(ev.info.fwVer).toBe(3);
    expect(ev.info.maxContacts).toBe(100);
    expect(ev.info.maxChannels).toBe(8);
    expect(ev.info.blePin).toBe(123456);
    expect(ev.info.model).toBe('Heltec V4');
    expect(ev.info.ver).toBe('v1.0.0-test');
  });

  function contactFrame(code: number): Uint8Array {
    const pubkey = new Uint8Array(32).fill(0xaa);
    return concat(
      u8(code),
      pubkey,
      u8(1, 0, 0xff), // type=chat, flags, out_path_len=direct
      new Uint8Array(64), // out path
      padded('Ella', 32),
      u32le(1700000100), // last advert
      (() => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, 39800000, true); return b; })(),
      (() => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, -89700000, true); return b; })(),
      u32le(1700000200), // lastmod
    );
  }

  it('parses CONTACT (code 3) 148-byte frame', () => {
    const ev = parsePayload(contactFrame(3));
    expect(ev.kind).toBe('contact');
    if (ev.kind !== 'contact') throw new Error('unreachable');
    expect(ev.contact.name).toBe('Ella');
    expect(ev.contact.type).toBe(1);
    expect(ev.contact.outPathLen).toBe(0xff);
    expect(ev.contact.publicKeyHex).toBe('aa'.repeat(32));
    expect(ev.contact.lastMod).toBe(1700000200);
  });

  it('parses NEW_ADVERT push (0x8A) with the same contact layout', () => {
    const ev = parsePayload(contactFrame(0x8a));
    expect(ev.kind).toBe('pushNewAdvert');
  });

  it('parses CONTACTS_START / END_OF_CONTACTS', () => {
    const start = parsePayload(concat(u8(2), u32le(7)));
    expect(start).toEqual({ kind: 'contactsStart', count: 7 });
    const end = parsePayload(concat(u8(4), u32le(1700000200)));
    expect(end).toEqual({ kind: 'endOfContacts', lastMod: 1700000200 });
  });

  it('parses CONTACT_MSG_RECV_V3 (code 16) with SNR/RSSI lead', () => {
    const prefix = u8(0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa);
    const payload = concat(
      u8(16),
      u8(20, 0xc4, 0), // snr raw 20 (=5.0 dB), rssi -60, reserved
      prefix,
      u8(0xff, 0), // path_len direct, txt_type plain
      u32le(1700000300),
      strBytes('on my way'),
    );
    const ev = parsePayload(payload);
    expect(ev.kind).toBe('contactMsg');
    if (ev.kind !== 'contactMsg') throw new Error('unreachable');
    expect(ev.v3).toBe(true);
    expect(ev.msg.text).toBe('on my way');
    expect(ev.msg.snrDb).toBe(5);
    expect(ev.msg.rssi).toBe(-60);
    expect(ev.msg.pubKeyPrefixHex).toBe('aaaaaaaaaaaa');
    expect(ev.msg.senderTimestamp).toBe(1700000300);
  });

  it('parses legacy CONTACT_MSG_RECV (code 7) without SNR', () => {
    const payload = concat(
      u8(7),
      u8(1, 2, 3, 4, 5, 6),
      u8(2, 0), // path_len 2 hops, txt_type plain
      u32le(1700000400),
      strBytes('legacy hello'),
    );
    const ev = parsePayload(payload);
    expect(ev.kind).toBe('contactMsg');
    if (ev.kind !== 'contactMsg') throw new Error('unreachable');
    expect(ev.msg.snrDb).toBeNull();
    expect(ev.msg.text).toBe('legacy hello');
  });

  it('parses CHANNEL_MSG_RECV_V3 (code 17)', () => {
    const payload = concat(
      u8(17),
      u8(8, 0xd0, 0), // snr 2.0 dB, rssi -48
      u8(0, 0xff, 0), // channel idx, path direct, txt type
      u32le(1700000500),
      strBytes('Mom: dinner at 6'),
    );
    const ev = parsePayload(payload);
    expect(ev.kind).toBe('channelMsg');
    if (ev.kind !== 'channelMsg') throw new Error('unreachable');
    expect(ev.msg.channelIdx).toBe(0);
    expect(ev.msg.text).toBe('Mom: dinner at 6');
    expect(ev.msg.snrDb).toBe(2);
  });

  it('parses SENT (code 6), MSG_WAITING (0x83), NO_MORE_MESSAGES (10)', () => {
    const sent = parsePayload(concat(u8(6, 0), u32le(0xdeadbeef), u32le(4000)));
    expect(sent.kind).toBe('sent');
    if (sent.kind === 'sent') {
      expect(sent.sent.expectedAck).toBe(0xdeadbeef);
      expect(sent.sent.suggestedTimeoutMs).toBe(4000);
    }
    expect(parsePayload(u8(0x83)).kind).toBe('pushMsgWaiting');
    expect(parsePayload(u8(10)).kind).toBe('noMoreMessages');
  });

  it('returns unknown for unrecognised codes instead of throwing', () => {
    const ev = parsePayload(u8(0x7f, 1, 2, 3));
    expect(ev.kind).toBe('unknown');
  });
});
