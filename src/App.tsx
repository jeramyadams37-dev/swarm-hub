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

type Tab = 'connect' | 'chats' | 'settings';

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
    saveSettings({ nodeName: name });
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
                account, no cloud and no telemetry. The stock MeshCore app always works as a
                fallback.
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
