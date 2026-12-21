import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MeshCoreClient } from './meshcore/client';
import type { Contact, MeshCoreEvent } from './meshcore/protocol';
import { bytesToHex, CONTACT_TYPE } from './meshcore/protocol';
import {
  BleMeshTransport,
  isBluetoothEnabled,
  scanForNodes,
  stopScan,
  type BleDeviceOption,
} from './ble/bleTransport';
import {
  loadContacts,
  loadMessages,
  loadSettings,
  newMessageId,
  saveContacts,
  saveMessages,
  saveSettings,
  type StoredContact,
  type StoredMessage,
} from './store';
import { HotspotSwarm, type HotspotStatus } from './hotspot/hotspot';
import { MAX_TEXT_LEN as LAN_MAX_TEXT_LEN, type LanPeer } from './hotspot/protocol';

type Tab = 'connect' | 'hotspot' | 'chats' | 'settings';

/** Conversation key for Hotspot Mode chats — kept apart from MeshCore chats. */
const lanKey = (deviceId: string) => `lan:${deviceId}`;

const US_PRESET = '910.525 MHz · SF7 · BW 62.5 · CR 5';
const BUILD_GUIDE_URL = 'https://github.com/jeramyadams37-dev/swarm-hub';

function contactLabel(c: StoredContact): string {
  return c.name?.trim() ? c.name : `Node ${c.publicKeyHex.slice(0, 8)}`;
}
function typeLabel(t: number): string {
  switch (t) {
    case CONTACT_TYPE.CHAT:
      return 'Chat node';
    case CONTACT_TYPE.REPEATER:
      return 'Repeater';
    case CONTACT_TYPE.ROOM:
      return 'Room server';
    case CONTACT_TYPE.SENSOR:
      return 'Sensor';
    default:
      return 'Node';
  }
}
function fmtTime(ts: number): string {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDay(ts: number): string {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function fmtAgo(msEpoch: number): string {
  const secs = Math.max(0, Math.round((Date.now() - msEpoch) / 1000));
  if (secs < 5) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  return `${Math.floor(secs / 60)}m ago`;
}
function lanStatusLabel(m: StoredMessage): string {
  if (!m.outgoing) return '';
  switch (m.status) {
    case 'pending':
      return ' · sending…';
    case 'sent':
      return ' · delivered';
    case 'failed':
      return ' · not delivered';
    default:
      return '';
  }
}

export default function App() {
  const clientRef = useRef<MeshCoreClient | null>(null);
  if (!clientRef.current) clientRef.current = new MeshCoreClient();
  const client = clientRef.current;
  const transportRef = useRef<BleMeshTransport | null>(null);

  const [tab, setTab] = useState<Tab>('connect');
  const [connState, setConnState] = useState(client.state);
  const [btOn, setBtOn] = useState<boolean | null>(null);
  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<BleDeviceOption[]>([]);
  const [connectError, setConnectError] = useState('');
  const [nodeName, setNodeName] = useState('');
  const [nodeKeyHex, setNodeKeyHex] = useState('');
  const [fwVer, setFwVer] = useState('');
  const [batteryMv, setBatteryMv] = useState<number | null>(null);

  const [contacts, setContacts] = useState<StoredContact[]>(() => loadContacts());
  const [messages, setMessages] = useState<StoredMessage[]>(() => loadMessages());
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState('');
  const [nameDraft, setNameDraft] = useState('');

  // ---- Hotspot Mode (local LAN swarm) ----
  const swarmRef = useRef<HotspotSwarm | null>(null);
  const [hsStatus, setHsStatus] = useState<HotspotStatus>('off');
  const [hsError, setHsError] = useState('');
  const [peers, setPeers] = useState<LanPeer[]>([]);
  const [openLanId, setOpenLanId] = useState<string | null>(null);
  const [lanDraft, setLanDraft] = useState('');
  const [lanSendError, setLanSendError] = useState('');
  const [lanNameDraft, setLanNameDraft] = useState('');
  const [, setNowTick] = useState(0);

  const lanDisplayName = useCallback((): string => {
    const s = loadSettings();
    return s.lanName.trim() || s.nodeName.trim() || 'Swarm Hub user';
  }, []);

  useEffect(() => saveContacts(contacts), [contacts]);
  useEffect(() => saveMessages(messages), [messages]);

  const upsertContact = useCallback((c: Contact) => {
    const stored: StoredContact = {
      publicKeyHex: c.publicKeyHex,
      name: c.name,
      type: c.type,
      lastAdvert: c.lastAdvert,
      lastMod: c.lastMod,
    };
    setContacts((prev) => {
      const i = prev.findIndex((p) => p.publicKeyHex === stored.publicKeyHex);
      if (i >= 0) {
        const next = [...prev];
        next[i] = stored;
        return next;
      }
      return [...prev, stored];
    });
  }, []);

  const appendMessage = useCallback((m: StoredMessage) => {
    setMessages((prev) => [...prev, m]);
  }, []);

  // The Hotspot Mode swarm is created lazily on first use (it needs the
  // persisted device id). appendMessage above must exist first — the
  // swarm's onMessage callback writes incoming LAN chats through it.
  const getSwarm = useCallback((): HotspotSwarm => {
    if (!swarmRef.current) {
      let s = loadSettings();
      if (!s.deviceId) {
        s = { ...s, deviceId: `dev-${newMessageId()}` };
        saveSettings(s);
      }
      swarmRef.current = new HotspotSwarm(s.deviceId, lanDisplayName, {
        onPeersChanged: (p) => setPeers(p),
        onStatusChange: (status, detail) => {
          setHsStatus(status);
          if (status === 'error' && detail) setHsError(detail);
          if (status === 'starting' || status === 'on') setHsError('');
        },
        onMessage: (peer, text) => {
          appendMessage({
            id: newMessageId(),
            contactKeyHex: lanKey(peer.deviceId),
            outgoing: false,
            text,
            timestamp: Math.floor(Date.now() / 1000),
            status: 'received',
          });
        },
      });
    }
    return swarmRef.current;
  }, [lanDisplayName, appendMessage]);

  const doHotspotToggle = useCallback(async () => {
    const swarm = getSwarm();
    if (hsStatus === 'on' || hsStatus === 'starting') {
      await swarm.stop();
      setOpenLanId(null);
    } else {
      setHsError('');
      await swarm.start().catch(() => undefined); // error surfaces via onStatusChange
    }
  }, [getSwarm, hsStatus]);

  const openLanPeer = openLanId ? peers.find((p) => p.deviceId === openLanId) : undefined;
  const openLanMessages = useMemo(
    () =>
      openLanId
        ? messages
            .filter((m) => m.contactKeyHex === lanKey(openLanId))
            .sort((a, b) => a.timestamp - b.timestamp)
        : [],
    [messages, openLanId],
  );

  const doLanSend = useCallback(async () => {
    const text = lanDraft.trim();
    if (!text || !openLanId) return;
    const peer = getSwarm().peers().find((p) => p.deviceId === openLanId);
    if (!peer) {
      setLanSendError('That person is not on the network right now — they may have left or lost WiFi.');
      return;
    }
    setLanSendError('');
    const msg: StoredMessage = {
      id: newMessageId(),
      contactKeyHex: lanKey(openLanId),
      outgoing: true,
      text,
      timestamp: Math.floor(Date.now() / 1000),
      status: 'pending',
    };
    appendMessage(msg);
    setLanDraft('');
    const delivered = await getSwarm().sendText(peer, text);
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, status: delivered ? 'sent' : 'failed' } : m)),
    );
    if (!delivered) {
      setLanSendError('Not delivered — no answer from their phone. It may be asleep or off the network.');
    }
  }, [lanDraft, openLanId, getSwarm, appendMessage]);

  // Keep "last seen" labels fresh while the Hotspot tab is open.
  useEffect(() => {
    if (tab !== 'hotspot') return;
    const t = setInterval(() => setNowTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [tab]);

  const applyLanName = useCallback(() => {
    const s = loadSettings();
    saveSettings({ ...s, lanName: lanNameDraft.trim() });
  }, [lanNameDraft]);

  // Wire client events once.
  useEffect(() => {
    const offState = client.onState((s) => {
      setConnState(s);
      if (s === 'connected') {
        setTab('chats');
        if (client.selfInfo) {
          setNodeName(client.selfInfo.name);
          setNodeKeyHex(client.selfInfo.publicKeyHex);
          const s = loadSettings();
          saveSettings({ ...s, nodeName: client.selfInfo.name });
        }
        if (client.deviceInfo) {
          setFwVer(client.deviceInfo.ver || `fw ${client.deviceInfo.fwVer}`);
        }
        for (const c of client.contacts) upsertContact(c);
        void client.getBattAndStorage().then((b) => setBatteryMv(b?.batteryMv ?? null));
      }
      if (s === 'disconnected') {
        setBatteryMv(null);
      }
    });
    const offEvent = client.onEvent((ev: MeshCoreEvent) => {
      if (ev.kind === 'contact') upsertContact(ev.contact);
      if (ev.kind === 'pushNewAdvert') upsertContact(ev.contact);
      if (ev.kind === 'endOfContacts') {
        for (const c of client.contacts) upsertContact(c);
      }
      if (ev.kind === 'contactMsg') {
        // Match the sender to a known contact by pubkey prefix.
        setContacts((prev) => {
          const match = prev.find((p) =>
            p.publicKeyHex.toLowerCase().startsWith(ev.msg.pubKeyPrefixHex.toLowerCase()),
          );
          const key = match ? match.publicKeyHex : `unknown:${ev.msg.pubKeyPrefixHex}`;
          appendMessage({
            id: newMessageId(),
            contactKeyHex: key,
            outgoing: false,
            text: ev.msg.text,
            timestamp: ev.msg.senderTimestamp || Math.floor(Date.now() / 1000),
            status: 'received',
          });
          return prev;
        });
      }
    });
    return () => {
      offState();
      offEvent();
    };
  }, [client, upsertContact, appendMessage]);

  useEffect(() => {
    void isBluetoothEnabled().then(setBtOn);
    const s = loadSettings();
    if (s.nodeName) setNameDraft(s.nodeName);
    if (s.lanName) setLanNameDraft(s.lanName);
  }, []);

  const doScan = useCallback(async () => {
    setConnectError('');
    setDevices([]);
    setScanning(true);
    try {
      await scanForNodes((d) =>
        setDevices((prev) => (prev.some((p) => p.deviceId === d.deviceId) ? prev : [...prev, d])),
      );
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  }, []);

  const doConnect = useCallback(
    async (d: BleDeviceOption) => {
      setConnectError('');
      await stopScan();
      setScanning(false);
      const transport = new BleMeshTransport(d.deviceId);
      transportRef.current = transport;
      try {
        await transport.connect();
        await client.attach(transport);
      } catch (err) {
        setConnectError(
          (err instanceof Error ? err.message : 'Connection failed') +
            ' — if the node asks for a PIN, it is shown on the node’s own screen.',
        );
        await transport.disconnect().catch(() => undefined);
      }
    },
    [client],
  );

  const doDisconnect = useCallback(async () => {
    client.detach();
    await transportRef.current?.disconnect().catch(() => undefined);
    transportRef.current = null;
  }, [client]);

  const conversations = useMemo(() => {
    const byKey = new Map<string, StoredMessage[]>();
    for (const m of messages) {
      const arr = byKey.get(m.contactKeyHex) ?? [];
      arr.push(m);
      byKey.set(m.contactKeyHex, arr);
    }
    const rows = contacts
      .filter((c) => c.type === CONTACT_TYPE.CHAT || byKey.has(c.publicKeyHex))
      .map((c) => {
        const msgs = (byKey.get(c.publicKeyHex) ?? []).slice().sort((a, b) => a.timestamp - b.timestamp);
        return { contact: c, msgs, last: msgs[msgs.length - 1] };
      })
      .sort((a, b) => (b.last?.timestamp ?? b.contact.lastAdvert) - (a.last?.timestamp ?? a.contact.lastAdvert));
    return rows;
  }, [contacts, messages]);

  const openContact = openKey ? contacts.find((c) => c.publicKeyHex === openKey) : undefined;
  const openMessages = useMemo(
    () =>
      openKey
        ? messages.filter((m) => m.contactKeyHex === openKey).sort((a, b) => a.timestamp - b.timestamp)
        : [],
    [messages, openKey],
  );

  const doSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || !openContact) return;
    if (connState !== 'connected') {
      setSendError('No node connected — connect your radio first.');
      return;
    }
    setSendError('');
    const msg: StoredMessage = {
      id: newMessageId(),
      contactKeyHex: openContact.publicKeyHex,
      outgoing: true,
      text,
      timestamp: Math.floor(Date.now() / 1000),
      status: 'pending',
    };
    appendMessage(msg);
    setDraft('');
    try {
      const full = client.contacts.find((c) => c.publicKeyHex === openContact.publicKeyHex);
      if (!full) throw new Error('Contact not in the radio’s list yet — try again after a refresh.');
      await client.sendText(full, text);
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, status: 'sent' } : m)));
    } catch (err) {
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, status: 'failed' } : m)));
      setSendError(err instanceof Error ? err.message : 'Send failed');
    }
  }, [draft, openContact, connState, client, appendMessage]);

  const applyNodeName = useCallback(async () => {
    const name = nameDraft.trim();
    if (!name) return;
    saveSettings({ ...loadSettings(), nodeName: name });
    if (connState === 'connected') {
      await client.setAdvertName(name).catch(() => undefined);
      setNodeName(name);
    }
  }, [nameDraft, connState, client]);

  const connected = connState === 'connected';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">🐝</span>
          <div>
            <div className="brand-name">Swarm Hub</div>
            <div className="brand-sub">by AtotheI · off-grid mesh messaging</div>
          </div>
        </div>
        <div className={`conn-pill ${connected ? 'on' : connState === 'connecting' ? 'busy' : 'off'}`}>
          {connected ? `● ${nodeName || 'Node connected'}` : connState === 'connecting' ? '● Connecting…' : '○ No node'}
        </div>
      </header>

      <main className="main">
        {tab === 'connect' && (
          <section>
            <h2>Connect your node</h2>
            {btOn === false && (
              <div className="card warn">
                Bluetooth looks off. Turn Bluetooth on, then scan. (This screen also needs the
                Bluetooth + Location permissions Android asks for.)
              </div>
            )}
            {!connected && (
              <>
                <p className="muted">
                  Power on your MeshCore companion node, then scan. The node’s pairing PIN shows on
                  the node’s own screen — Android will ask for it.
                </p>
                <button className="primary" onClick={doScan} disabled={scanning}>
                  {scanning ? 'Scanning…' : devices.length ? 'Scan again' : 'Scan for nodes'}
                </button>
                {scanning && (
                  <button className="ghost" onClick={() => void stopScan().then(() => setScanning(false))}>
                    Stop scan
                  </button>
                )}
                {connectError && <div className="card warn">{connectError}</div>}
                <div className="device-list">
                  {devices.map((d) => (
                    <button key={d.deviceId} className="device" onClick={() => void doConnect(d)}>
                      <span className="device-name">{d.name}</span>
                      <span className="device-meta">{d.rssi != null ? `${d.rssi} dBm` : ''} · tap to connect</span>
                    </button>
                  ))}
                  {!scanning && devices.length === 0 && (
                    <p className="muted">
                      No nodes found yet. A node only shows up if it is powered, flashed with the
                      Companion (Bluetooth) firmware, and in range.
                    </p>
                  )}
                </div>
              </>
            )}
            {connected && (
              <div className="card">
                <div className="kv">
                  <span>Node</span>
                  <b>{nodeName || '—'}</b>
                </div>
                <div className="kv">
                  <span>Public key</span>
                  <code>{nodeKeyHex ? `${nodeKeyHex.slice(0, 16)}…` : '—'}</code>
                </div>
                <div className="kv">
                  <span>Firmware</span>
                  <b>{fwVer || '—'}</b>
                </div>
                <div className="kv">
                  <span>Battery</span>
                  <b>{batteryMv != null ? `${(batteryMv / 1000).toFixed(2)} V` : '—'}</b>
                </div>
                <div className="kv">
                  <span>Radio preset</span>
                  <b>{US_PRESET}</b>
                </div>
                <button className="ghost danger" onClick={() => void doDisconnect()}>
                  Disconnect
                </button>
              </div>
            )}
          </section>
        )}

        {tab === 'hotspot' && !openLanId && (
          <section>
            <h2>Hotspot Mode — local swarm</h2>
            <div className="card">
              <div className="kv">
                <span>On this network</span>
                <b>
                  {hsStatus === 'on'
                    ? `${peers.length} ${peers.length === 1 ? 'person' : 'people'} + you`
                    : '—'}
                </b>
              </div>
              <div className="kv">
                <span>Status</span>
                <b>
                  {hsStatus === 'on'
                    ? 'In the swarm'
                    : hsStatus === 'starting'
                      ? 'Joining…'
                      : hsStatus === 'error'
                        ? 'Could not join'
                        : 'Not joined'}
                </b>
              </div>
              <div className="kv">
                <span>You appear as</span>
                <b>{lanDisplayName()}</b>
              </div>
              <button className="primary" onClick={() => void doHotspotToggle()} disabled={hsStatus === 'starting'}>
                {hsStatus === 'on' ? 'Leave the swarm' : 'Join the local swarm'}
              </button>
              {hsError && <div className="card warn">{hsError}</div>}
            </div>
            {hsStatus !== 'on' && (
              <p className="muted">
                Turn on your hotspot (or join the same WiFi), open Swarm Hub on the other phones,
                and you'll see each other here. Range is WiFi range — this is your local bubble.
                No LoRa node and no internet needed.
              </p>
            )}
            {hsStatus === 'on' && peers.length === 0 && (
              <p className="muted">
                You're in — nobody else yet. Other phones need Swarm Hub open on THIS network with
                Hotspot Mode joined. People appear within a few seconds of joining and drop off
                about 15 seconds after they leave.
              </p>
            )}
            <div className="convo-list">
              {peers.map((p) => {
                const last = messages
                  .filter((m) => m.contactKeyHex === lanKey(p.deviceId))
                  .sort((a, b) => a.timestamp - b.timestamp)
                  .pop();
                return (
                  <button key={p.deviceId} className="convo" onClick={() => setOpenLanId(p.deviceId)}>
                    <span className="convo-name">{p.name}</span>
                    <span className="convo-type">Hotspot · seen {fmtAgo(p.lastSeen)}</span>
                    <span className="convo-last">
                      {last ? `${last.outgoing ? 'You: ' : ''}${last.text}` : 'No messages yet'}
                    </span>
                    <span className="convo-time">{last ? fmtDay(last.timestamp) : ''}</span>
                  </button>
                );
              })}
            </div>
            <p className="muted small">
              Honest fine print: Hotspot chats travel in plain text on this local network — anyone
              else on the same WiFi/hotspot could read them. Nothing leaves this network, and
              nothing is stored anywhere but the phones in the chat.
            </p>
          </section>
        )}

        {tab === 'hotspot' && openLanId && (
          <section className="thread">
            <div className="thread-head">
              <button
                className="ghost"
                onClick={() => {
                  setOpenLanId(null);
                  setLanSendError('');
                }}
              >
                ← Hotspot
              </button>
              <div>
                <div className="thread-name">{openLanPeer ? openLanPeer.name : 'Hotspot chat'}</div>
                <div className="muted small">
                  {openLanPeer
                    ? `On this network · seen ${fmtAgo(openLanPeer.lastSeen)}`
                    : 'Not on the network right now'}
                </div>
              </div>
            </div>
            <div className="thread-msgs">
              {openLanMessages.map((m) => (
                <div key={m.id} className={`bubble ${m.outgoing ? 'out' : 'in'}`}>
                  <div>{m.text}</div>
                  <div className="bubble-meta">
                    {fmtTime(m.timestamp)}
                    {lanStatusLabel(m)}
                  </div>
                </div>
              ))}
              {openLanMessages.length === 0 && <p className="muted">No messages in this chat yet.</p>}
            </div>
            {lanSendError && <div className="card warn">{lanSendError}</div>}
            <div className="compose">
              <input
                value={lanDraft}
                onChange={(e) => setLanDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void doLanSend();
                }}
                placeholder={hsStatus === 'on' ? 'Message (local network only)' : 'Join the swarm to send'}
                maxLength={LAN_MAX_TEXT_LEN}
                disabled={hsStatus !== 'on'}
              />
              <button className="primary" onClick={() => void doLanSend()} disabled={!lanDraft.trim() || hsStatus !== 'on'}>
                Send
              </button>
            </div>
          </section>
        )}

        {tab === 'chats' && !openKey && (
          <section>
            <h2>Chats</h2>
            {!connected && (
              <div className="card warn">
                No node connected. Your saved chats are below — connect your radio from the
                Connect tab to send or receive. Nothing here is fake: if it is not listed, it has
                not happened.
              </div>
            )}
            {conversations.length === 0 && (
              <p className="muted">
                No contacts yet. When your node hears other nodes’ adverts, they appear here after
                you connect. Go run the two-node walk test from the build guide.
              </p>
            )}
            <div className="convo-list">
              {conversations.map(({ contact, last }) => (
                <button
                  key={contact.publicKeyHex}
                  className="convo"
                  onClick={() => setOpenKey(contact.publicKeyHex)}
                >
                  <span className="convo-name">{contactLabel(contact)}</span>
                  <span className="convo-type">{typeLabel(contact.type)}</span>
                  <span className="convo-last">
                    {last ? `${last.outgoing ? 'You: ' : ''}${last.text}` : 'No messages yet'}
                  </span>
                  <span className="convo-time">{last ? fmtDay(last.timestamp) : ''}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {tab === 'chats' && openKey && (
          <section className="thread">
            <div className="thread-head">
              <button className="ghost" onClick={() => setOpenKey(null)}>
                ← Chats
              </button>
              <div>
                <div className="thread-name">{openContact ? contactLabel(openContact) : openKey}</div>
                <div className="muted small">{openContact ? typeLabel(openContact.type) : ''}</div>
              </div>
            </div>
            <div className="thread-msgs">
              {openMessages.map((m) => (
                <div key={m.id} className={`bubble ${m.outgoing ? 'out' : 'in'}`}>
                  <div>{m.text}</div>
                  <div className="bubble-meta">
                    {fmtTime(m.timestamp)}
                    {m.outgoing && m.status !== 'received' ? ` · ${m.status}` : ''}
                  </div>
                </div>
              ))}
              {openMessages.length === 0 && <p className="muted">No messages in this chat yet.</p>}
            </div>
            {sendError && <div className="card warn">{sendError}</div>}
            <div className="compose">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void doSend();
                }}
                placeholder={connected ? 'Message (max ~160 chars over the mesh)' : 'Connect a node to send'}
                maxLength={170}
              />
              <button className="primary" onClick={() => void doSend()} disabled={!draft.trim()}>
                Send
              </button>
            </div>
          </section>
        )}

        {tab === 'settings' && (
          <section>
            <h2>Settings</h2>
            <div className="card">
              <label className="field-label">Your node name</label>
              <p className="muted small">
                Shown in adverts so other nodes know who you are. Applies to the radio next time
                you are connected{nodeName ? ` — current: ${nodeName}` : ''}.
              </p>
              <div className="row">
                <input value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} maxLength={32} placeholder="SwarmHub-Jeramy" />
                <button className="primary" onClick={() => void applyNodeName()}>
                  Save
                </button>
              </div>
            </div>
            <div className="card">
              <label className="field-label">Your Hotspot Mode name</label>
              <p className="muted small">
                The name other phones see in Hotspot Mode on your local network. Leave blank to use
                your node name. It is announced only on your own WiFi/hotspot — nowhere else.
              </p>
              <div className="row">
                <input value={lanNameDraft} onChange={(e) => setLanNameDraft(e.target.value)} maxLength={32} placeholder="Jeramy" />
                <button className="primary" onClick={applyLanName}>
                  Save
                </button>
              </div>
            </div>
            <div className="card">
              <div className="kv">
                <span>US radio preset</span>
                <b>{US_PRESET}</b>
              </div>
              <p className="muted small">
                Every Swarm Hub node must use exactly this preset — frequency, spreading factor,
                bandwidth and coding rate. A node on a different preset is a node talking to
                itself. Set it on the radio with the stock MeshCore app or CLI; Swarm Hub shows
                your node’s live values on the Connect tab.
              </p>
            </div>
            <div className="card">
              <div className="kv">
                <span>Build guide</span>
                <a href={BUILD_GUIDE_URL} target="_blank" rel="noreferrer">
                  Swarm Hub on GitHub
                </a>
              </div>
              <p className="muted small">
                Full blueprints + how-to (hardware, flashing, repeater, room server) ship with this
                project as SWARM-HUB-BUILD.md in the repo.
              </p>
            </div>
            <div className="card">
              <p className="muted small">
                Privacy: chats and contacts are stored only on this phone. Swarm Hub has no
                account, no cloud and no telemetry. Hotspot Mode chats stay on your local
                network and are sent in plain text there — anyone else on the same WiFi could
                read them. The stock MeshCore app always works as a fallback.
              </p>
            </div>
          </section>
        )}
      </main>

      <nav className="tabbar">
        <button className={tab === 'connect' ? 'active' : ''} onClick={() => setTab('connect')}>
          📡 Connect
        </button>
        <button
          className={tab === 'hotspot' ? 'active' : ''}
          onClick={() => {
            setTab('hotspot');
            setOpenLanId(null);
          }}
        >
          🌐 Hotspot
        </button>
        <button
          className={tab === 'chats' ? 'active' : ''}
          onClick={() => {
            setTab('chats');
            setOpenKey(null);
          }}
        >
          💬 Chats
        </button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
          ⚙️ Settings
        </button>
      </nav>
    </div>
  );
}

// Re-exported for tests / future USB transport work.
export { bytesToHex };
