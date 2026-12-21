# Swarm Hub — BUILD NOTES (v0.1)

**What this is:** a standalone AtotheI app (Capacitor + Vite + React, appId
`com.atothei.swarmhub`) that pairs with a MeshCore companion LoRa node over
Bluetooth LE and texts over the mesh. Hardware build guide (blueprints,
parts, flashing, repeater, room server) lives in `SWARM-HUB-BUILD.md`.

## Protocol sources (nothing invented)

The companion-protocol client in `src/meshcore/protocol.ts` was ported from
public sources, cross-checked against each other:

- **meshcore_c** — a portable C99 client for the MeshCore Companion Radio
  serial protocol, header states "verified against meshcore.js, MIT,
  (c) Liam Cottle". Source of the exact byte layouts used here
  (command builders, SELF_INFO / DEVICE_INFO / contact / message parsers):
  https://gitea.sh3d.com.au/Sh3d/meshcore_c (`src/meshcore_companion.{h,c}`)
- **EastMesh Wiki — companion-protocol**: transports, NUS UUIDs, frame
  format, connection sequence, command/response/push code tables:
  https://wiki.eastmesh.au/meshcore/companion-protocol/
- **MeshCore Open — BLE protocol & data layer**: BLE lifecycle, contact
  frame layout (148 bytes), RESP_SENT fields, persistence patterns:
  https://meshcoreopen.org/docs/ble-protocol/

Key facts implemented:
- BLE = Nordic UART Service (`6e400001-…`), RX `…0002` (write), TX `…0003`
  (notify). Over BLE each write/notification is one complete payload.
- USB/TCP serial framing: `0x3C`/`0x3E` + u16 LE length + payload
  (encoder + streaming parser implemented and tested; USB transport itself
  is not wired in v0.1).
- Protocol is synchronous: one command at a time, wait for the response.
- Connection sequence: DEVICE_QUERY (22) → APP_START (1, app version 3) →
  SET_DEVICE_TIME (6) → GET_CONTACTS (4) → SYNC_NEXT_MESSAGE (10) drain.
- SEND_TXT_MSG (2): `[txt_type][attempt][ts u32 LE][pubkey prefix 6][text]`.
- Incoming: RESP_CONTACT_MSG_RECV (7) / _V3 (16, SNR+RSSI lead bytes),
  RESP_CHANNEL_MSG_RECV (8) / _V3 (17), PUSH_MSG_WAITING (0x83) triggers a
  SYNC_NEXT_MESSAGE drain.

## What works (verified without hardware)

- Web bundle builds clean (`npm run build`: tsc + vite).
- **19 protocol unit tests pass** (`npm test`): serial frame encode/parse
  (split chunks, garbage resync, multi-frame), APP_START / DEVICE_QUERY /
  SET_DEVICE_TIME / GET_CONTACTS / SEND_TXT_MSG byte layouts, and parsers
  for SELF_INFO, DEVICE_INFO, CONTACT, NEW_ADVERT, CONTACTS_START/END,
  CONTACT_MSG_RECV (legacy + V3), CHANNEL_MSG_RECV_V3, SENT, MSG_WAITING,
  NO_MORE_MESSAGES — all against fixture bytes built from the layouts above.
- App shell: Connect (scan/connect UI, honest disconnected state — no fake
  messages anywhere), Chats (conversation list + thread + compose, stored
  in localStorage on-device only), Settings (node name, US preset reminder
  910.525 MHz · SF7 · BW 62.5 · CR 5, build-guide link).
- GitHub Actions builds the Android APK the same way as RoadHouse
  (`cap add android` + `cap sync` in CI, BLE permissions injected into the
  generated manifest, debug APK always; signed release APK when the
  SWARMHUB_* keystore secrets exist).

## What needs a physical node to verify (NOT yet verified)

- **BLE pairing / bond flow**: the radio's pairing PIN shows on the node's
  screen; whether Android's system pairing dialog appears cleanly through
  the bluetooth-le plugin's connect/createBond path is untested. If pairing
  stalls, pair the node in Android Bluetooth settings first, then connect.
- **Real message round-trip**: send → RESP_SENT → PUSH_SEND_CONFIRMED, and
  an incoming message arriving live vs. via the offline queue drain.
- **Contact sync against a real radio** with real adverts (name encoding,
  path lengths), and battery/storage response length variants.
- MTU behaviour: payloads are capped at 172 bytes by the protocol; long
  texts are limited in the compose box (~160 chars is the firmware's
  MAX_TEXT_LEN — the radio will refuse longer sends).
- The notification characteristic flow on the Moto G specifically.

## Next steps when the hardware arrives

1. Install the APK from the v0.1 GitHub Release.
2. Flash a Heltec V4 (915 MHz US) with the **Companion (Bluetooth)**
   firmware, or power up the pre-flashed Wio Tracker L1 Pro MeshCore
   edition. Antenna ON before power. (Guide: SWARM-HUB-BUILD.md Steps 1–3.)
3. Connect tab → Scan → tap the node → enter the PIN from the node's
   screen. Confirm the Connect tab shows the node name, public key,
   firmware and battery.
4. Set the US preset on the radio if it is not already
   910.525 / SF7 / BW62.5 / CR5 (stock MeshCore app or CLI).
5. Second node: repeat, then run the two-node walk test (guide Step 5)
   and send the first real Swarm Hub message both ways.
6. Report back what pairing did — that decides the v0.2 BLE fixes.

## Known v0.1 limits

- Direct (contact) chats only in the UI. Channel messages are parsed by
  the protocol layer but channel UI + room-server login are v0.2.
- No USB-serial transport yet (framing code is ready and tested).
- Capacitor's default launcher icon (no custom Swarm Hub icon set yet).
- Signed release APK only if SWARMHUB_KEYSTORE_BASE64 /
  SWARMHUB_KEYSTORE_PASSWORD / SWARMHUB_KEY_ALIAS / SWARMHUB_KEY_PASSWORD
  secrets are set on the repo; otherwise the Release carries the debug APK.
