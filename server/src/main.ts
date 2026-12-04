import 'dotenv/config';
import { getConfig } from './config/index.js';
import { createApp } from './server/app.js';
import { WindowsAdapter } from './core/windows-adapter.js';
import { EdgeBrowserBridge, EDGE_BROWSER_BRIDGE_PORT } from './core/edge-browser-bridge.js';
import { PlaywrightEdgeBrowser } from './core/playwright-edge-browser.js';
import { logger } from './util/logger.js';
import { version } from './server/version.js';

/**
 * Entry point: load config, build the app with the Windows adapter, listen.
 */
async function main(): Promise<void> {
  const cfg = getConfig();
  // Keep JJ PC's own settings out of the commands the agent runs: they can't read the API key,
  // and apps they start don't pick up JJ PC's ports.
  for (const key of ['API_KEY', 'API_KEY_HEADER', 'HOST', 'PORT']) delete process.env[key];
  const edgeBrowserBridge = new EdgeBrowserBridge(EDGE_BROWSER_BRIDGE_PORT);
  const playwrightEdgeBrowser = new PlaywrightEdgeBrowser({ channel: cfg.PLAYWRIGHT_EDGE_CHANNEL });
  await edgeBrowserBridge.start();
  const adapter = new WindowsAdapter();
  const app = createApp(adapter, edgeBrowserBridge, playwrightEdgeBrowser);

  if (!cfg.authEnabled) {
    logger.warn('API_KEY is not set — authentication is DISABLED. Do not expose this server publicly.');
  }

  const server = app.listen(cfg.PORT, cfg.HOST, () => {
    logger.info({ host: cfg.HOST, port: cfg.PORT, version }, 'JJ PC server listening');
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const forceExit = setTimeout(() => process.exit(1), 5000);
    forceExit.unref();
    void Promise.all([
      new Promise<void>((resolve) => server.close(() => resolve())),
      edgeBrowserBridge.close(),
      playwrightEdgeBrowser.close(),
    ]).then(
      () => {
        clearTimeout(forceExit);
        process.exit(0);
      },
      (err: unknown) => {
        logger.error({ err }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void main().catch((err: unknown) => {
  logger.error({ err }, 'JJ PC server failed to start');
  process.exit(1);
});
