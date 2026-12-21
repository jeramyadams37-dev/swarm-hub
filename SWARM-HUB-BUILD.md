# SWARM HUB — Build Guide & Blueprints

**Off-grid family mesh comms for Petersburg, IL — built on MeshCore (open LoRa mesh)**
Owner: Jeramy Adams / AtotheI · Domain: auroraos-swarmhub.cc · Rev: Dec 21, 2026

No cell service. No internet. No account. No monthly bill. Cheap LoRa radios pass short text messages hop-to-hop between nodes. Your phone pairs to your pocket node over Bluetooth and you text like normal — the radio does the rest.

---

## 1. OVERVIEW & ARCHITECTURE

Swarm Hub is three layers:

1. **Pocket nodes** — one per person. A small LoRa board in your pocket or on your belt. It talks Bluetooth to your phone.
2. **The mesh** — every node hears and repeats for the others. Messages flood hop-to-hop until they arrive. No tower, no server in the middle.
3. **Home base** — a solar repeater on your roof in Petersburg, plus a room server (store-and-forward hub) so family messages wait on YOUR hardware until the other person comes in range.

```
                         THE SWARM HUB SYSTEM
                         ====================

   YOUR POCKET                     THE AIR (915 MHz LoRa)              YOUR ROOF
   ------------                    -----------------------             ----------

  +-------------+   Bluetooth   +-------------+
  |  Moto G     | <===========> | Pocket node |---+
  |  MeshCore   |      BLE      | (Heltec V4  |   |
  |  app        |               |  or Wio L1) |   |
  +-------------+               +-------------+   |
                                                  |  LoRa hops
  +-------------+   Bluetooth   +-------------+   |  (line-of-sight,
  | Family      | <===========> | Pocket node |---+   miles per hop
  | phone       |      BLE      |  #2, #3...  |   |   with height)
  +-------------+               +-------------+   |
                                                  v
                                          +---------------+
                                          | ROOF REPEATER |
                                          | RAK WisBlock  |
                                          | solar + batt  |
                                          +-------+-------+
                                                  |
                                          +-------+-------+
                                          |  ROOM SERVER  |
                                          | (2nd board at |
                                          |  home base —  |
                                          |  holds msgs   |
                                          |  for offline  |
                                          |  family)      |
                                          +-------+-------+
                                                  |
                                     power options (pick one):
                                     [solar panel -> battery]
                                     [house 12V bank -> 5V buck]
                                     [USB wall power + battery backup]
```

**What it does:** text messages, node-to-node and in a private family "room." Short messages only — this is texting, not voice or internet.

**What it does not do:** phone calls, web, photos, GPS tracking of your kids in real time (a node can share its position if the owner turns that on — it is off unless you set it).

**Range reality (Petersburg terrain):** LoRa is line-of-sight. Pocket-to-pocket in town: often under a mile with buildings and trees. Rooftop repeater to pocket node: several miles on flat Illinois farmland. Height is everything — that is why the repeater goes on the roof, not in a window.

---

## 2. BILL OF MATERIALS — PICK YOUR TIER

Start with Tier A or B. Tier C is the home infrastructure, added in Phase 2. You do not need everything at once.

### Tier A — Zero-fuss starter (one node, ~$43)

| Item | What | Price (checked Dec 2026) |
|---|---|---|
| Seeed Wio Tracker L1 Pro — **MeshCore edition** | Pocket node, **pre-flashed with MeshCore**, battery included, GPS built in | ~$42.90 |

- Nothing to flash, nothing to solder. Charge it, pair it, message.
- Buy from Seeed Studio (MeshCore edition) or Amazon. **Get the MeshCore edition, not the regular one.**
- One node alone can only talk to nodes already near you. Two nodes (Tier B) is how you prove the mesh yourself.

### Tier B — Cheapest pair (two nodes, ~$50–90)

| Item | What | Price |
|---|---|---|
| 2× Heltec WiFi LoRa 32 **V4** — **915 MHz US version** | Pocket node boards, ESP32-S3 + SX1262, small OLED screen, USB-C | ~$20–30 each |
| 2× whip antennas, 915 MHz, 2–3 dBi, correct connector for the board | The stock antenna is mediocre; a real whip is the cheapest range upgrade there is | ~$10–15 pair |
| USB-C **data** cables | You own these — must be data cables, not charge-only | $0 |
| 2× small LiPo cells (JST connector, optional) | Makes the boards portable instead of USB-tethered | ~$8–12 each |

- **Buy the 915 MHz (US) version.** These boards also sell in 433/868 MHz for other regions. Wrong band = talks to nobody and is not legal here.
- Heltec V3 also works (~$20–30) and is the most documented board in existence. V4 is newer with more transmit power and a solar input — same money, buy V4 if you can find it in stock.
- These ship **bare** (no case, sometimes no battery). That is fine for testing. Cases come later — see the repurposed parts list.

### Tier C — Home infrastructure (rooftop repeater + room server, ~$60–110)

| Item | What | Price |
|---|---|---|
| RAK WisBlock starter kit (RAK4631 core + RAK19007 base board) | The repeater. nRF52840 chip = very low power draw, sips battery, ideal for solar | ~$35–40 |
| Small solar panel, 5–10 W, with output matching the RAK base board's solar input | Keeps the repeater alive with zero house wiring | ~$15–25 — *verify panel voltage/connector against the base board before buying* |
| 18650 cell(s) or LiPo pack for the RAK base board | Night/cloud storage for the repeater | ~$8–15 |
| Weatherproof enclosure (gasket-sealed project box or electrical junction box) | Repeater lives outdoors, 24/7 | ~$10–20 |
| Short mast / J-mount + cable ties or hose clamps | Gets the antenna above the roofline | ~$10–20 |
| Second board for the room server (another Heltec V4, or reuse a Tier B board) | Sits at home base indoors, runs Room Server firmware | ~$20–30 |
| Antenna for the repeater, 915 MHz whip, mounted vertical | Height + vertical = range | included with kit or ~$10 |

### Tier D — Repurposed parts (free — you already own most of this)

| Part | Becomes | Notes |
|---|---|---|
| Disposable vape cases + cells | Pocket node shell + 3.7 V Li-ion cell + USB charge board | This is the build from the Facebook post that started this. Cell and charger are half a node's power system. **Read the safety box below before opening one.** |
| Dead power banks | Bigger battery + charge board for a home node or repeater backup | Open carefully, keep the charge/protection board with its cell |
| Solar garden lights / solar phone chargers | Panel + battery for a small repeater or yard node | Low wattage — fine for an nRF52 (RAK) node, weak for an ESP32 (Heltec) node |
| Pill bottles, Altoids tins, PVC pipe, small food containers | Node enclosures | Metal tins block radio — use them only with the antenna outside the tin |
| Your 12 V battery bank + a 12 V→5 V buck converter | Wall-free power for the repeater or home node | You already know this wiring. See Blueprint 3 |

> **⚠ LI-ION SALVAGE SAFETY — READ FIRST**
> - **Never puncture, bend, crush, or cut a cell.** A punctured Li-ion can vent fire.
> - Work on a non-flammable surface, no metal tools shorting the tabs, tape every exposed terminal the moment it is free.
> - **Check the voltage** with a multimeter before using any salvaged cell. Healthy resting range is roughly 3.0–4.2 V. Below ~2.5 V, swollen, dented, torn wrapper, hot, or hissing = **do not use it, do not charge it.** Recycle it.
> - **Never charge a damaged or unknown cell unattended.** First charge: outside, on concrete, watched.
> - Keep the cell's original protection board attached whenever you can — especially vape and power-bank cells.
> - When in doubt, a new 18650 costs a few dollars. No node is worth a fire in a mobile home.

---

## 3. BLUEPRINTS

### Blueprint 1 — Anatomy of a node

Every node, whatever the shell, is the same five parts:

```
        [ ANTENNA ]  <- 915 MHz whip, VERTICAL, as high as you can get it
            |
   +--------+---------+
   |  LORA RADIO      |  SX1262 chip — does the actual long-range talking
   |  + BRAIN (MCU)   |  ESP32-S3 (Heltec) or nRF52840 (RAK/Wio)
   |                  |
   |  [screen]        |  tiny OLED — shows status + the Bluetooth pairing PIN
   +--+------------+--+
      |            |
 [ USB-C ]    [ BATTERY ]  <- 3.7 V Li-ion, charged through the board
  charge +       JST plug
  flash port
```

- **ESP32 boards (Heltec V3/V4):** more power-hungry, WiFi + Bluetooth, cheapest, best documented.
- **nRF52840 boards (RAK WisBlock, Heltec T114, Wio Tracker):** sip power — days to weeks on a battery. This is why the repeater is a RAK.
- The screen matters more than it looks: the Bluetooth pairing PIN shows on it.

### Blueprint 2 — Pocket node power wiring

Dead simple. The board is its own charge controller for a single cell.

```
  USB-C cable ──> [ BOARD ] ──charges──> [ 3.7V Li-ion cell ]
   (any USB         (built-in              (JST connector
    power)           charger)               on the board)

  Solar garden-light hack (advanced, optional):
  small panel ──> [ charge board from the light ] ──> [ cell ] ──> [ BOARD battery input ]
                  Only if the panel/charge board output matches a single-cell
                  Li-ion (4.2 V max). Measure it first. When unsure, charge by USB.
```

Rules:
- One cell per board unless the board's manual says otherwise. No series/parallel experiments on a board's built-in charger.
- Battery polarity: red = +, black = −. JST plugs are keyed but cheap cables exist with reversed wires — **check with a multimeter before first plug-in.** A reversed cell can kill the board instantly.

### Blueprint 3 — Rooftop repeater power (three options, pick one)

**Option 1 — Solar (recommended, zero house wiring):**

```
  [ 5–10W SOLAR PANEL ] ──> [ RAK base board SOLAR input ]
        (faces south,           (board handles charging)
         tilted up)                     |
                                   [ battery on base board ]
                                             |
                                   [ RAK4631 core = REPEATER ]
                                             |
                                   [ antenna, vertical, on mast ]
```

**Option 2 — 12 V battery bank (you already own this skill):**

```
  [ 12V BATTERY BANK ] ──> [ buck converter set to 5.0V ] ──> [ RAK USB/power input ]
        (fused + lead)         (measure 5.0V BEFORE plugging in)

  12 V straight into the board = dead board. The buck converter is not optional.
```

**Option 3 — USB wall power + battery backup (simplest, if the repeater sits indoors near an outlet with the antenna fed outside):**

```
  [ USB wall adapter ] ──> [ board ] ──> [ battery stays plugged in ]
  Power dies -> battery carries it. Power returns -> board recharges it.
```

### Blueprint 4 — Antenna placement rules

Antennas decide your range more than any other single thing.

1. **Vertical.** Whip antennas point straight up. A sideways antenna throws away most of your range.
2. **Height beats power.** Antenna on a roof mast will out-talk a stronger radio in a window every time. Get it above the roofline.
3. **Clear of metal.** Keep the whip at least a few inches from metal roofing edges, gutters, and the mast itself — mount it on top of the mast, not beside it.
4. **Line-of-sight is the law.** If the antenna can "see" it, you can probably talk to it. Trees and hills eat signal; flat farmland is your friend.
5. **Short cable runs.** Every foot of coax between board and antenna loses signal. Keep the board close to the antenna — that is why the whole repeater goes up in one weatherproof box.
6. **Stock antennas are the weak link.** The little stubby that ships in the box is for bench testing. A real 915 MHz whip is the first upgrade.

### Blueprint 5 — Repeater placement plan (double-wide, Petersburg)

```
        ROOF PLAN — not to scale, looking down

                 N
        +---------------------+
        |                     |      [M] = mast + repeater box,
        |      DOUBLE-WIDE    |            near the peak, toward
        |                     |            whichever end has the
        |                  [M]|            clearest view over open
        |                     |            fields (fewest trees)
        +---------------------+
                 |
        Room server + home node: INSIDE, near the repeater's
        side of the home, on USB power. Indoors is fine —
        it only needs to reach the roof repeater and your
        pocket node on the couch.
```

- **Mount:** short mast or J-mount screwed into a roof rafter or the fascia — **not** just into roof sheeting. Seal every screw hole with roofing sealant. Water leaks are the #1 way a radio project becomes a roof project.
- **Weatherproofing:** box opening faces DOWN or is gasket-sealed; cable entries from the bottom so rain runs off, not in; a drip loop in any cable. Add a small silica gel pack inside the box.
- **⚠ Lightning note:** a metal mast on a roof is a lightning target. Ground the mast to a ground rod with heavy copper wire, keep the antenna setup as low-profile as still clears the roofline, and accept the honest truth: a direct strike will kill the node and can follow wiring into the house. Solar option (Option 1) with NO wires into the house is the safest configuration — nothing conductive runs indoors. Disconnect-and-bring-in during severe storms is a valid plan for a $40 node.

---

## 4. FIRMWARE — ROLES, SETTINGS, NAMES

MeshCore firmware comes in **roles**. One board = one role. You flash the role you want; changing roles means re-flashing.

| Role | What it does | Which board gets it |
|---|---|---|
| **Companion (Bluetooth)** | Pairs with your phone app. This is your pocket texter. | Every pocket node (Wio, Heltecs) |
| **Repeater** | Autonomous relay. Hears packets, re-sends them, extends everyone's range. No phone needed after setup. | RAK WisBlock on the roof |
| **Room Server** | Store-and-forward hub. Holds room messages for members who are out of range or offline, delivers when they reconnect. | Second board at home base |

### The settings that matter

- **Frequency preset (US): `910.525 MHz, SF7, BW 62.5, CR 5`** — the recommended US preset. **Every node must match exactly** — frequency, spreading factor, bandwidth, coding rate. One node on a different preset is a node talking to itself.
- **Band:** 915 MHz US hardware, always.
- **Node names:** pick short, recognizable names. Your mesh name is public to anyone in radio range. Suggested pattern: `SwarmHub-Jeramy`, `SwarmHub-Home`, `SwarmHub-Roof`. Family: first name or callsign of their choosing.
- **⚠ Repeater admin password: CHANGE IT.** A fresh repeater's admin password is literally **`password`**. Anyone in range who knows MeshCore defaults could reconfigure your repeater. Set your own during setup (Step 8 below) before the box goes on the roof.

### Family room (on the Room Server)

- The room server hosts a named room — e.g. `Adams Family`.
- Each family member's companion node joins the room from the app once, while in range of the room server.
- Messages posted to the room are held by the server and delivered to members when they come back in range. Nobody outside the room's membership gets the messages from the server.
- Honest note: MeshCore rooms are a convenience layer on a public mesh — treat room traffic as "private-ish," not bank-account private. House rules apply: nothing in a mesh message you would not say on a CB radio.

### Phase 2 — the firmware fork (NOT required to run)

MeshCore is open source. Later, if you want it, a light fork changes only:

- Default node-name prefix (`SwarmHub-`)
- Your family preset baked in as the default
- Branding on the boot screen
- Your room server pre-configured

The fork is polish. Stock firmware runs the whole system in this guide. Do not let the fork delay Phase 1.

---

## 5. HOW TO BUILD — STEP BY STEP

Everything here is phone-feasible from your Moto G unless a step says otherwise. Each flashing step lists the phone-only route first.

### Step 0 — Before anything arrives

1. Install the **MeshCore companion app** on the Moto G (Google Play: "MeshCore" — or the official APK link from meshcore.io / the MeshCore FAQ).
2. Charge every battery and board you receive before first use.
3. Confirm every board says **915 MHz / US** on the box or listing. Wrong band = return it, do not flash it and hope.

### Step 1 — Flash the pocket nodes (skip for the Wio Tier A — it arrives flashed)

**Route 1 — Pre-flashed (easiest):** buy pre-flashed (Wio MeshCore edition) and skip to Step 2.

**Route 2 — nRF52840 boards (RAK, T114, Wio family) from the phone:** these boards take firmware by **UF2 drag-and-drop** or the **nRF DFU app** (free, Android). Double-tap the board's reset button to enter bootloader mode, then either copy the `.uf2` file to the board (it appears as a USB drive over a USB-OTG cable) or use the nRF DFU app over Bluetooth. *Verify the current MeshCore instructions for your exact board before starting — the flow differs slightly per board.*

**Route 3 — ESP32 boards (Heltec V3/V4) from Termux:** ESP32 boards flash over USB serial. From Termux on the Moto G: USB-OTG cable to the board, `esptool` (pip) writes the firmware `.bin` files at the addresses the MeshCore release specifies. *Verify the exact esptool command and addresses from the MeshCore docs for your board and firmware version before running — wrong addresses = a board that needs a re-flash, not a brick, but save yourself the loop.*

**Route 4 — Borrowed computer (fastest, if available):** **flasher.meshcore.io** in desktop Chrome or Edge. It uses Web Serial, which **phone browsers do not have** — this is the one step in the whole build that wants a real computer. Plug in, pick board, pick **Companion (Bluetooth)** role, erase (first install), flash. Two minutes per board.

Whichever route: **flash the Companion (Bluetooth) role** on pocket nodes. The USB companion build has no Bluetooth — wrong one for a phone.

### Step 2 — Pair the first node

1. Power the node on. Watch its little screen.
2. Open the MeshCore app → scan → select your node → connect.
3. The app asks for a **pairing PIN — it is shown on the node's screen.** Type what the screen says.
4. Name the node (`SwarmHub-Jeramy`).

### Step 3 — Set the preset

1. In the app's radio settings for the node, set: **910.525 MHz · SF7 · BW 62.5 · CR 5**.
2. Write these four numbers on a card and keep it with the gear. Every future node gets the same four numbers, no exceptions.

### Step 4 — Flash and pair node #2

Repeat Steps 1–3 for the second node (name: `SwarmHub-2` for now). Pair it to a second phone if you have one handy, or pair it to the same phone and switch between them in the app for the test.

### Step 5 — Two-node walk test (the range truth-teller)

1. Leave node #2 at home, powered, in a window facing the direction you will walk.
2. Walk node #1 away in a straight line. Every couple of minutes, send a short test message ("test 1", "test 2"...).
3. Note where replies stop. That is your real pocket-to-pocket range in your real terrain — believe it over any number on a box.
4. Repeat walking toward open fields vs. toward town. Buildings and trees will show up in your results.
5. Write the results down. They decide where the repeater earns its keep.

### Step 6 — Build the repeater (bench first)

1. Assemble the RAK WisBlock: core module clicked into the base board, battery connected (check polarity), antenna connected.
2. Flash the **Repeater** role (same routes as Step 1 — RAK is nRF52840, so Route 2 works from the phone).
3. Power it on the bench. From your pocket node/app, confirm you can see the repeater appear on the mesh.
4. Send test messages with the repeater on vs. off. You should see it relaying.

### Step 7 — Weatherproof and mount the repeater

1. Board + battery into the enclosure, antenna out the top or on the mast, cable entries from the bottom, silica pack in.
2. Solar panel (Option 1): mount facing south, tilted, wire to the base board's solar input. **Or** 12 V bank (Option 2): fused lead → buck converter → measure **5.0 V** → board.
3. Mast up per Blueprint 5. Seal the screws. Ground the mast (Blueprint 5 lightning note).

### Step 8 — Lock down the repeater

1. From the app (in range, before you come down off the roof mentally), connect to the repeater's admin.
2. **Change the admin password from `password` to your own.** Do not skip this.
3. Confirm the repeater is on the family preset (910.525 / SF7 / BW62.5 / CR5).

### Step 9 — Set up the room server

1. Second board at home base, indoors, on steady USB power (+ battery plugged in as backup).
2. Flash the **Room Server** role.
3. Create the family room (e.g. `Adams Family`) and note the room details somewhere safe — treat them like a house key.

### Step 10 — Add the family

1. Each person: companion node flashed (or a pre-flashed Wio), app installed, paired (PIN is on their node's screen).
2. Same preset on every node. Same four numbers. Every time.
3. While in range of home base, each person joins the family room from the app.
4. Test: one person walks out of direct range; send a room message; when they return, the room server delivers it. That delivery is the whole point of Swarm Hub — store-and-forward on your own hardware.

### Step 11 — Daily use

- Pocket node charged = you are on the mesh. That is the whole routine.
- The app shows which nodes you can currently hear and message history per contact/room.
- Repeater needs nothing. Check it after big storms.

### Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Flasher/computer can't see the board | **Charge-only USB cable** — the #1 support question in all of mesh radio | Use a known data cable (the one that came with a phone/camera) |
| Board never appears in the app scan | Wrong firmware role (USB companion has no Bluetooth), or board not booted | Re-flash **Companion (Bluetooth)**; wait a few seconds after power-on; grant the app Bluetooth + Location permissions on Android |
| App asks for a PIN and you don't see one | The PIN is on the **node's screen** | Look at the little OLED; it shows a 6-digit pairing PIN |
| Two nodes in the same room can't hear each other | **Wrong band** (868 MHz board) or **mismatched preset** | Check the board is 915 MHz US; set both to 910.525 / SF7 / BW62.5 / CR5 |
| Messages send but nothing ever comes back | Out of range, antenna sideways, or antenna not connected | Antenna VERTICAL and screwed on; do the walk test (Step 5) to learn your real range |
| **Never run a LoRa board with NO antenna attached** | Transmitting with no antenna can damage the radio | Antenna on BEFORE power on. Every time. |
| Repeater stopped relaying after a storm | Dead battery, water in the box, or it was reconfigured | Check charge/solar, dry the box, re-check admin settings — and confirm you changed the default password (Step 8) |
| Range is much worse than expected | Antenna low, indoors, or near metal | Height first: get the antenna up and outside before buying anything else |
| Node pairs but drops constantly (Heltec V3) | V3's Bluetooth antenna is a tiny coil with a few feet of range | Keep phone and node in the same pocket/coat; V4 and nRF boards have better Bluetooth manners |

---

## 6. APP BRIDGE — PHASE 2 SPEC (no code yet)

The stock MeshCore app runs Swarm Hub fine. This section is the spec for YOUR app, later, in your normal pipeline (Capacitor + GitHub Actions, AtotheI branding).

**How an app talks to a node:** the MeshCore **companion protocol** — the node is a serial device. The app connects over **Bluetooth LE** (or USB serial) and exchanges framed commands/events with the node: send message, incoming message, contact list, radio settings, node status. The radio work stays on the node; the app is screen, keyboard, and storage.

**Swarm Hub app — v1 scope:**
- Pair/manage your node (same PIN flow)
- Contacts = mesh nodes you have heard, with your own nicknames
- Family room messaging via your room server
- Radio settings screen with the family preset locked as the default
- Offline message store on the phone (messages live on YOUR phone, no cloud)

**AuroraOS agent-as-contact concept (Phase 3 idea, spec only):** a home-base node wired to a small always-on computer at the house runs a bridge: messages addressed to it are answered by your local AI stack (AuroraOS) and replied over the mesh. From the field, it looks like texting a contact named `SwarmHub-Home`. No internet involved — the brain is in your house, the radio is the road to it. This needs the bridge built and tested before anyone depends on it; it is a spec, not a promise.

**Rules that do not change in any phase:** no cloud account, no telemetry, earnings/app data from your other apps never touch the mesh, and the stock MeshCore app must always keep working as the fallback.

---

## 7. SAFETY & LEGAL

- **License:** 915 MHz is an ISM band — **license-free in the US** for this kind of low-power radio. No ham license, no registration, no call sign required for MeshCore at stock settings.
- **Stay stock:** use the boards at their factory power with normal antennas. Cranking power or adding amplifiers can push you outside the rules the boards were certified under — and it is not needed; height beats power.
- **Band discipline:** 915 MHz hardware only. The 868 MHz version is Europe's band; using it here is both useless (nobody to talk to) and not permitted.
- **Li-ion:** the full salvage rules are in the Tier D safety box. Short version: never puncture, check voltage, never charge damaged cells, protection board stays with the cell.
- **Roof work:** ladder safety beats radio enthusiasm. Two people, dry day, and the mast work happens before any storm season deadlines you set yourself.
- **Lightning:** see Blueprint 5. Solar + no wires into the house is the safest build.
- **Expectations:** the mesh is public radio. Anyone with a $25 board in range can hear that traffic exists; MeshCore direct messages and rooms add friction, not secrecy. **House rule: nothing on the mesh you would not say out loud at the gas station.**

---

## 8. COSTS SUMMARY & ROADMAP

| Tier | Gets you | Cost |
|---|---|---|
| A — Zero-fuss starter | 1 pre-flashed pocket node | ~$43 |
| B — Cheapest pair | 2 pocket nodes, antennas, batteries | ~$50–90 |
| C — Home infrastructure | Solar roof repeater + room server | ~$60–110 |
| D — Repurposed | Shells, cells, panels, enclosures from the junk drawer | ~$0 + safety time |
| **Full system (B + C + D)** | **Family mesh with home base** | **~$110–200, once. $0/month, forever.** |

Compare honestly: that is less than two months of the Starlink bill that got suspended — and nobody can suspend a radio you own.

### Roadmap

- **Phase 1 — Two nodes talking.** Tier A or B. Flash, pair, preset, walk test. *Done when: a message crosses your yard both ways.*
- **Phase 2 — Home base.** Tier C. Repeater on the roof (password changed), room server running, family joined, out-of-range delivery tested. *Done when: a message sent to someone out of range is waiting for them when they get home.*
- **Phase 3 — Yours.** Firmware fork (defaults + branding) and/or the Swarm Hub companion app + AuroraOS bridge, per Section 6. *Done when: it still works exactly like Phase 2, but it says AtotheI on it.*

### Before-you-buy checklist

- [ ] Every board: **915 MHz US** in the listing title, not just the description
- [ ] Wio: **MeshCore edition** specifically
- [ ] Solar panel voltage/connector vs. RAK base board input — *verify before buying*
- [ ] Antennas: 915 MHz, connector matches your board (IPEX/U.FL pigtail vs SMA differ per board — check your board's listing)
- [ ] At least one known **data** USB cable in the house
- [ ] Multimeter charged — you will check battery polarity and salvaged cells with it

*Prices are Dec 2026 ballparks from US vendors (Seeed, Amazon, Rokland, Heltec) and move around. Anything marked "verify" — verify it against the actual listing before money moves.*
