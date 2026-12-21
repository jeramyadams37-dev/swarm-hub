/**
 * MeshCore companion-radio protocol — framing, command builders, response parsers.
 *
 * Ported from public sources (see BUILD-NOTES.md for the full citation list):
 *  - meshcore_c (Scott Penrose / Digital Dimensions), src/meshcore_companion.{h,c}
 *    — a C99 client "verified against meshcore.js, MIT, (c) Liam Cottle"
 *    — https://gitea.sh3d.com.au/Sh3d/meshcore_c
 *  - EastMesh Wiki, "companion-protocol" — https://wiki.eastmesh.au/meshcore/companion-protocol/
 *  - MeshCore Open, "BLE protocol & data layer" — https://meshcoreopen.org/docs/ble-protocol/
 *
 * Wire rules that matter:
 *  - USB/TCP serial framing: app->radio frames start 0x3C ('<'), radio->app 0x3E ('>'),
 *    followed by a 2-byte little-endian payload length, then the payload.
 *  - BLE (Nordic UART Service): each characteristic write / notification is ONE
 *    complete frame — the payload itself, no header bytes.
 *  - payload[0] is the command code (outbound) or response/push code (inbound).
 *  - All multi-byte integers are little-endian. Max payload 172 bytes (BLE MTU reality:
 *    the firmware's MAX_FRAME_SIZE).
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const FRAME_APP_TO_RADIO = 0x3c; // '<'
export const FRAME_RADIO_TO_APP = 0x3e; // '>'
export const MAX_FRAME_SIZE = 172;
export const MAX_TEXT_LEN = 160; // firmware MAX_TEXT_LEN

/** Nordic UART Service UUIDs — the MeshCore companion BLE interface. */
export const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_RX_CHARACTERISTIC = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // app -> device (write)
export const NUS_TX_CHARACTERISTIC = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // device -> app (notify)

/** App protocol version we announce in CMD_APP_START (3 = accept V3 frames w/ SNR+RSSI). */
export const APP_PROTOCOL_VERSION = 3;
/** Target firmware protocol version sent in CMD_DEVICE_QUERY. */
export const APP_TARGET_FW_VER = 3;

// Command codes (app -> radio)
export const CMD = {
  APP_START: 1,
  SEND_TXT_MSG: 2,
  SEND_CHANNEL_TXT_MSG: 3,
  GET_CONTACTS: 4,
  GET_DEVICE_TIME: 5,
  SET_DEVICE_TIME: 6,
  SEND_SELF_ADVERT: 7,
  SET_ADVERT_NAME: 8,
  ADD_UPDATE_CONTACT: 9,
  SYNC_NEXT_MESSAGE: 10,
  SET_RADIO_PARAMS: 11,
  SET_RADIO_TX_POWER: 12,
  RESET_PATH: 13,
  SET_ADVERT_LATLON: 14,
  REMOVE_CONTACT: 15,
  SHARE_CONTACT: 16,
  EXPORT_CONTACT: 17,
  IMPORT_CONTACT: 18,
  REBOOT: 19,
  GET_BATT_AND_STORAGE: 20,
  DEVICE_QUERY: 22, // spelled CMD_DEVICE_QEURY in firmware source (typo preserved there)
  GET_CONTACT_BY_KEY: 30,
  GET_CHANNEL: 31,
  SET_CHANNEL: 32,
  SEND_BINARY_REQ: 50,
  GET_STATS: 56,
  SEND_ANON_REQ: 57,
} as const;

// Response codes (radio -> app, synchronous replies)
export const RESP = {
  OK: 0,
  ERR: 1,
  CONTACTS_START: 2,
  CONTACT: 3,
  END_OF_CONTACTS: 4,
  SELF_INFO: 5,
  SENT: 6,
  CONTACT_MSG_RECV: 7,
  CHANNEL_MSG_RECV: 8,
  CURR_TIME: 9,
  NO_MORE_MESSAGES: 10,
  CONTACT_URI: 11, // reply to EXPORT_CONTACT
  BATT_AND_STORAGE: 12,
  DEVICE_INFO: 13,
  CONTACT_MSG_RECV_V3: 16,
  CHANNEL_MSG_RECV_V3: 17,
  CHANNEL_INFO: 18,
  STATS: 24,
  AUTOADD_CONFIG: 25,
} as const;

// Push codes (radio -> app, unsolicited, high bit set)
export const PUSH = {
  ADVERT: 0x80,
  PATH_UPDATED: 0x81,
  SEND_CONFIRMED: 0x82,
  MSG_WAITING: 0x83,
  LOGIN_SUCCESS: 0x85,
  LOGIN_FAIL: 0x86,
  STATUS_RESPONSE: 0x87,
  LOG_RX_DATA: 0x88,
  TRACE_DATA: 0x89,
  NEW_ADVERT: 0x8a,
  TELEMETRY_RESPONSE: 0x8b,
  BINARY_RESPONSE: 0x8c,
  CONTACTS_FULL: 0x90,
} as const;

export const TXT_TYPE = { PLAIN: 0, CLI_DATA: 1, SIGNED_PLAIN: 2 } as const;
export const CONTACT_TYPE = { CHAT: 1, REPEATER: 2, ROOM: 3, SENSOR: 4 } as const;
/** path_len value meaning "received direct" (no hops). */
export const PATH_DIRECT = 0xff;

// ---------------------------------------------------------------------------
// Byte helpers
// ---------------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

export function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}
export function readU32(b: Uint8Array, off: number): number {
  return new DataView(b.buffer, b.byteOffset + off, 4).getUint32(0, true);
}
export function readI32(b: Uint8Array, off: number): number {
  return new DataView(b.buffer, b.byteOffset + off, 4).getInt32(0, true);
}
export function readU16(b: Uint8Array, off: number): number {
  return new DataView(b.buffer, b.byteOffset + off, 2).getUint16(0, true);
}
export function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
export function bytesToHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
/** Read a NUL-padded / NUL-terminated fixed-width string field. */
function fixedString(b: Uint8Array, off: number, width: number): string {
  let end = off;
  const limit = Math.min(off + width, b.length);
  while (end < limit && b[end] !== 0) end++;
  return dec.decode(b.subarray(off, end));
}
/** Read a string running to the end of the payload, trimming a trailing NUL. */
function restString(b: Uint8Array, off: number): string {
  let end = b.length;
  if (end > off && b[end - 1] === 0) end--;
  return dec.decode(b.subarray(off, end));
}

// ---------------------------------------------------------------------------
// Serial framing (USB/TCP). BLE does NOT use this — see client.ts.
// ---------------------------------------------------------------------------

/** Wrap a payload into an on-wire app->radio serial frame: [0x3C][len LE][payload]. */
export function encodeSerialFrame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 3);
  out[0] = FRAME_APP_TO_RADIO;
  out[1] = payload.length & 0xff;
  out[2] = (payload.length >> 8) & 0xff;
  out.set(payload, 3);
  return out;
}

/**
 * Streaming parser for radio->app serial frames ([0x3E][len LE][payload]).
 * Feed arbitrary byte chunks; call poll() until it returns null.
 * Garbage / oversized frames are resynced by skipping one byte at a time
 * (same strategy as meshcore_c's mc_rx_poll).
 */
export class SerialFrameParser {
  private buf: number[] = [];

  feed(data: Uint8Array): void {
    // Cap runaway growth the way the C client does: frames are small; if the
    // buffer ever balloons we drop the oldest bytes (resync handles the rest).
    for (const byte of data) this.buf.push(byte);
    if (this.buf.length > 8192) this.buf.splice(0, this.buf.length - 8192);
  }

  poll(): Uint8Array | null {
    for (;;) {
      if (this.buf.length < 3) return null;
      if (this.buf[0] !== FRAME_RADIO_TO_APP) {
        this.buf.shift();
        continue;
      }
      const len = this.buf[1] | (this.buf[2] << 8);
      if (len > MAX_FRAME_SIZE + 64) {
        // Implausible length — not a real frame start; resync.
        this.buf.shift();
        continue;
      }
      if (this.buf.length < 3 + len) return null; // need more bytes
      const payload = Uint8Array.from(this.buf.slice(3, 3 + len));
      this.buf.splice(0, 3 + len);
      return payload;
    }
  }
}

// ---------------------------------------------------------------------------
// Command builders (payload only — wrap with encodeSerialFrame for serial,
// or write the payload as-is over BLE)
// ---------------------------------------------------------------------------

/** CMD_APP_START: [1][app_ver=3][6 reserved zero bytes][app name UTF-8]. */
export function buildAppStart(appName: string): Uint8Array {
  return concat(Uint8Array.of(CMD.APP_START, APP_PROTOCOL_VERSION), new Uint8Array(6), enc.encode(appName));
}

/** CMD_DEVICE_QUERY: [22][app_target_ver]. */
export function buildDeviceQuery(appTargetVer: number = APP_TARGET_FW_VER): Uint8Array {
  return Uint8Array.of(CMD.DEVICE_QUERY, appTargetVer);
}

/** CMD_SET_DEVICE_TIME: [6][epoch secs u32 LE]. */
export function buildSetDeviceTime(epochSecs: number): Uint8Array {
  return concat(Uint8Array.of(CMD.SET_DEVICE_TIME), u32le(epochSecs));
}

/** CMD_SYNC_NEXT_MESSAGE: [10]. Asks the radio for the next queued offline message. */
export function buildSyncNextMessage(): Uint8Array {
  return Uint8Array.of(CMD.SYNC_NEXT_MESSAGE);
}

/** CMD_SEND_SELF_ADVERT: [7][advert_type] — 0 = zero-hop, 1 = flood. */
export function buildSendSelfAdvert(flood = true): Uint8Array {
  return Uint8Array.of(CMD.SEND_SELF_ADVERT, flood ? 1 : 0);
}

/** CMD_SET_ADVERT_NAME: [8][name UTF-8]. Sets the node's public advert name. */
export function buildSetAdvertName(name: string): Uint8Array {
  return concat(Uint8Array.of(CMD.SET_ADVERT_NAME), enc.encode(name.slice(0, 32)));
}

/** CMD_GET_CONTACTS: [4] for all, or [4][since_lastmod u32 LE] for a delta sync. */
export function buildGetContacts(sinceLastMod = 0): Uint8Array {
  if (sinceLastMod > 0) return concat(Uint8Array.of(CMD.GET_CONTACTS), u32le(sinceLastMod));
  return Uint8Array.of(CMD.GET_CONTACTS);
}

/**
 * CMD_SEND_TXT_MSG (direct message):
 * [2][txt_type][attempt][sender timestamp u32 LE][dest pubkey prefix (6 bytes)][text UTF-8]
 * Matches mc_cmd_send_txt_msg in meshcore_c and buildSendTxtMsgFrame in meshcore.js.
 */
export function buildSendTxtMsg(args: {
  destPubKeyPrefix: Uint8Array; // 6 bytes (first 6 of the contact's 32-byte key)
  text: string;
  timestamp?: number; // unix secs; defaults to now
  attempt?: number;
  txtType?: number;
}): Uint8Array {
  const prefix = args.destPubKeyPrefix.slice(0, 6);
  if (prefix.length !== 6) throw new Error('destPubKeyPrefix must be at least 6 bytes');
  const ts = args.timestamp ?? Math.floor(Date.now() / 1000);
  return concat(
    Uint8Array.of(CMD.SEND_TXT_MSG, args.txtType ?? TXT_TYPE.PLAIN, args.attempt ?? 0),
    u32le(ts),
    prefix,
    enc.encode(args.text),
  );
}

/**
 * CMD_SEND_CHANNEL_TXT_MSG:
 * [3][txt_type][channel_idx][sender timestamp u32 LE][text UTF-8]
 */
export function buildSendChannelTxtMsg(args: {
  channelIdx: number;
  text: string;
  timestamp?: number;
  txtType?: number;
}): Uint8Array {
  const ts = args.timestamp ?? Math.floor(Date.now() / 1000);
  return concat(
    Uint8Array.of(CMD.SEND_CHANNEL_TXT_MSG, args.txtType ?? TXT_TYPE.PLAIN, args.channelIdx & 0xff),
    u32le(ts),
    enc.encode(args.text),
  );
}

/** CMD_GET_BATT_AND_STORAGE: [20]. */
export function buildGetBattAndStorage(): Uint8Array {
  return Uint8Array.of(CMD.GET_BATT_AND_STORAGE);
}

// ---------------------------------------------------------------------------
// Parsed events
// ---------------------------------------------------------------------------

export interface SelfInfo {
  type: number;
  txPower: number;
  maxTxPower: number;
  publicKey: Uint8Array; // 32 bytes
  publicKeyHex: string;
  advLat: number; // degrees (raw / 1e6)
  advLon: number;
  multiAcks: number;
  advLocPolicy: number;
  telemetryMode: number;
  manualAddContacts: number;
  radioFreqHz: number; // raw value is Hz * 1000 (e.g. 910525000 = 910.525 MHz)
  radioBwHz: number;
  radioSf: number;
  radioCr: number;
  name: string;
}

export interface DeviceInfo {
  fwVer: number;
  maxContacts: number; // wire field is max_contacts/2 — already doubled here
  maxChannels: number;
  blePin: number;
  buildDate: string;
  model: string;
  ver: string; // firmware version string (fw_ver >= 3)
}

export interface Contact {
  publicKey: Uint8Array; // 32 bytes
  publicKeyHex: string;
  type: number; // CONTACT_TYPE
  flags: number;
  outPathLen: number;
  outPath: Uint8Array; // 64 bytes
  name: string;
  lastAdvert: number; // unix secs
  advLat: number;
  advLon: number;
  lastMod: number; // unix secs
}

export interface ContactMsg {
  pubKeyPrefix: Uint8Array; // 6 bytes
  pubKeyPrefixHex: string;
  pathLen: number; // PATH_DIRECT (0xFF) = received direct
  txtType: number;
  senderTimestamp: number;
  snrDb: number | null; // V3 only
  rssi: number | null; // V3 only
  text: string;
}

export interface ChannelMsg {
  channelIdx: number;
  pathLen: number;
  txtType: number;
  senderTimestamp: number;
  snrDb: number | null;
  rssi: number | null;
  text: string; // for channel msgs this is "Name: body" as sent by the sender's radio
}

export interface MsgSent {
  type: number;
  expectedAck: number; // u32 ack tag to match against PUSH SEND_CONFIRMED
  suggestedTimeoutMs: number;
}

export type MeshCoreEvent =
  | { kind: 'ok' }
  | { kind: 'err'; errCode: number | null }
  | { kind: 'selfInfo'; info: SelfInfo }
  | { kind: 'deviceInfo'; info: DeviceInfo }
  | { kind: 'contactsStart'; count: number }
  | { kind: 'contact'; contact: Contact }
  | { kind: 'endOfContacts'; lastMod: number }
  | { kind: 'contactMsg'; msg: ContactMsg; v3: boolean }
  | { kind: 'channelMsg'; msg: ChannelMsg; v3: boolean }
  | { kind: 'sent'; sent: MsgSent }
  | { kind: 'currTime'; timestamp: number }
  | { kind: 'noMoreMessages' }
  | { kind: 'battAndStorage'; batteryMv: number; storageUsed: number | null; storageTotal: number | null }
  | { kind: 'pushAdvert'; publicKey: Uint8Array }
  | { kind: 'pushPathUpdated'; publicKey: Uint8Array }
  | { kind: 'pushSendConfirmed'; ackCode: number; roundTripMs: number }
  | { kind: 'pushMsgWaiting' }
  | { kind: 'pushNewAdvert'; contact: Contact }
  | { kind: 'pushContactsFull' }
  | { kind: 'unknown'; code: number; payload: Uint8Array };

// ---------------------------------------------------------------------------
// Response parsers
// ---------------------------------------------------------------------------

/** Parse a 148-byte contact record body (the bytes after the RESP_CONTACT code byte). */
export function parseContactBody(b: Uint8Array): Contact | null {
  // Layout (meshcore_c parse_contact): pubkey32 + type + flags + path_len +
  // path64 + name32 + last_advert u32 + lat i32 + lon i32 + lastmod u32 = 147 bytes
  // after the code byte (148-byte frame including the code).
  if (b.length < 147) return null;
  let o = 0;
  const publicKey = b.slice(o, o + 32);
  o += 32;
  const type = b[o++];
  const flags = b[o++];
  const outPathLen = b[o++];
  const outPath = b.slice(o, o + 64);
  o += 64;
  const name = fixedString(b, o, 32);
  o += 32;
  const lastAdvert = readU32(b, o);
  o += 4;
  const advLat = readI32(b, o) / 1e6;
  o += 4;
  const advLon = readI32(b, o) / 1e6;
  o += 4;
  const lastMod = readU32(b, o);
  return {
    publicKey,
    publicKeyHex: bytesToHex(publicKey),
    type,
    flags,
    outPathLen,
    outPath,
    name,
    lastAdvert,
    advLat,
    advLon,
    lastMod,
  };
}

function parseContactText(b: Uint8Array, v3: boolean): ContactMsg | null {
  // V3 lead: [snr int8][rssi int8][reserved]. Then: prefix6 + path_len +
  // txt_type + sender_ts u32 + [signature 4 if SIGNED_PLAIN] + text.
  const lead = v3 ? 3 : 0;
  if (b.length < lead + 12) return null;
  const q = b.subarray(lead);
  const txtType = q[7];
  let textOff = 12;
  if (txtType === TXT_TYPE.SIGNED_PLAIN) textOff += 4; // 4-byte signature precedes text
  return {
    pubKeyPrefix: q.slice(0, 6),
    pubKeyPrefixHex: bytesToHex(q.slice(0, 6)),
    pathLen: q[6],
    txtType,
    senderTimestamp: readU32(q, 8),
    snrDb: v3 ? ((b[0] << 24) >> 24) / 4 : null, // int8, quarter-dB units
    rssi: v3 ? ((b[1] << 24) >> 24) : null,
    text: restString(q, textOff),
  };
}

function parseChannelText(b: Uint8Array, v3: boolean): ChannelMsg | null {
  const lead = v3 ? 3 : 0;
  if (b.length < lead + 7) return null;
  const q = b.subarray(lead);
  return {
    channelIdx: q[0],
    pathLen: q[1],
    txtType: q[2],
    senderTimestamp: readU32(q, 3),
    snrDb: v3 ? ((b[0] << 24) >> 24) / 4 : null,
    rssi: v3 ? ((b[1] << 24) >> 24) : null,
    text: restString(q, 7),
  };
}

/** Parse one complete inbound payload (payload[0] = response/push code). */
export function parsePayload(payload: Uint8Array): MeshCoreEvent {
  if (payload.length < 1) return { kind: 'unknown', code: -1, payload };
  const code = payload[0];
  const b = payload.subarray(1); // body after code byte

  switch (code) {
    case RESP.OK:
      return { kind: 'ok' };
    case RESP.ERR:
      return { kind: 'err', errCode: b.length >= 1 ? ((b[0] << 24) >> 24) : null };
    case RESP.SELF_INFO: {
      // Layout (meshcore_c mc_parse RESP_SELF_INFO), body offsets:
      // type1 tx_power1 max_tx_power1 pubkey32 lat i32 lon i32 multi_acks1
      // adv_loc_policy1 telemetry_mode1 manual_add_contacts1 radio_freq u32
      // radio_bw u32 radio_sf1 radio_cr1 name(rest)
      if (b.length < 55) return { kind: 'unknown', code, payload };
      const publicKey = b.slice(3, 35);
      const info: SelfInfo = {
        type: b[0],
        txPower: b[1],
        maxTxPower: b[2],
        publicKey,
        publicKeyHex: bytesToHex(publicKey),
        advLat: readI32(b, 35) / 1e6,
        advLon: readI32(b, 39) / 1e6,
        multiAcks: b[43],
        advLocPolicy: b[44],
        telemetryMode: b[45],
        manualAddContacts: b[46],
        radioFreqHz: readU32(b, 47),
        radioBwHz: readU32(b, 51),
        radioSf: b.length > 55 ? b[55] : 0,
        radioCr: b.length > 56 ? b[56] : 0,
        name: restString(b, 57),
      };
      return { kind: 'selfInfo', info };
    }
    case RESP.DEVICE_INFO: {
      // [fw_ver i8][max_contacts/2 u8][max_channels u8][ble_pin u32]
      // [build_date cstr12][model cstr40][ver cstr20] (+ fw>=9/10 extras)
      if (b.length < 1) return { kind: 'unknown', code, payload };
      const info: DeviceInfo = {
        fwVer: (b[0] << 24) >> 24,
        maxContacts: 0,
        maxChannels: 0,
        blePin: 0,
        buildDate: '',
        model: '',
        ver: '',
      };
      let off = 1;
      if (b.length >= off + 6) {
        info.maxContacts = b[off] * 2;
        off += 1;
        info.maxChannels = b[off];
        off += 1;
        info.blePin = readU32(b, off);
        off += 4;
      }
      if (b.length >= off + 12) {
        info.buildDate = fixedString(b, off, 12);
        off += 12;
      }
      if (b.length > off) {
        const mlen = b.length >= off + 40 ? 40 : b.length - off;
        info.model = fixedString(b, off, mlen);
        off += mlen;
      }
      if (b.length >= off + 20) {
        info.ver = fixedString(b, off, 20);
      }
      return { kind: 'deviceInfo', info };
    }
    case RESP.CONTACTS_START:
      if (b.length < 4) return { kind: 'unknown', code, payload };
      return { kind: 'contactsStart', count: readU32(b, 0) };
    case RESP.CONTACT: {
      const contact = parseContactBody(b);
      return contact ? { kind: 'contact', contact } : { kind: 'unknown', code, payload };
    }
    case RESP.END_OF_CONTACTS:
      if (b.length < 4) return { kind: 'unknown', code, payload };
      return { kind: 'endOfContacts', lastMod: readU32(b, 0) };
    case RESP.CONTACT_MSG_RECV: {
      const msg = parseContactText(b, false);
      return msg ? { kind: 'contactMsg', msg, v3: false } : { kind: 'unknown', code, payload };
    }
    case RESP.CONTACT_MSG_RECV_V3: {
      const msg = parseContactText(b, true);
      return msg ? { kind: 'contactMsg', msg, v3: true } : { kind: 'unknown', code, payload };
    }
    case RESP.CHANNEL_MSG_RECV: {
      const msg = parseChannelText(b, false);
      return msg ? { kind: 'channelMsg', msg, v3: false } : { kind: 'unknown', code, payload };
    }
    case RESP.CHANNEL_MSG_RECV_V3: {
      const msg = parseChannelText(b, true);
      return msg ? { kind: 'channelMsg', msg, v3: true } : { kind: 'unknown', code, payload };
    }
    case RESP.SENT:
      if (b.length < 9) return { kind: 'unknown', code, payload };
      return {
        kind: 'sent',
        sent: { type: b[0], expectedAck: readU32(b, 1), suggestedTimeoutMs: readU32(b, 5) },
      };
    case RESP.CURR_TIME:
      if (b.length < 4) return { kind: 'unknown', code, payload };
      return { kind: 'currTime', timestamp: readU32(b, 0) };
    case RESP.NO_MORE_MESSAGES:
      return { kind: 'noMoreMessages' };
    case RESP.BATT_AND_STORAGE: {
      if (b.length < 2) return { kind: 'unknown', code, payload };
      return {
        kind: 'battAndStorage',
        batteryMv: readU16(b, 0),
        storageUsed: b.length >= 10 ? readU32(b, 2) : null,
        storageTotal: b.length >= 10 ? readU32(b, 6) : null,
      };
    }
    case PUSH.ADVERT:
      if (b.length < 32) return { kind: 'unknown', code, payload };
      return { kind: 'pushAdvert', publicKey: b.slice(0, 32) };
    case PUSH.PATH_UPDATED:
      if (b.length < 32) return { kind: 'unknown', code, payload };
      return { kind: 'pushPathUpdated', publicKey: b.slice(0, 32) };
    case PUSH.SEND_CONFIRMED:
      if (b.length < 8) return { kind: 'unknown', code, payload };
      return { kind: 'pushSendConfirmed', ackCode: readU32(b, 0), roundTripMs: readU32(b, 4) };
    case PUSH.MSG_WAITING:
      return { kind: 'pushMsgWaiting' };
    case PUSH.NEW_ADVERT: {
      const contact = parseContactBody(b);
      return contact ? { kind: 'pushNewAdvert', contact } : { kind: 'unknown', code, payload };
    }
    case PUSH.CONTACTS_FULL:
      return { kind: 'pushContactsFull' };
    default:
      return { kind: 'unknown', code, payload };
  }
}
