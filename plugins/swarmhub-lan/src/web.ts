import { WebPlugin } from '@capacitor/core';
import type { SwarmLanPlugin, SwarmLanStartResult } from './index';

/**
 * Web fallback: a browser/WebView has no raw UDP sockets, so Hotspot Mode
 * is unavailable outside the Android app. start/send fail loudly instead
 * of pretending — the UI shows the honest "needs the Android app" state.
 */
export class SwarmLanWeb extends WebPlugin implements SwarmLanPlugin {
  async start(): Promise<SwarmLanStartResult> {
    throw this.unavailable(
      'Hotspot Mode needs the Swarm Hub Android app — a browser cannot open LAN sockets.',
    );
  }

  async stop(): Promise<void> {
    /* nothing was started */
  }

  async send(): Promise<void> {
    throw this.unavailable('Hotspot Mode needs the Swarm Hub Android app.');
  }
}
