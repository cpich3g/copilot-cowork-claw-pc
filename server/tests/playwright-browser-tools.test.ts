import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { PlaywrightEdgeBrowser } from '../src/core/playwright-edge-browser.js';
import { registerPlaywrightBrowser } from '../src/tools/playwright-browser.js';

describe('Playwright browser tools', () => {
  it('registers browser operations with read-only and interaction annotations', () => {
    const registrations: Array<{ name: string; readOnlyHint?: boolean }> = [];
    const server = {
      registerTool: (name: string, config: { annotations?: { readOnlyHint?: boolean } }) => {
        registrations.push({ name, readOnlyHint: config.annotations?.readOnlyHint });
      },
    } as unknown as McpServer;
    const browser = new PlaywrightEdgeBrowser({ channel: 'msedge' });

    registerPlaywrightBrowser(server, browser);

    expect(registrations.map(({ name }) => name)).toEqual([
      'playwright_start',
      'playwright_tabs',
      'playwright_navigate',
      'playwright_snapshot',
      'playwright_visual_read',
      'playwright_click',
      'playwright_fill',
      'playwright_close',
    ]);
    expect(registrations.filter(({ readOnlyHint }) => readOnlyHint).map(({ name }) => name)).toEqual([
      'playwright_tabs',
      'playwright_snapshot',
      'playwright_visual_read',
    ]);
  });
});
