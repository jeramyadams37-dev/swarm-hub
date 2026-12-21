# Swarm Hub

**AtotheI off-grid mesh messaging.** Pair a cheap MeshCore companion LoRa
node to your phone over Bluetooth and text with no cell service, no
internet, no account and no monthly bill. Messages live on your phone
only — no cloud, no telemetry.

- **Hardware + how to build the whole system:** [`SWARM-HUB-BUILD.md`](SWARM-HUB-BUILD.md)
  (blueprints, parts tiers, flashing, solar repeater, family room server)
- **What this app build does / doesn't do yet:** [`BUILD-NOTES.md`](BUILD-NOTES.md)
- **US radio preset (every node, no exceptions):** 910.525 MHz · SF7 · BW 62.5 · CR 5

## Develop

```bash
npm install
npm test        # MeshCore protocol unit tests
npm run build   # web bundle -> dist/
npx cap sync android
```

Android APKs are built by GitHub Actions (`.github/workflows/build-apk.yml`)
— push to `main` for an artifact, or run the workflow manually to also
publish the v0.1 Release.

Stack: Capacitor 8 + Vite + React 19 + TypeScript. BLE via
`@capacitor-community/bluetooth-le` (Nordic UART Service). Protocol client
in `src/meshcore/`, ported from the public MeshCore companion protocol
(sources cited in BUILD-NOTES.md).
