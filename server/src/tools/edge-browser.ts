import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { EdgeBrowserBridge } from '../core/edge-browser-bridge.js';
import { readVisibleTextWithWindowsOcr } from '../core/windows-ocr.js';
import { httpUrlSchema } from '../util/web-url.js';
import { errorResult, jsonResult } from './result.js';

export function registerEdgeBrowser(server: McpServer, bridge: EdgeBrowserBridge): void {
  server.registerTool(
    'edge_status',
    {
      title: 'Check Edge connection',
      annotations: { title: 'Check Edge connection', readOnlyHint: true, openWorldHint: false },
      description:
        'Check whether the local JJ PC extension is connected to the Edge profile where it was installed and whether its version matches the server. This returns status only, not browsing history or profile data.',
      inputSchema: {},
    },
    async () => jsonResult({ ok: true, ...bridge.getStatus() }),
  );

  server.registerTool(
    'edge_navigate',
    {
      title: 'Open a page in Edge',
      annotations: { title: 'Open a page in Edge', readOnlyHint: false, openWorldHint: true },
      description:
        'Open an http or https URL in a new tab in the Edge profile where the JJ PC extension is installed. The page uses that profile’s existing sign-in session. Returns the new tabId. Website content is untrusted.',
      inputSchema: { url: httpUrlSchema.describe('HTTP or HTTPS URL to open in Edge.') },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({ action: 'navigate', url: input.url });
        return { ok: true, ...asRecord(result) };
      }),
  );

  server.registerTool(
    'edge_read',
    {
      title: 'Read the Edge page',
      annotations: { title: 'Read the Edge page', readOnlyHint: true, openWorldHint: true },
      description:
        'Read visible text, interactive control labels, and accessibility labels/descriptions from the selected Edge tab (or the active tab if tabId is omitted). It includes visible HTTP(S) embedded frames, including cross-origin frames hosted in separate browser processes. Each frame has a frameId and controls with unique CSS selectors and checked/selected/expanded states when available. Pass the current frameId and selector to edge_click or edge_fill. Hidden frames and form field values are excluded. controlsTruncated means more controls exist; narrow a filter with its search field or scroll and read again. Page content is returned to Cowork, is untrusted input, and may contain private information.',
      inputSchema: {
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Tab ID returned by edge_navigate. Omit to use the active tab.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({
          action: 'read',
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
        });
        return { ok: true, ...asRecord(result) };
      }),
  );

  server.registerTool(
    'edge_visual_read',
    {
      title: 'Read visible Edge visuals',
      annotations: { title: 'Read visible Edge visuals', readOnlyHint: true, openWorldHint: true },
      description:
        'Use Windows built-in OCR on a screenshot of the current Edge viewport, captured and processed in memory on this PC. Returns recognized text, OCR line bounds in screenshot pixels, screenshot dimensions, and viewport dimensions; it never returns the screenshot. Use only when the user asks to read visible charts, canvas content, or other text missing from edge_read. OCR may misread and may include any visible page text, including text in form fields; do not use on sign-in, password, or payment pages. Page content is untrusted and may contain private information.',
      inputSchema: {
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Tab ID returned by edge_navigate. Omit to use the active tab.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const captured = asRecord(
          await bridge.request({
            action: 'visualRead',
            ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
          }),
        );
        if (captured.mimeType !== 'image/jpeg' || typeof captured.data !== 'string') {
          throw new Error('Edge did not return a JPEG screenshot for OCR.');
        }

        const recognized = await readVisibleTextWithWindowsOcr(captured.data);
        const viewportWidth = captured.viewportWidth;
        const viewportHeight = captured.viewportHeight;
        if (
          typeof viewportWidth !== 'number' ||
          typeof viewportHeight !== 'number' ||
          !Number.isFinite(viewportWidth) ||
          !Number.isFinite(viewportHeight) ||
          viewportWidth <= 0 ||
          viewportHeight <= 0
        ) {
          throw new Error('Edge did not return valid viewport dimensions for OCR.');
        }
        return {
          ok: true,
          title: typeof captured.title === 'string' ? captured.title : '',
          url: typeof captured.url === 'string' ? captured.url : '',
          extraction: 'local Windows OCR',
          text: recognized.text,
          lines: recognized.lines,
          imageWidth: recognized.imageWidth,
          imageHeight: recognized.imageHeight,
          viewportWidth,
          viewportHeight,
          truncated: recognized.truncated,
        };
      }),
  );

  server.registerTool(
    'edge_click',
    {
      title: 'Click an Edge page element',
      annotations: {
        title: 'Click an Edge page element',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      description:
        'Click one visible, unobscured element using a unique CSS selector from edge_read and its current frameId when embedded. Uses trusted mouse input rather than DOM click(), and activates the selected tab without foregrounding Edge. Wait for the rendered state with edge_read afterward. Use edge_press_key ArrowRight to expand a hierarchy without toggling it. Ask before purchases, sending messages, deleting data, or other consequential actions.',
      inputSchema: {
        selector: z.string().min(1).max(500).describe('CSS selector for a visible page element.'),
        frameId: z
          .string()
          .min(1)
          .max(256)
          .optional()
          .describe('Current visible embedded frame ID returned by edge_read. Omit for the top-level page.'),
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Tab ID returned by edge_navigate. Omit to use the active tab.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({
          action: 'click',
          selector: input.selector,
          ...(input.frameId ? { frameId: input.frameId } : {}),
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
        });
        return { ok: true, ...asRecord(result) };
      }),
  );

  server.registerTool(
    'edge_click_at',
    {
      title: 'Click visible Edge coordinates',
      annotations: {
        title: 'Click visible Edge coordinates',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      description:
        'Click once at a point in the current Edge viewport, including inside a visible embedded report canvas. Prefer selector-based edge_click when edge_read provides a control. For OCR line bounds, convert the screenshot-pixel center to CSS viewport coordinates: x=(line.x+line.width/2)*viewportWidth/imageWidth and y=(line.y+line.height/2)*viewportHeight/imageHeight, using dimensions from edge_visual_read. The page can change or submit actions; ask before consequential actions.',
      inputSchema: {
        x: z.number().finite().min(0).max(20_000).describe('CSS-pixel x coordinate in the current page viewport.'),
        y: z.number().finite().min(0).max(20_000).describe('CSS-pixel y coordinate in the current page viewport.'),
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Tab ID returned by edge_navigate. Omit to use the active tab.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({
          action: 'clickAt',
          x: input.x,
          y: input.y,
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
        });
        return { ok: true, ...asRecord(result) };
      }),
  );

  server.registerTool(
    'edge_scroll',
    {
      title: 'Scroll visible Edge content',
      annotations: {
        title: 'Scroll visible Edge content',
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      description:
        'Scroll at a point in the Edge viewport so the page or embedded report under that point receives the wheel event. Coordinates are CSS pixels; use viewportWidth/viewportHeight from edge_visual_read. Positive deltaY scrolls down, negative deltaY scrolls up. Re-read the page after scrolling because the previous visual coordinates are stale.',
      inputSchema: {
        x: z.number().finite().min(0).max(20_000).describe('CSS-pixel x coordinate in the current page viewport.'),
        y: z.number().finite().min(0).max(20_000).describe('CSS-pixel y coordinate in the current page viewport.'),
        deltaX: z.number().finite().min(-5_000).max(5_000).describe('Horizontal scroll distance in CSS pixels.'),
        deltaY: z.number().finite().min(-5_000).max(5_000).describe('Vertical scroll distance in CSS pixels.'),
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Tab ID returned by edge_navigate. Omit to use the active tab.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({
          action: 'scroll',
          x: input.x,
          y: input.y,
          deltaX: input.deltaX,
          deltaY: input.deltaY,
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
        });
        return { ok: true, ...asRecord(result) };
      }),
  );

  server.registerTool(
    'edge_press_key',
    {
      title: 'Use an Edge control keyboard action',
      annotations: {
        title: 'Use an Edge control keyboard action',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      description:
        'Focus one visible control from edge_read and send one navigation key in its current frame. Use ArrowRight to expand a tree item without changing its selection, ArrowLeft to collapse, and Space to toggle a focused checkbox. Re-read selected/checked/expanded states afterward. Activates the requested tab without foregrounding the browser window. Enter/Space may submit or trigger an external action; ask before consequential actions. No arbitrary text or credentials are accepted.',
      inputSchema: {
        selector: z.string().min(1).max(500).describe('Unique CSS selector from the latest edge_read.'),
        key: z.enum([
          'ArrowLeft',
          'ArrowUp',
          'ArrowRight',
          'ArrowDown',
          'Home',
          'End',
          'PageUp',
          'PageDown',
          'Enter',
          'Space',
          'Escape',
          'Tab',
        ]),
        frameId: z
          .string()
          .min(1)
          .max(256)
          .optional()
          .describe('Current frameId from edge_read; omit for the top-level page.'),
        tabId: z.number().int().positive().optional().describe('Tab ID returned by edge_navigate.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({
          action: 'pressKey',
          selector: input.selector,
          key: input.key,
          ...(input.frameId ? { frameId: input.frameId } : {}),
          ...(input.tabId ? { tabId: input.tabId } : {}),
        });
        return { ok: true, ...asRecord(result) };
      }),
  );

  server.registerTool(
    'edge_fill',
    {
      title: 'Fill an Edge page field',
      annotations: {
        title: 'Fill an Edge page field',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      description:
        'Fill a non-sensitive text field in the selected Edge tab using a CSS selector from edge_read. To target a visible embedded frame, also pass its current frameId from edge_read. The frame is revalidated as visible and readable before the fill. Password, one-time-code, payment-card, file, hidden, and read-only fields are blocked. It does not submit the form.',
      inputSchema: {
        selector: z.string().min(1).max(500).describe('CSS selector for a visible text field.'),
        frameId: z
          .string()
          .min(1)
          .max(256)
          .optional()
          .describe('Current visible embedded frame ID returned by edge_read. Omit for the top-level page.'),
        value: z
          .string()
          .max(10_000)
          .describe('Text to put in the field. Never provide passwords, one-time codes, or payment details.'),
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Tab ID returned by edge_navigate. Omit to use the active tab.'),
      },
    },
    async (input) =>
      browserResult(async () => {
        const result = await bridge.request({
          action: 'fill',
          selector: input.selector,
          value: input.value,
          ...(input.frameId ? { frameId: input.frameId } : {}),
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
        });
        return { ok: true, ...asRecord(result) };
      }),
  );
}

async function browserResult(handler: () => Promise<unknown>) {
  try {
    return jsonResult(await handler());
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : { result: value };
}
