# Swarm Hub — BUILD NOTES (v0.2)

**What this is:** a standalone AtotheI app (Capacitor + Vite + React, appId
`com.atothei.swarmhub`) that pairs with a MeshCore companion LoRa node over
Bluetooth LE and texts over the mesh. Hardware build guide (blueprints,
parts, flashing, repeater, room server) lives in `SWARM-HUB-BUILD.md`.

## v0.2 — Hotspot Mode (new in this build)

A second, independent way to swarm — Jeramy's original idea: **the
cellphone hotspot + connected devices as nodes.** No LoRa node, no
internet. Phones running Swarm Hub on the same WiFi LAN (usually
Jeramy's own hotspot) discover each other and chat entirely locally.

**How it works**

- **Transport:** a WebView cannot open raw UDP/TCP sockets, so v0.2
  ships a minimal local Capacitor plugin, `plugins/swarmhub-lan/`
  (package `swarmhub-lan`, referenced from package.json via `file:`).
  Its Kotlin side (`SwarmLanPlugin`) does exactly three things: bind a
  broadcast-capable `DatagramSocket`, hold a `WifiManager.MulticastLock`
  while running, and shuttle UTF-8 datagrams to/from JS (`start` /
  `send` / `stop` + a `packet` event). No maintained Capacitor 8 UDP
  plugin with broadcast + multicast-lock support could be verified, so
  the plugin is hand-rolled but deliberately dumb — **all protocol
  logic lives in the web layer** (`src/hotspot/protocol.ts`), where it
  is unit-tested. Verified locally: `cap add android` + `cap sync`
  discover the plugin and register `com.atothei.swarmhub.lan.SwarmLanPlugin`
  in the generated project (the Kotlin compile itself happens in CI —
  this VM has no Android SDK/JDK).
- **Protocol (all UDP, port 47654):** small JSON packets.
  `hello` — broadcast every 4 s to 255.255.255.255 AND each subnet
  broadcast address (some hotspots swallow the global one), carrying
  display name + a stable per-install device id. Peers expire after
  15 s of silence; `bye` on Leave removes a peer instantly.
  `msg` — UDP unicast to the peer's LAN address. `ack` — the receiver's
  app answers with the same msgId; **a message only shows "delivered"
  if its ack comes back within 4 s, otherwise it shows "not
  delivered."** No fake ticks for peers that wandered off. Delivery is
  best-effort LAN UDP — usually instant, never guaranteed, and the UI
  says so.
- **UI:** new **Hotspot** tab: status card ("On this network: N people
  + you", your announced name), Join/Leave button, peer list with
  last-seen times, tap a peer → chat thread. Hotspot conversations are
  stored on-device in the same local store as mesh chats but under
  separate `lan:<deviceId>` keys, so the two worlds never mix.
  Display name: Settings → "Your Hotspot Mode name" (falls back to the
  node name).
- **Permissions:** the plugin manifest declares INTERNET,
  ACCESS_NETWORK_STATE, ACCESS_WIFI_STATE and
  CHANGE_WIFI_MULTICAST_STATE; the CI workflow additionally injects
  those plus NEARBY_WIFI_DEVICES into the app manifest (same pattern as
  the BLE permissions). Raw-socket discovery needs **no runtime
  permission grant** — INTERNET is install-time, and the multicast lock
  permission is install-time too. Honest Android notes: Android 13+
  pushes WiFi work toward NEARBY_WIFI_DEVICES for WiFi *framework*
  APIs (scanning, WifiManager peer discovery) — Hotspot Mode uses raw
  sockets, not those APIs, so it is declared for policy headroom, not
  because the code calls it. Some phones throttle or drop broadcast
  when the screen sleeps or battery-saver is on; a peer that sleeps
  deep can look "gone" until it wakes and says hello again. Hotspot
  clients on some carriers/phones get client-isolated — if two phones
  on the same hotspot never see each other, that is the first suspect
  (try a home WiFi LAN to compare).
- **Privacy:** Hotspot traffic is **plaintext on the local network** —
  anyone else on the same WiFi/hotspot could read it. That is stated
  in the app (Hotspot tab fine print + Settings) and here. Encryption
  is a later step. Nothing leaves the LAN; there is still no account,
  no cloud, no telemetry.

**What is verified (v0.2)**

- Web bundle builds clean; **33 unit tests pass** — the 19 MeshCore
  tests from v0.1 plus 14 new LAN protocol tests: packet encode/decode
  round-trips, strict rejection of malformed/wrong-version/missing-field
  packets, peer add/refresh/expire/bye, self-exclusion, and ack
  delivered-vs-timeout honesty.
- Capacitor plugin wiring verified locally via `cap add android` +
  `cap sync android` (module `:swarmhub-lan` included in the generated
  project, plugin class registered). Generated `android/` was removed
  afterwards — CI still generates it fresh, same as before.

**What needs two physical phones to verify (NOT yet verified)**

- Discovery across a **real hotspot**: phone 1 hotspot ON, phone 2
  joined to it, both in Hotspot Mode — do they see each other?
- Chat both ways on the hotspot, including the delivered / not-delivered
  behaviour when one phone turns its WiFi off mid-chat.
- Android multicast/broadcast quirks on the Moto G 2025 specifically:
  does broadcast receive stay alive with the screen off? Does the
  hotspot's client isolation (if any) block peer traffic?
- The Kotlin plugin compiling in CI (first v0.2 Actions run) — the
  gradle file mirrors bluetooth-le's, which builds, but this exact
  module has not compiled anywhere yet.

**Exact test steps for Jeramy (two phones)**

1. Install the v0.2 APK on both phones.
2. Phone 1: turn ON the mobile hotspot. Phone 2: join that hotspot's
   WiFi. (Both phones must be on the SAME network — phone 1 counts as
   on it automatically as the hotspot host.)
3. Both phones: open Swarm Hub → **Hotspot** tab → **Join the local
   swarm**. Set different names first under Settings → "Your Hotspot
   Mode name" so you can tell them apart.
4. Within ~5 seconds each phone should list the other under "On this
   network". Tap the name → send a message → it should flip to
   "delivered". Reply from the other phone.
5. On phone 2, turn WiFi OFF, wait ~15 seconds: phone 1 should drop
   phone 2 from the list. Send anyway → the message must end up
   "not delivered", never "delivered".
6. Phone 2 WiFi back on → it should reappear within a few seconds.
7. Report back: did they see each other at all (client isolation?),
   did delivery ticks behave, did anyone vanish while their screen
   was off. That decides the v0.3 fixes.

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

## v0.2.1 fix (Dec 21, 2026) — why the first v0.2 CI build failed

Run 50902727707 failed at "Generate the Android project and sync the
app into it". Root cause was NOT the plugin code: the repo's
`.gitignore` had a bare `android/` rule, which matches a directory
named `android` at ANY depth — including `plugins/swarmhub-lan/android/`.
So when the v0.2 source was committed with `git add -A`, the LAN
plugin's entire native Android side (build.gradle, AndroidManifest.xml,
SwarmLanPlugin.kt, proguard-rules.pro) was silently never committed.
The files were in the source zip and on disk locally, which is why
local `cap sync` passed. In CI's fresh clone the directory simply
didn't exist, and Capacitor died with:

    [error] Error: ENOENT: no such file or directory, scandir
    '<repo>/plugins/swarmhub-lan/android/src/main'
    ✖ update android - failed!

(Verified two ways: the GitHub repo tree at the v0.2 commit contains
only `package.json` + `src/` under plugins/swarmhub-lan, and removing
that one directory from a known-good local copy reproduces the exact
error; restoring it makes `cap add android` + `cap sync android` pass.)

Fix: `.gitignore` now anchors the rule to the repo root (`/android/`),
so only the generated top-level android/ project is ignored. Version
bumped to 0.2.1 / versionCode 4 so the fixed build is distinguishable.
No app or plugin code changed.
