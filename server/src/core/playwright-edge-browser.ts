import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Frame, type Locator, type Page } from 'playwright-core';
import { parseHttpUrl, safeHttpUrl } from '../util/web-url.js';
import { logger } from '../util/logger.js';
import { readVisibleTextWithWindowsOcr } from './windows-ocr.js';

const MAX_PAGE_TEXT = 12_000;
const MAX_TOTAL_TEXT = 24_000;
const MAX_CONTROLS = 100;
const MAX_FRAMES = 12;
const SCREENSHOT_MAX_BYTES = 315 * 1024;
const SCREENSHOT_QUALITIES = [70, 55, 40];
const ACTION_TIMEOUT_MS = 10_000;

const ARIA_ROLES = [
  'alert',
  'alertdialog',
  'application',
  'article',
  'banner',
  'button',
  'cell',
  'checkbox',
  'columnheader',
  'combobox',
  'complementary',
  'contentinfo',
  'definition',
  'dialog',
  'directory',
  'document',
  'feed',
  'figure',
  'form',
  'generic',
  'grid',
  'gridcell',
  'group',
  'heading',
  'img',
  'link',
  'list',
  'listbox',
  'listitem',
  'log',
  'main',
  'marquee',
  'math',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'meter',
  'navigation',
  'none',
  'note',
  'option',
  'presentation',
  'progressbar',
  'radio',
  'radiogroup',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'scrollbar',
  'search',
  'searchbox',
  'separator',
  'slider',
  'spinbutton',
  'status',
  'switch',
  'tab',
  'table',
  'tablist',
  'tabpanel',
  'term',
  'textbox',
  'timer',
  'toolbar',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
] as const;

export type PlaywrightBrowserChannel = 'msedge' | 'msedge-beta' | 'msedge-dev' | 'msedge-canary';
export type PlaywrightLocatorBy = 'css' | 'text' | 'label' | 'placeholder' | 'role' | 'testId';

export interface PlaywrightLocatorInput {
  by: PlaywrightLocatorBy;
  selector: string;
  name?: string;
  exact?: boolean;
  pageId?: number;
  frameUrl?: string;
}

export interface PlaywrightTab {
  pageId: number;
  title: string;
  url: string;
}

export interface PlaywrightEdgeBrowserOptions {
  channel: PlaywrightBrowserChannel;
  profileDirectory?: string;
  launchContext?: (
    profileDirectory: string,
    options: NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>,
  ) => Promise<BrowserContext>;
}

type PageLike = Page | Frame;

interface PageControl {
  tag: string;
  role: string;
  type: string;
  label: string;
  href: string;
  frameUrl?: string;
}

interface BrowserDomElement {
  tagName: string;
  id: string;
  textContent: string | null;
  innerText?: string;
  labels?: ArrayLike<{ innerText: string }>;
  getAttribute(name: string): string | null;
  getClientRects(): { length: number };
}

interface ReadFrame {
  url: string;
  title: string;
  readable: boolean;
  textLength: number;
  error?: string;
}

export class PlaywrightEdgeBrowser {
  private readonly channel: PlaywrightBrowserChannel;
  private readonly profileDirectory: string;
  private readonly launchContext: NonNullable<PlaywrightEdgeBrowserOptions['launchContext']>;
  private context?: BrowserContext;
  private launching?: Promise<BrowserContext>;
  private nextPageId = 1;
  private readonly pageIds = new WeakMap<Page, number>();
  private readonly pagesById = new Map<number, Page>();

  constructor(options: PlaywrightEdgeBrowserOptions) {
    this.channel = options.channel;
    this.profileDirectory = options.profileDirectory ?? defaultProfileDirectory();
    this.launchContext =
      options.launchContext ??
      ((profileDirectory, launchOptions) => chromium.launchPersistentContext(profileDirectory, launchOptions));
  }

  async start(): Promise<{ running: true; channel: PlaywrightBrowserChannel; pages: PlaywrightTab[] }> {
    if (this.context) return this.describeContext(this.context);
    if (this.launching) {
      const context = await this.launching;
      return this.describeContext(context);
    }

    const launch = this.launch();
    this.launching = launch;
    try {
      const context = await launch;
      this.context = context;
      context.on('page', (page) => this.registerPage(page));
      context.on('close', () => {
        if (this.context !== context) return;
        this.context = undefined;
        this.pagesById.clear();
      });
      return this.describeContext(context);
    } finally {
      if (this.launching === launch) this.launching = undefined;
    }
  }

  async tabs(): Promise<{ running: true; pages: PlaywrightTab[] }> {
    const context = this.requireContext();
    return { running: true, pages: await this.describePages(context) };
  }

  async navigate(urlValue: string, pageId?: number): Promise<PlaywrightTab> {
    const context = this.requireContext();
    const url = parseHttpUrl(urlValue);
    const page = pageId === undefined ? await context.newPage() : this.requirePage(pageId);
    const id = this.registerPage(page);
    try {
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: ACTION_TIMEOUT_MS * 2 });
    } catch (error) {
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      throw new Error(`Playwright navigation failed for ${url.origin} (${errorName}).`);
    }
    return this.describePage(id, page);
  }

  async snapshot(pageId?: number): Promise<{
    pageId: number;
    title: string;
    url: string;
    text: string;
    truncated: boolean;
    controls: PageControl[];
    frames: ReadFrame[];
    framesTruncated: boolean;
  }> {
    const page = await this.resolvePage(pageId);
    const id = this.registerPage(page);
    const title = await page.title();
    const mainUrl = safeHttpUrl(page.url());
    const mainText = await page.locator('body').innerText({ timeout: ACTION_TIMEOUT_MS });
    let text = mainText.slice(0, MAX_PAGE_TEXT);
    let truncated = mainText.length > MAX_PAGE_TEXT;
    const controls = await readControls(page, MAX_CONTROLS);
    const frames: ReadFrame[] = [];

    const childFrames = page.frames().filter((frame) => frame !== page.mainFrame());
    const framesTruncated = childFrames.length > MAX_FRAMES;
    for (const frame of childFrames.slice(0, MAX_FRAMES)) {
      const frameUrl = safeHttpUrl(frame.url());
      if (!frameUrl) continue;
      try {
        const frameElement = await frame.frameElement();
        if (!(await frameElement.isVisible())) continue;
        const frameTitle = await frame.title();
        const frameText = await frame.locator('body').innerText({ timeout: ACTION_TIMEOUT_MS });
        const appended = appendTextSection(text, `Embedded frame: ${frameTitle || frameUrl}`, frameText);
        text = appended.text;
        truncated ||= appended.truncated;
        const remainingControls = Math.max(0, MAX_CONTROLS - controls.length);
        if (remainingControls > 0) {
          controls.push(...(await readControls(frame, remainingControls)).map((control) => ({ ...control, frameUrl })));
        }
        frames.push({
          url: frameUrl,
          title: frameTitle.slice(0, 300),
          readable: true,
          textLength: frameText.length,
        });
      } catch (error) {
        const errorName = error instanceof Error ? error.name : 'UnknownError';
        frames.push({
          url: frameUrl,
          title: '',
          readable: false,
          textLength: 0,
          error: `Frame inspection failed (${errorName}).`,
        });
      }
    }

    return {
      pageId: id,
      title: title.slice(0, 300),
      url: mainUrl,
      text,
      truncated,
      controls,
      frames,
      framesTruncated,
    };
  }

  async click(input: PlaywrightLocatorInput): Promise<{ pageId: number; clicked: string; url: string }> {
    const page = await this.resolvePage(input.pageId);
    const id = this.registerPage(page);
    const target = this.resolveTarget(page, input.frameUrl);
    const locator = makeLocator(target, input);
    await requireUniqueVisibleEnabled(locator, 'click');
    const clicked = await locator.evaluate((element) => {
      const node = element as unknown as {
        getAttribute(name: string): string | null;
        innerText?: string;
        textContent: string | null;
      };
      return (node.getAttribute('aria-label') || node.innerText || node.textContent || '').trim().slice(0, 240);
    });
    await locator.click({ timeout: ACTION_TIMEOUT_MS });
    return { pageId: id, clicked, url: safeHttpUrl(page.url()) };
  }

  async fill(
    input: PlaywrightLocatorInput & { value: string },
  ): Promise<{ pageId: number; filled: true; url: string }> {
    const page = await this.resolvePage(input.pageId);
    const id = this.registerPage(page);
    const target = this.resolveTarget(page, input.frameUrl);
    const locator = makeLocator(target, input);
    await requireUniqueVisibleEnabled(locator, 'fill');
    const safety = await locator.evaluate((element) => {
      const node = element as unknown as {
        getAttribute(name: string): string | null;
        hasAttribute(name: string): boolean;
        id: string;
        innerText?: string;
        tagName: string;
      };
      const type = (node.getAttribute('type') || (node.tagName === 'INPUT' ? 'text' : '')).toLowerCase();
      const autocomplete = (node.getAttribute('autocomplete') || '').toLowerCase();
      const identity = [
        node.id,
        node.getAttribute('name'),
        node.getAttribute('placeholder'),
        node.getAttribute('aria-label'),
        node.innerText,
      ]
        .join(' ')
        .toLowerCase();
      const isTextField =
        node.tagName === 'TEXTAREA' ||
        (node.tagName === 'INPUT' && ['text', 'search', 'email', 'url', 'tel'].includes(type));
      const sensitive =
        ['password', 'hidden', 'file', 'button', 'submit', 'reset', 'checkbox', 'radio'].includes(type) ||
        /(password|one-time-code|cc-number|cc-csc|cc-exp)/.test(autocomplete) ||
        /(password|passcode|one-time|verification code|security code|credit.?card|card.?number|cvv|cvc|token)/.test(
          identity,
        );
      if (!isTextField) return { ok: false, error: 'Only visible text fields can be filled.' };
      if (sensitive) return { ok: false, error: 'Sensitive or non-text fields cannot be filled by JJ PC.' };
      if (node.hasAttribute('readonly')) {
        return { ok: false, error: 'The selected field is not an editable text field.' };
      }
      return { ok: true };
    });
    if (!safety.ok) throw new Error(safety.error);

    await locator.fill(input.value, { timeout: ACTION_TIMEOUT_MS });
    return { pageId: id, filled: true, url: safeHttpUrl(page.url()) };
  }

  async visualRead(pageId?: number): Promise<{
    title: string;
    url: string;
    extraction: 'local Windows OCR';
    text: string;
    truncated: boolean;
  }> {
    const page = await this.resolvePage(pageId);
    let screenshot: Buffer | undefined;
    for (const quality of SCREENSHOT_QUALITIES) {
      screenshot = await page.screenshot({ type: 'jpeg', quality, fullPage: false });
      if (screenshot.length <= SCREENSHOT_MAX_BYTES) break;
    }
    if (!screenshot || screenshot.length > SCREENSHOT_MAX_BYTES) {
      throw new Error('The visible Playwright Edge screenshot is too large to process safely.');
    }

    const recognized = await readVisibleTextWithWindowsOcr(screenshot.toString('base64'));
    return {
      title: (await page.title()).slice(0, 300),
      url: safeHttpUrl(page.url()),
      extraction: 'local Windows OCR',
      text: recognized.text,
      truncated: recognized.truncated,
    };
  }

  async close(): Promise<{ running: false }> {
    const context = this.context;
    this.context = undefined;
    this.pagesById.clear();
    if (context) await context.close();
    return { running: false };
  }

  private async launch(): Promise<BrowserContext> {
    await fs.mkdir(this.profileDirectory, { recursive: true });
    try {
      return await this.launchContext(this.profileDirectory, {
        channel: this.channel,
        headless: false,
        viewport: null,
      });
    } catch (error) {
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      logger.error({ channel: this.channel, errorName }, 'Playwright Edge launch failed');
      throw new Error(
        `Playwright could not launch ${this.channel} using its dedicated profile (${errorName}). Verify Microsoft Edge is installed and that no other JJ PC Playwright session is using the profile.`,
      );
    }
  }

  private async describeContext(
    context: BrowserContext,
  ): Promise<{ running: true; channel: PlaywrightBrowserChannel; pages: PlaywrightTab[] }> {
    const pages = await this.describePages(context);
    return { running: true, channel: this.channel, pages };
  }

  private async describePages(context: BrowserContext): Promise<PlaywrightTab[]> {
    return Promise.all(
      context.pages().map(async (page) => {
        const id = this.registerPage(page);
        return this.describePage(id, page);
      }),
    );
  }

  private async describePage(pageId: number, page: Page): Promise<PlaywrightTab> {
    return {
      pageId,
      title: (await page.title()).slice(0, 300),
      url: safeHttpUrl(page.url()),
    };
  }

  private async resolvePage(pageId?: number): Promise<Page> {
    const context = this.requireContext();
    if (pageId !== undefined) return this.requirePage(pageId);

    const existing = context.pages().at(-1);
    if (existing) return existing;
    return context.newPage();
  }

  private requireContext(): BrowserContext {
    if (!this.context) {
      throw new Error('The Playwright Edge session is not running. Call playwright_start first.');
    }
    return this.context;
  }

  private requirePage(pageId: number): Page {
    const page = this.pagesById.get(pageId);
    if (!page || page.isClosed()) throw new Error('The requested Playwright page is no longer available.');
    return page;
  }

  private registerPage(page: Page): number {
    const existing = this.pageIds.get(page);
    if (existing !== undefined) return existing;

    const id = this.nextPageId++;
    this.pageIds.set(page, id);
    this.pagesById.set(id, page);
    page.on('close', () => this.pagesById.delete(id));
    return id;
  }

  private resolveTarget(page: Page, frameUrl?: string): PageLike {
    if (!frameUrl) return page;
    const expected = safeHttpUrl(frameUrl);
    const matches = page
      .frames()
      .filter((frame) => frame !== page.mainFrame() && safeHttpUrl(frame.url()) === expected);
    if (matches.length === 0) throw new Error('No embedded frame matches the supplied frame URL.');
    if (matches.length > 1) throw new Error('More than one embedded frame matches; use a more specific frame URL.');
    const match = matches[0];
    if (!match) throw new Error('No embedded frame matches the supplied frame URL.');
    return match;
  }
}

async function readControls(target: PageLike, limit: number): Promise<PageControl[]> {
  if (limit <= 0) return [];
  return target
    .locator('a[href],button,input,textarea,select,[role="button"]')
    .evaluateAll<PageControl[], number>((elements, maximum) => {
      const browser = globalThis as unknown as {
        getComputedStyle(element: unknown): { display: string; visibility: string; opacity: string };
        location: { href: string };
      };
      const visible = elements.filter((candidate) => {
        const element = candidate as unknown as BrowserDomElement;
        const style = browser.getComputedStyle(element);
        return (
          element.getClientRects().length > 0 &&
          style.display !== 'none' &&
          !['hidden', 'collapse'].includes(style.visibility) &&
          Number(style.opacity) > 0
        );
      });

      return visible
        .filter((candidate) => {
          const element = candidate as unknown as BrowserDomElement;
          const type = (element.getAttribute('type') || '').toLowerCase();
          const autocomplete = (element.getAttribute('autocomplete') || '').toLowerCase();
          return (
            !['password', 'hidden', 'file'].includes(type) &&
            !/(password|one-time-code|cc-number|cc-csc|cc-exp)/.test(autocomplete)
          );
        })
        .slice(0, maximum)
        .map((candidate) => {
          const element = candidate as unknown as BrowserDomElement;
          const tag = element.tagName.toUpperCase();
          const type = (element.getAttribute('type') || '').slice(0, 40);
          const ariaLabel = element.getAttribute('aria-label') || '';
          const placeholder = element.getAttribute('placeholder') || '';
          const labels = Array.from(element.labels ?? [])
            .map((label) => label.innerText)
            .join(' ');
          const isField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
          const contentLabel = isField ? '' : element.innerText || element.textContent || '';
          const role =
            element.getAttribute('role') ||
            (tag === 'A'
              ? 'link'
              : tag === 'BUTTON' || (tag === 'INPUT' && ['submit', 'button', 'reset'].includes(type))
                ? 'button'
                : tag === 'SELECT'
                  ? 'combobox'
                  : tag === 'INPUT' && ['checkbox', 'radio'].includes(type)
                    ? type
                    : isField
                      ? 'textbox'
                      : '');
          let href = '';
          if (tag === 'A') {
            try {
              const rawHref = element.getAttribute('href');
              if (!rawHref) throw new Error('Missing link URL.');
              const url = new URL(rawHref, browser.location.href);
              if (['http:', 'https:'].includes(url.protocol)) href = url.origin + url.pathname;
            } catch {
              href = '';
            }
          }
          return {
            tag: element.tagName.toLowerCase(),
            role,
            type,
            label: (ariaLabel || placeholder || labels || element.getAttribute('title') || contentLabel)
              .trim()
              .slice(0, 240),
            href,
          };
        });
    }, limit);
}

async function requireUniqueVisibleEnabled(locator: Locator, action: 'click' | 'fill'): Promise<void> {
  const count = await locator.count();
  if (count !== 1) {
    throw new Error(
      count === 0
        ? 'The Playwright locator did not match an element.'
        : 'The Playwright locator matched multiple elements.',
    );
  }
  if (!(await locator.isVisible())) throw new Error('The selected Playwright element is not visible.');
  if (!(await locator.isEnabled()))
    throw new Error(`The selected Playwright element is disabled and cannot be used to ${action}.`);
}

function makeLocator(target: PageLike, input: PlaywrightLocatorInput): Locator {
  const options = { exact: input.exact };
  switch (input.by) {
    case 'css':
      return target.locator(input.selector);
    case 'text':
      return target.getByText(input.selector, options);
    case 'label':
      return target.getByLabel(input.selector, options);
    case 'placeholder':
      return target.getByPlaceholder(input.selector, options);
    case 'testId':
      return target.getByTestId(input.selector);
    case 'role': {
      if (!ARIA_ROLES.includes(input.selector as (typeof ARIA_ROLES)[number])) {
        throw new Error('The role locator must use a valid ARIA role.');
      }
      return target.getByRole(input.selector as (typeof ARIA_ROLES)[number], {
        name: input.name,
        exact: input.exact,
      });
    }
  }
}

function appendTextSection(current: string, heading: string, content: string): { text: string; truncated: boolean } {
  if (!content) return { text: current, truncated: false };
  const section = `\n\n[${heading}]\n${content}`;
  const available = Math.max(0, MAX_TOTAL_TEXT - current.length);
  return {
    text: current + section.slice(0, available),
    truncated: section.length > available,
  };
}

function defaultProfileDirectory(): string {
  const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'claw-pc-playwright-profile');
}
