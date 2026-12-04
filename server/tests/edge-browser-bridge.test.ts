import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EDGE_EXTENSION_ID,
  EXPECTED_EDGE_EXTENSION_VERSION,
  EdgeBrowserBridge,
  type EdgeBrowserCommand,
} from '../src/core/edge-browser-bridge.js';

describe('EdgeBrowserBridge', () => {
  let bridge: EdgeBrowserBridge;
  const clients: WebSocket[] = [];

  beforeEach(async () => {
    bridge = new EdgeBrowserBridge(0);
    await bridge.start();
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.terminate();
    }
    await bridge.close();
  });

  it('rejects non-extension origins and reports a disconnected profile', async () => {
    const client = connect('https://example.com');
    const code = await new Promise<number>((resolve) => {
      client.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
      client.on('error', () => undefined);
    });

    expect(code).toBe(403);
    expect(bridge.getStatus()).toEqual({
      connected: false,
      expectedExtensionVersion: EXPECTED_EDGE_EXTENSION_VERSION,
      extensionOutOfDate: false,
    });
    await expect(bridge.request({ action: 'navigate', url: 'https://example.com' })).rejects.toThrow(/not connected/);
  });

  it('correlates an extension response with its browser request', async () => {
    const client = connect(`chrome-extension://${EDGE_EXTENSION_ID}`);
    await once(client, 'open');
    client.send(JSON.stringify({ type: 'hello', version: EXPECTED_EDGE_EXTENSION_VERSION }));
    await waitForConnection();

    expect(bridge.getStatus()).toEqual({
      connected: true,
      extensionVersion: EXPECTED_EDGE_EXTENSION_VERSION,
      expectedExtensionVersion: EXPECTED_EDGE_EXTENSION_VERSION,
      extensionOutOfDate: false,
    });

    const result = bridge.request({ action: 'navigate', url: 'https://example.com' });
    const [data] = await once(client, 'message');
    const request = JSON.parse(String(data)) as { requestId: string; action: string; url: string };
    expect(request).toMatchObject({ action: 'navigate', url: 'https://example.com' });

    client.send(JSON.stringify({ type: 'response', requestId: request.requestId, ok: true, result: { tabId: 7 } }));
    await expect(result).resolves.toEqual({ tabId: 7 });
  });

  it('reports when the connected Edge extension is out of date', async () => {
    const client = connect(`chrome-extension://${EDGE_EXTENSION_ID}`);
    await once(client, 'open');
    client.send(JSON.stringify({ type: 'hello', version: '1.3.0' }));
    await waitForConnection();

    expect(bridge.getStatus()).toEqual({
      connected: true,
      extensionVersion: '1.3.0',
      expectedExtensionVersion: EXPECTED_EDGE_EXTENSION_VERSION,
      extensionOutOfDate: true,
    });
  });

  it('forwards Edge click, fill, and visual interaction commands to the extension', async () => {
    const client = connect(`chrome-extension://${EDGE_EXTENSION_ID}`);
    await once(client, 'open');
    client.send(JSON.stringify({ type: 'hello', version: EXPECTED_EDGE_EXTENSION_VERSION }));
    await waitForConnection();

    const actions: EdgeBrowserCommand[] = [
      { action: 'click', tabId: 7, selector: '#apply', frameId: 'report-frame' },
      { action: 'clickAt', tabId: 7, x: 120, y: 240 },
      { action: 'pressKey', tabId: 7, selector: '#ai', frameId: 'report-frame', key: 'ArrowRight' },
      { action: 'scroll', tabId: 7, x: 120, y: 240, deltaX: 0, deltaY: 640 },
      {
        action: 'fill',
        tabId: 7,
        selector: 'input[name=search]',
        value: 'Azure',
        frameId: 'report-frame',
      },
    ];

    for (const action of actions) {
      const result = bridge.request(action);
      const [data] = await once(client, 'message');
      const request = JSON.parse(String(data)) as Record<string, unknown>;
      expect(request).toMatchObject(action);
      client.send(
        JSON.stringify({
          type: 'response',
          requestId: request.requestId,
          ok: true,
          result: { ok: true },
        }),
      );
      await expect(result).resolves.toEqual({ ok: true });
    }
  });

  it('pins the allowed extension origin to the checked-in manifest key', async () => {
    const manifestUrl = new URL('../../edge-extension/manifest.json', import.meta.url);
    const manifest = JSON.parse(await readFile(manifestUrl, 'utf8')) as { key: string; version: string };
    const keyDer = Buffer.from(manifest.key, 'base64');
    const idHex = createHash('sha256').update(keyDer).digest('hex').slice(0, 32);
    const id = Array.from(idHex, (nibble) => String.fromCharCode(97 + Number.parseInt(nibble, 16))).join('');

    expect(id).toBe(EDGE_EXTENSION_ID);
    expect(manifest.version).toBe(EXPECTED_EDGE_EXTENSION_VERSION);
  });

  function connect(origin: string): WebSocket {
    const client = new WebSocket(`ws://127.0.0.1:${bridge.listenPort}/edge-bridge`, {
      headers: { origin },
    });
    clients.push(client);
    return client;
  }

  async function waitForConnection(): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (bridge.getStatus().connected) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('Edge extension did not connect in time.');
  }
});
