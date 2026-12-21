import { registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export interface LanInterfaceAddress {
  /** This device's IPv4 address on one network interface. */
  address: string;
  /** That interface's broadcast address, when the OS reports one. */
  broadcast: string | null;
}

export interface SwarmLanStartResult {
  port: number;
  addresses: LanInterfaceAddress[];
}

export interface LanPacketEvent {
  /** Sender IPv4 address. */
  address: string;
  /** Sender UDP port. */
  port: number;
  /** Packet payload, decoded as UTF-8 text (the LAN protocol is JSON). */
  data: string;
}

export interface SwarmLanPlugin {
  /** Bind the UDP socket on `port`, start the receive loop, hold a WiFi multicast lock. */
  start(options: { port: number }): Promise<SwarmLanStartResult>;
  /** Close the socket and release the multicast lock. */
  stop(): Promise<void>;
  /** Send one UDP datagram (UTF-8 text payload) to address:port. */
  send(options: { address: string; port?: number; data: string }): Promise<void>;
  addListener(
    eventName: 'packet',
    listenerFunc: (event: LanPacketEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const SwarmLan = registerPlugin<SwarmLanPlugin>('SwarmLan', {
  web: () => import('./web').then((m) => new m.SwarmLanWeb()),
});

export default SwarmLan;
