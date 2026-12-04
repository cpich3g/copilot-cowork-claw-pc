import { createServer, type Server } from 'node:http';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { logger } from '../util/logger.js';

export const EDGE_EXTENSION_ID = 'cmcbbahmabokmjhhlndkallehfplcnfn';
export const EDGE_BROWSER_BRIDGE_PORT = 38789;
export const EXPECTED_EDGE_EXTENSION_VERSION = '1.5.0';

const EXTENSION_ORIGIN = `chrome-extension://${EDGE_EXTENSION_ID}`;
const BRIDGE_PATH = '/edge-bridge';
const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TIMEOUT_MS = 45_000;
const REQUEST_TIMEOUT_MS = 25_000;
const VISUAL_READ_TIMEOUT_MS = 12_000;
const MAX_MESSAGE_BYTES = 512 * 1024;

export type EdgeBrowserCommand =
  | { action: 'navigate'; url: string }
  | { action: 'read'; tabId?: number }
  | { action: 'visualRead'; tabId?: number }
  | { action: 'click'; tabId?: number; selector: string; frameId?: string }
  | { action: 'pressKey'; tabId?: number; selector: string; key: string; frameId?: string }
  | { action: 'clickAt'; tabId?: number; x: number; y: number }
  | { action: 'scroll'; tabId?: number; x: number; y: number; deltaX: number; deltaY: number }
  | { action: 'fill'; tabId?: number; selector: string; value: string; frameId?: string };

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

interface ExtensionMessage {
  type: 'hello' | 'pong' | 'response';
  version?: string;
  requestId?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

/**
 * Local-only bridge to the JJ PC Edge extension installed in the user's chosen profile.
 * The extension origin is pinned and the listener is bound to loopback on a separate port
 * that is not forwarded by the dev tunnel.
 */
export class EdgeBrowserBridge {
  private readonly port: number;
  private httpServer?: Server;
  private webSocketServer?: WebSocketServer;
  private socket?: WebSocket;
  private extensionVersion?: string;
  private lastHeartbeat = 0;
  private heartbeatTimer?: NodeJS.Timeout;
  private readonly pending = new Map<string, PendingRequest>();
  private boundPort?: number;

  constructor(port: number) {
    this.port = port;
  }

  get listenPort(): number {
    return this.boundPort ?? this.port;
  }

  async start(): Promise<void> {
    if (this.httpServer) return;

    const httpServer = createServer();
    const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
    this.httpServer = httpServer;
    this.webSocketServer = webSocketServer;

    httpServer.on('request', (_request, response) => {
      response.writeHead(404, { connection: 'close', 'content-length': '0' });
      response.end();
    });

    httpServer.on('upgrade', (request, socket, head) => {
      const expectedHost = `127.0.0.1:${this.listenPort}`;
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? expectedHost}`);
      if (
        request.headers.host !== expectedHost ||
        request.headers.origin !== EXTENSION_ORIGIN ||
        url.pathname !== BRIDGE_PATH
      ) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }

      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        webSocketServer.emit('connection', client, request);
      });
    });

    webSocketServer.on('connection', (socket) => this.acceptConnection(socket));

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          httpServer.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          httpServer.off('error', onError);
          const address = httpServer.address();
          if (address && typeof address !== 'string') this.boundPort = address.port;
          resolve();
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(this.port, '127.0.0.1');
      });
    } catch (error) {
      this.httpServer = undefined;
      this.webSocketServer = undefined;
      throw error;
    }

    logger.info({ host: '127.0.0.1', port: this.listenPort }, 'Edge browser bridge listening');
  }

  getStatus(): {
    connected: boolean;
    extensionVersion?: string;
    expectedExtensionVersion: string;
    extensionOutOfDate: boolean;
  } {
    const connected = this.socket?.readyState === WebSocket.OPEN && Boolean(this.extensionVersion);
    return {
      connected,
      expectedExtensionVersion: EXPECTED_EDGE_EXTENSION_VERSION,
      extensionOutOfDate: connected && this.extensionVersion !== EXPECTED_EDGE_EXTENSION_VERSION,
      ...(connected && this.extensionVersion ? { extensionVersion: this.extensionVersion } : {}),
    };
  }

  async request(command: EdgeBrowserCommand): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.extensionVersion) {
      throw new Error(
        'The JJ PC Edge extension is not connected. Load it into the intended Edge profile and keep Edge open.',
      );
    }

    const requestId = crypto.randomUUID();
    const timeoutMs = command.action === 'visualRead' ? VISUAL_READ_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('The Edge browser request timed out.'));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timeout });

      try {
        socket.send(JSON.stringify({ type: 'request', requestId, ...command }), (error) => {
          if (error) this.rejectPending(requestId, new Error('Could not send the request to the Edge extension.'));
        });
      } catch {
        this.rejectPending(requestId, new Error('Could not send the request to the Edge extension.'));
      }
    });
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;

    for (const [requestId] of this.pending) {
      this.rejectPending(requestId, new Error('The Edge browser bridge is shutting down.'));
    }

    const socket = this.socket;
    this.socket = undefined;
    this.extensionVersion = undefined;
    if (socket && socket.readyState === WebSocket.OPEN) socket.close(1001, 'JJ PC is stopping');

    const webSocketServer = this.webSocketServer;
    const httpServer = this.httpServer;
    this.webSocketServer = undefined;
    this.httpServer = undefined;
    this.boundPort = undefined;

    await Promise.all([
      webSocketServer ? new Promise<void>((resolve) => webSocketServer.close(() => resolve())) : Promise.resolve(),
      httpServer
        ? new Promise<void>((resolve, reject) => httpServer.close((error) => (error ? reject(error) : resolve())))
        : Promise.resolve(),
    ]);
  }

  private acceptConnection(socket: WebSocket): void {
    if (this.socket && this.socket.readyState !== WebSocket.CLOSED && this.socket.readyState !== WebSocket.CLOSING) {
      socket.close(1013, 'A JJ PC Edge profile is already connected.');
      return;
    }

    this.socket = socket;
    this.extensionVersion = undefined;
    this.lastHeartbeat = Date.now();
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref();

    socket.on('message', (data) => this.handleMessage(socket, data));
    socket.on('error', (error) => logger.warn({ err: error }, 'Edge extension connection error'));
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.extensionVersion = undefined;
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
      for (const [requestId] of this.pending) {
        this.rejectPending(requestId, new Error('The Edge extension disconnected.'));
      }
    });
  }

  private handleMessage(socket: WebSocket, data: RawData): void {
    let message: ExtensionMessage;
    try {
      const parsed: unknown = JSON.parse(rawDataToString(data));
      if (!isExtensionMessage(parsed)) throw new Error('Invalid Edge bridge message.');
      message = parsed;
    } catch {
      socket.close(1007, 'Invalid message.');
      return;
    }

    this.lastHeartbeat = Date.now();
    if (message.type === 'hello') {
      this.extensionVersion = message.version;
      return;
    }
    if (message.type === 'pong') return;
    if (!message.requestId || typeof message.ok !== 'boolean') return;

    if (message.ok) {
      this.resolvePending(message.requestId, message.result);
    } else {
      this.rejectPending(message.requestId, new Error(message.error || 'The Edge browser action failed.'));
    }
  }

  private sendHeartbeat(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.lastHeartbeat > HEARTBEAT_TIMEOUT_MS) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify({ type: 'ping' }));
  }

  private resolvePending(requestId: string, result: unknown): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(requestId);
    pending.resolve(result);
  }

  private rejectPending(requestId: string, error: Error): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(requestId);
    pending.reject(error);
  }
}

function rawDataToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  if (message.type === 'hello') return typeof message.version === 'string' && message.version.length <= 32;
  if (message.type === 'pong') return true;
  return (
    message.type === 'response' &&
    typeof message.requestId === 'string' &&
    message.requestId.length <= 64 &&
    typeof message.ok === 'boolean' &&
    (message.error === undefined || (typeof message.error === 'string' && message.error.length <= 1000))
  );
}
