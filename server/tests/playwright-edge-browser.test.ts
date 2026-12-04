import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import { PlaywrightEdgeBrowser } from '../src/core/playwright-edge-browser.js';

describe('PlaywrightEdgeBrowser', () => {
  it('starts a visible dedicated profile once and closes it on request', async () => {
    const profileDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'jj-pc-playwright-test-'));
    const context = {
      pages: () => [],
      on: vi.fn(),
      close: vi.fn(async () => undefined),
    } as unknown as BrowserContext;
    let launches = 0;
    let launchDirectory = '';
    let launchOptions: unknown;
    const browser = new PlaywrightEdgeBrowser({
      channel: 'msedge',
      profileDirectory,
      launchContext: async (directory, options) => {
        launches++;
        launchDirectory = directory;
        launchOptions = options;
        return context;
      },
    });

    try {
      await expect(browser.start()).resolves.toMatchObject({
        running: true,
        channel: 'msedge',
        pages: [],
      });
      await browser.start();

      expect(launches).toBe(1);
      expect(launchDirectory).toBe(profileDirectory);
      expect(launchOptions).toEqual({ channel: 'msedge', headless: false, viewport: null });

      await expect(browser.close()).resolves.toEqual({ running: false });
      expect(context.close).toHaveBeenCalledOnce();
    } finally {
      await fs.rm(profileDirectory, { recursive: true, force: true });
    }
  });

  it('requires an explicitly started session before listing tabs', async () => {
    const launchContext = vi.fn(async () => {
      throw new Error('should not be launched by tabs');
    });
    const browser = new PlaywrightEdgeBrowser({
      channel: 'msedge',
      profileDirectory: path.join(os.tmpdir(), 'unused-jj-pc-playwright-profile'),
      launchContext,
    });

    await expect(browser.tabs()).rejects.toThrow('The Playwright Edge session is not running.');
    expect(launchContext).not.toHaveBeenCalled();
  });
});
