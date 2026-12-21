/**
 * On-device-only storage. Messages, contacts and settings live in
 * localStorage on this phone and are NEVER sent anywhere — the only network
 * this app ever touches is the Bluetooth link to your own radio.
 */

export interface StoredContact {
  publicKeyHex: string;
  name: string;
  type: number;
  lastAdvert: number;
  lastMod: number;
}

export interface StoredMessage {
  id: string;
  contactKeyHex: string; // conversation key (contact pubkey hex; channel: `channel:<idx>`)
  outgoing: boolean;
  text: string;
  timestamp: number; // unix secs
  status: 'pending' | 'sent' | 'received' | 'failed';
}

export interface Settings {
  nodeName: string; // last known node name (display)
}

const K_CONTACTS = 'swarmhub.contacts.v1';
const K_MESSAGES = 'swarmhub.messages.v1';
const K_SETTINGS = 'swarmhub.settings.v1';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full/unavailable — app keeps running in-memory */
  }
}

export function loadContacts(): StoredContact[] {
  return read<StoredContact[]>(K_CONTACTS, []);
}
export function saveContacts(c: StoredContact[]): void {
  write(K_CONTACTS, c);
}
export function loadMessages(): StoredMessage[] {
  return read<StoredMessage[]>(K_MESSAGES, []);
}
export function saveMessages(m: StoredMessage[]): void {
  write(K_MESSAGES, m);
}
export function loadSettings(): Settings {
  return read<Settings>(K_SETTINGS, { nodeName: '' });
}
export function saveSettings(s: Settings): void {
  write(K_SETTINGS, s);
}

export function newMessageId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
