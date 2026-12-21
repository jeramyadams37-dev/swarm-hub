/**
 * Bluetooth LE transport for a MeshCore companion node, built on
 * @capacitor-community/bluetooth-le (Capacitor 8 line).
 *
 * MeshCore companion radios expose the Nordic UART Service (NUS):
 *   service  6e400001-b5a3-f393-e0a9-e50e24dcca9e
 *   RX char  6e400002-...  (app writes payloads here)
 *   TX char  6e400003-...  (radio notifies payloads here)
 * Over BLE each write/notification is ONE complete protocol payload —
 * no serial framing header (see meshcore/protocol.ts).
 *
 * Pairing: the radio is a BLE peripheral that requires bonding. The PIN is
 * shown on the node's own screen (default 123456 on display-less boards).
 * Android shows the system pairing dialog when the plugin creates the bond —
 * that flow needs a physical node to verify (see BUILD-NOTES.md).
 */

import { BleClient, type ScanResult } from '@capacitor-community/bluetooth-le';
import { NUS_RX_CHARACTERISTIC, NUS_SERVICE, NUS_TX_CHARACTERISTIC } from '../meshcore/protocol';
import type { MeshTransport } from '../meshcore/client';

export interface BleDeviceOption {
  deviceId: string;
  name: string;
  rssi?: number;
}

let initialized = false;

export async function ensureBleInitialized(): Promise<void> {
  if (initialized) return;
  await BleClient.initialize({ androidNeverForLocation: true });
  // Android 12+ runtime permissions (BLUETOOTH_SCAN / BLUETOOTH_CONNECT) are
  // declared in the manifest by the CI workflow; requestPermissions exists on
  // newer plugin builds — call it when present, ignore its absence.
  const anyClient = BleClient as unknown as { requestPermissions?: () => Promise<unknown> };
  if (typeof anyClient.requestPermissions === 'function') {
    await anyClient.requestPermissions().catch(() => undefined);
  }
  initialized = true;
}

export async function isBluetoothEnabled(): Promise<boolean> {
  try {
    await ensureBleInitialized();
    return await BleClient.isEnabled();
  } catch {
    return false;
  }
}

/** Scan for MeshCore companion radios (NUS service) for `timeoutMs`. */
export async function scanForNodes(
  onFound: (d: BleDeviceOption) => void,
  timeoutMs = 12000,
): Promise<void> {
  await ensureBleInitialized();
  const seen = new Set<string>();
  await BleClient.requestLEScan({ services: [NUS_SERVICE] }, (result: ScanResult) => {
    const id = result.device.deviceId;
    if (seen.has(id)) return;
    seen.add(id);
    onFound({
      deviceId: id,
      name: result.device.name || result.localName || 'MeshCore node',
      rssi: result.rssi,
    });
  });
  await new Promise((r) => setTimeout(r, timeoutMs));
  await BleClient.stopLEScan().catch(() => undefined);
}

export async function stopScan(): Promise<void> {
  await BleClient.stopLEScan().catch(() => undefined);
}

export class BleMeshTransport implements MeshTransport {
  private payloadCbs = new Set<(payload: Uint8Array) => void>();
  private disconnectCbs = new Set<() => void>();

  constructor(readonly deviceId: string) {}

  async connect(): Promise<void> {
    await ensureBleInitialized();
    await BleClient.connect(this.deviceId, () => {
      for (const cb of this.disconnectCbs) cb();
    });
    // Bonding: if the radio asks for a PIN, Android raises the system pairing
    // dialog. createBond is a no-op when already bonded.
    const anyClient = BleClient as unknown as {
      createBond?: (deviceId: string) => Promise<void>;
    };
    if (typeof anyClient.createBond === 'function') {
      await anyClient.createBond(this.deviceId).catch(() => undefined);
    }
    await BleClient.startNotifications(
      this.deviceId,
      NUS_SERVICE,
      NUS_TX_CHARACTERISTIC,
      (value: DataView) => {
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        const copy = Uint8Array.from(bytes);
        for (const cb of this.payloadCbs) cb(copy);
      },
    );
  }

  async disconnect(): Promise<void> {
    await BleClient.stopNotifications(this.deviceId, NUS_SERVICE, NUS_TX_CHARACTERISTIC).catch(
      () => undefined,
    );
    await BleClient.disconnect(this.deviceId).catch(() => undefined);
  }

  async write(payload: Uint8Array): Promise<void> {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    await BleClient.write(this.deviceId, NUS_SERVICE, NUS_RX_CHARACTERISTIC, view);
  }

  onPayload(cb: (payload: Uint8Array) => void): () => void {
    this.payloadCbs.add(cb);
    return () => this.payloadCbs.delete(cb);
  }
  onDisconnect(cb: () => void): () => void {
    this.disconnectCbs.add(cb);
    return () => this.disconnectCbs.delete(cb);
  }
}
