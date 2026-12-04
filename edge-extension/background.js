import {
  captureVisibleScreenshot,
  evaluateFrameAction,
  readAccessibilitySnapshot,
  readFrameSnapshots,
} from "./page-reader.mjs";
import { DebuggerSessionManager } from "./debugger-session-manager.mjs";
import { isVisibleElement, pageSnapshotExpression } from "./page-snapshot.mjs";
import {
  clickAtFramePoint,
  clickAtViewportPoint,
  pressNavigationKey,
  scrollAtViewportPoint,
} from "./visual-actions.mjs";

const BRIDGE_URL = "ws://127.0.0.1:38789/edge-bridge";
const MAX_TOTAL_PAGE_TEXT = 24_000;
const MAX_CONTROLS = 100;
const MAX_EMBEDDED_FRAME_CONTROLS = 100;
const MAX_TOTAL_EMBEDDED_CONTROLS = 150;
const MAX_READABLE_FRAMES = 12;
const TAB_LOAD_TIMEOUT_MS = 20_000;

const debuggerQueues = new Map();
let socket;
let reconnectDelay = 1_000;
let reconnectTimer;
let heartbeatTimer;

chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.alarms.create("claw-edge-reconnect", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(connect);
connect();

function connect() {
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING)
  )
    return;
  clearTimeout(reconnectTimer);

  const next = new WebSocket(BRIDGE_URL);
  socket = next;
  next.addEventListener("open", () => {
    reconnectDelay = 1_000;
    next.send(
      JSON.stringify({
        type: "hello",
        version: chrome.runtime.getManifest().version,
      }),
    );
    heartbeatTimer = setInterval(() => {
      if (next.readyState === WebSocket.OPEN)
        next.send(JSON.stringify({ type: "pong" }));
    }, 15_000);
  });
  next.addEventListener("message", (event) => {
    void onMessage(next, event.data);
  });
  next.addEventListener("close", scheduleReconnect);
  next.addEventListener("error", () => next.close());
}

function scheduleReconnect() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = undefined;
  if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
  socket = undefined;
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
}

async function onMessage(connection, data) {
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    connection.close(1007, "Invalid message");
    return;
  }

  if (message.type === "ping") {
    if (connection.readyState === WebSocket.OPEN)
      connection.send(JSON.stringify({ type: "pong" }));
    return;
  }
  if (message.type !== "request" || typeof message.requestId !== "string")
    return;

  try {
    const result = await execute(message);
    if (connection.readyState === WebSocket.OPEN) {
      connection.send(
        JSON.stringify({
          type: "response",
          requestId: message.requestId,
          ok: true,
          result,
        }),
      );
    }
  } catch (error) {
    if (connection.readyState === WebSocket.OPEN) {
      connection.send(
        JSON.stringify({
          type: "response",
          requestId: message.requestId,
          ok: false,
          error:
            error instanceof Error
              ? error.message
              : "Edge browser action failed.",
        }),
      );
    }
  }
}

async function execute(request) {
  switch (request.action) {
    case "navigate":
      return navigate(request.url);
    case "read":
      return readPage(request.tabId);
    case "visualRead":
      return readVisualPage(request.tabId);
    case "click":
      return clickElement(request.tabId, request.selector, request.frameId);
    case "clickAt":
      return clickAt(request.tabId, request.x, request.y);
    case "pressKey":
      return pressKey(
        request.tabId,
        request.selector,
        request.key,
        request.frameId,
      );
    case "scroll":
      return scrollAt(
        request.tabId,
        request.x,
        request.y,
        request.deltaX,
        request.deltaY,
      );
    case "fill":
      return fillField(
        request.tabId,
        request.selector,
        request.value,
        request.frameId,
      );
    default:
      throw new Error("Unknown Edge browser action.");
  }
}

async function withDebuggerSession(tabId, operation, includeFrames = true) {
  const previous = debuggerQueues.get(tabId) ?? Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(async () => {
      const session = new DebuggerSessionManager(tabId, {
        onEvent: chrome.debugger.onEvent,
        onDetach: chrome.debugger.onDetach,
        attach: (target, version) =>
          chromeCall(
            chrome.debugger.attach.bind(chrome.debugger),
            target,
            version,
          ),
        detach: (target) =>
          chromeCall(chrome.debugger.detach.bind(chrome.debugger), target),
        sendCommand: sendDebuggerCommand,
      });
      await session.attach(includeFrames);
      let timeout;
      try {
        return await Promise.race([
          operation(session),
          new Promise((_, reject) => {
            timeout = setTimeout(
              () =>
                reject(
                  new Error(
                    "The Edge action timed out; its debugger session was released. Read the page before retrying.",
                  ),
                ),
              20_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
        await session.detach().catch(() => undefined);
      }
    });
  debuggerQueues.set(tabId, current);
  try {
    return await current;
  } finally {
    if (debuggerQueues.get(tabId) === current) debuggerQueues.delete(tabId);
  }
}

async function readVisualPage(tabId) {
  const tab = await getWebTab(tabId);
  return withDebuggerSession(
    tab.id,
    async (session) => {
      const screenshot = await captureVisibleScreenshot(
        session.sendCommand.bind(session),
        session.rootTarget,
      );
      const viewport = await getViewport(session);
      return {
        title: typeof tab.title === "string" ? tab.title.slice(0, 300) : "",
        url: safeUrl(tab.url || ""),
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        ...screenshot,
      };
    },
    false,
  );
}

async function navigate(rawUrl) {
  const url = checkedWebUrl(rawUrl);
  const tab = await chromeCall(chrome.tabs.create.bind(chrome.tabs), {
    url: url.href,
    active: true,
  });
  if (typeof tab.id !== "number")
    throw new Error("Edge did not return a tab ID.");
  const loadedTab = await waitForTabComplete(tab.id);
  return { tabId: tab.id, url: safeUrl(loadedTab.url || url.href) };
}

async function readPage(tabId) {
  const tab = await getWebTab(tabId);
  return withDebuggerSession(tab.id, async (session) => {
    const sendCommand = session.sendCommand.bind(session);
    const result = await readFrameSnapshots(
      sendCommand,
      session.rootTarget,
      (frame, mainFrameId) =>
        pageSnapshotExpression(
          true,
          frame.id === mainFrameId ? MAX_CONTROLS : MAX_EMBEDDED_FRAME_CONTROLS,
        ),
      MAX_READABLE_FRAMES,
      (frameId) => session.targetForFrame(frameId),
      () => session.getFrameTree(),
    );
    const mainFrame = result.frames.find(
      (frame) => frame.frameId === result.mainFrameId,
    );
    if (!mainFrame?.ok || !mainFrame.value) {
      throw new Error(
        mainFrame?.error || "The top-level Edge page could not be inspected.",
      );
    }

    const embeddedFrames = result.frames.filter(
      (frame) => frame.frameId !== result.mainFrameId,
    );
    const mainValue = { ...mainFrame.value };
    delete mainValue.iframes;
    let text = typeof mainValue.text === "string" ? mainValue.text : "";
    let truncated =
      mainValue.truncated === true ||
      embeddedFrames.some((frame) => frame.value?.truncated === true) ||
      result.framesTruncated;

    const accessibility = await readAccessibilitySnapshot(
      sendCommand,
      session.rootTarget,
      result.mainFrameId,
    );
    const accessibleText = accessibility.text;
    if (accessibleText) {
      const appended = appendTextSection(
        text,
        "Accessible page labels and descriptions",
        accessibleText,
      );
      text = appended.text;
      truncated = truncated || appended.truncated || accessibility.truncated;
    }

    for (const frame of embeddedFrames) {
      const frameUrl = safeFrameUrl(frame.url);
      const frameTitle = frame.ok ? frame.value?.title || "" : "";
      const label = frameTitle || frameUrl || "unlabeled frame";
      const frameText = frame.ok
        ? typeof frame.value?.text === "string"
          ? frame.value.text
          : ""
        : frame.error;
      const appended = appendTextSection(
        text,
        `Embedded frame: ${label}`,
        frameText,
      );
      text = appended.text;
      truncated = truncated || appended.truncated;
      if (appended.truncated) break;
    }

    let embeddedControlsRemaining = MAX_TOTAL_EMBEDDED_CONTROLS;
    const frames = embeddedFrames.map((frame) => {
      const controls =
        frame.ok && Array.isArray(frame.value?.controls)
          ? frame.value.controls.slice(0, embeddedControlsRemaining)
          : [];
      embeddedControlsRemaining -= controls.length;
      return {
        frameId: frame.frameId,
        url: safeFrameUrl(frame.url),
        title: frame.ok ? frame.value?.title || "" : "",
        readable: frame.ok,
        controls,
        controlsTruncated:
          frame.value?.controlsTruncated === true ||
          (frame.value?.controls?.length ?? 0) > controls.length,
        textLength:
          frame.ok && typeof frame.value?.text === "string"
            ? frame.value.text.length
            : 0,
        ...(frame.error ? { error: frame.error } : {}),
      };
    });

    return {
      ...mainValue,
      text,
      truncated,
      frames,
      framesTruncated: result.framesTruncated,
      frameDiscovery: {
        discovered: result.discoveredFrameCount,
        inspected: result.frameCount,
        errors: result.discoveryErrors,
      },
      accessibility: {
        readable: accessibility.ok,
        nodeCount: accessibility.nodeCount,
        textLength: accessibility.text.length,
        truncated: accessibility.truncated,
        ...(accessibility.error ? { error: accessibility.error } : {}),
      },
    };
  });
}

function appendTextSection(text, heading, content) {
  if (!content) return { text, truncated: false };
  const header = `\n\n[${heading}]\n`;
  let available = MAX_TOTAL_PAGE_TEXT - text.length;
  if (available <= 0) return { text, truncated: true };
  const includedHeader = header.slice(0, available);
  text += includedHeader;
  available = MAX_TOTAL_PAGE_TEXT - text.length;
  const includedContent = content.slice(0, available);
  text += includedContent;
  return {
    text,
    truncated:
      includedHeader.length < header.length ||
      includedContent.length < content.length,
  };
}

async function clickAt(tabId, x, y) {
  const tab = await getWebTab(tabId, true);
  return withDebuggerSession(
    tab.id,
    async (session) =>
      clickAtViewportPoint(
        session.sendCommand.bind(session),
        session.rootTarget,
        x,
        y,
        await getViewport(session),
      ),
    false,
  );
}

async function scrollAt(tabId, x, y, deltaX, deltaY) {
  const tab = await getWebTab(tabId, true);
  return withDebuggerSession(
    tab.id,
    async (session) =>
      scrollAtViewportPoint(
        session.sendCommand.bind(session),
        session.rootTarget,
        x,
        y,
        deltaX,
        deltaY,
        await getViewport(session),
      ),
    false,
  );
}

async function getViewport(session) {
  const metrics = await session.sendCommand(
    session.rootTarget,
    "Page.getLayoutMetrics",
  );
  const viewport = metrics?.cssVisualViewport ?? metrics?.visualViewport;
  const width = viewport?.clientWidth ?? viewport?.width;
  const height = viewport?.clientHeight ?? viewport?.height;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error("Edge did not return valid viewport dimensions.");
  }
  return { width, height };
}

async function clickElement(tabId, selector, frameId) {
  if (
    typeof selector !== "string" ||
    selector.length < 1 ||
    selector.length > 500
  ) {
    throw new Error("A CSS selector between 1 and 500 characters is required.");
  }
  const tab = await getWebTab(tabId, true);
  const expression = `(() => {
    const selector = ${JSON.stringify(selector)};
    let el;
    try {
      const matches = document.querySelectorAll(selector);
      if (matches.length > 1) return { ok: false, error: 'The selector is ambiguous. Read the page again for a unique selector.' };
      el = matches[0];
    } catch { return { ok: false, error: 'Invalid CSS selector.' }; }
    if (!el) return { ok: false, error: 'No element matches that selector.' };
    const isVisible = ${isVisibleElement.toString()};
    if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') {
      return { ok: false, error: 'The selected element is not visible or is disabled.' };
    }
    const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim().slice(0, 240);
    const rect = el.getBoundingClientRect();
    const x = (Math.max(0, rect.left) + Math.min(window.innerWidth, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(window.innerHeight, rect.bottom)) / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || (hit !== el && !el.contains(hit))) {
      return { ok: false, error: 'Another element covers the selected control. Read the page again.' };
    }
    return { ok: true, clicked: label, point: { x, y } };
  })()`;
  const result = await withDebuggerSession(
    tab.id,
    async (session) => {
      const result = await evaluateFrameAction(
        session.sendCommand.bind(session),
        session.rootTarget,
        frameId,
        expression,
        () => pageSnapshotExpression(false),
        MAX_READABLE_FRAMES,
        (targetFrameId) => session.targetForFrame(targetFrameId),
        () => session.getFrameTree(),
      );
      if (!result?.ok) return result;
      const target = frameId
        ? await session.targetForFrame(frameId)
        : session.rootTarget;
      await clickAtFramePoint(
        session.sendCommand.bind(session),
        target,
        frameId,
        result.point,
      );
      return { ok: true, clicked: result.clicked };
    },
    typeof frameId === "string",
  );
  if (!result || result.ok !== true)
    throw new Error(result?.error || "Could not click the selected element.");
  return result;
}

async function fillField(tabId, selector, value, frameId) {
  if (
    typeof selector !== "string" ||
    selector.length < 1 ||
    selector.length > 500
  ) {
    throw new Error("A CSS selector between 1 and 500 characters is required.");
  }
  if (typeof value !== "string" || value.length > 10_000)
    throw new Error("Text must be 10,000 characters or less.");

  const tab = await getWebTab(tabId, true);
  const expression = `(() => {
    const selector = ${JSON.stringify(selector)};
    const value = ${JSON.stringify(value)};
    let el;
    try {
      const matches = document.querySelectorAll(selector);
      if (matches.length > 1) return { ok: false, error: 'The selector is ambiguous. Read the page again for a unique selector.' };
      el = matches[0];
    } catch { return { ok: false, error: 'Invalid CSS selector.' }; }
    if (!el) return { ok: false, error: 'No field matches that selector.' };
    const type = (el.getAttribute('type') || (el.tagName === 'INPUT' ? 'text' : '')).toLowerCase();
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    const identity = [el.id, el.getAttribute('name'), el.getAttribute('placeholder'), el.getAttribute('aria-label')].join(' ').toLowerCase();
    const isTextField = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && ['text', 'search', 'email', 'url', 'tel'].includes(type));
    if (!isTextField) return { ok: false, error: 'Only visible text fields can be filled.' };
    if (['password', 'hidden', 'file', 'button', 'submit', 'reset', 'checkbox', 'radio'].includes(type) ||
        /(password|one-time-code|cc-number|cc-csc|cc-exp)/.test(autocomplete) ||
        /(password|passcode|one-time|verification code|security code|credit.?card|card.?number|cvv|cvc|token)/.test(identity)) {
      return { ok: false, error: 'This sensitive or non-text field cannot be filled by JJ PC.' };
    }
    const isVisible = ${isVisibleElement.toString()};
    if (!isVisible(el) || el.disabled || el.readOnly || !('value' in el)) {
      return { ok: false, error: 'The selected field is not a visible editable text field.' };
    }
    const prototype = Object.getPrototypeOf(el);
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    if (descriptor?.set) descriptor.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, filled: true };
  })()`;
  const result = await withDebuggerSession(
    tab.id,
    (session) =>
      evaluateFrameAction(
        session.sendCommand.bind(session),
        session.rootTarget,
        frameId,
        expression,
        () => pageSnapshotExpression(false),
        MAX_READABLE_FRAMES,
        (targetFrameId) => session.targetForFrame(targetFrameId),
        () => session.getFrameTree(),
      ),
    typeof frameId === "string",
  );
  if (!result || result.ok !== true)
    throw new Error(result?.error || "Could not fill the selected field.");
  return result;
}

async function pressKey(tabId, selector, key, frameId) {
  if (
    typeof selector !== "string" ||
    selector.length < 1 ||
    selector.length > 500
  ) {
    throw new Error("A CSS selector between 1 and 500 characters is required.");
  }
  const tab = await getWebTab(tabId, true);
  return withDebuggerSession(
    tab.id,
    async (session) => {
      const focused = await evaluateFrameAction(
        session.sendCommand.bind(session),
        session.rootTarget,
        frameId,
        `(() => {
        const matches = document.querySelectorAll(${JSON.stringify(selector)});
        if (matches.length !== 1) return { ok: false, error: 'The key target must match one current control.' };
        const element = matches[0];
        if (!(${isVisibleElement.toString()})(element) || element.disabled ||
            element.getAttribute('aria-disabled') === 'true') {
          return { ok: false, error: 'The key target is not visible or is disabled.' };
        }
        element.focus({ preventScroll: true });
        let temporaryFocus = false;
        if (!element.contains(document.activeElement) && !element.hasAttribute('tabindex')) {
          element.setAttribute('tabindex', '-1');
          temporaryFocus = true;
          element.focus({ preventScroll: true });
        }
        const ok = element.contains(document.activeElement);
        if (!ok && temporaryFocus) element.removeAttribute('tabindex');
        return { ok, temporaryFocus: ok && temporaryFocus };
      })()`,
        () => pageSnapshotExpression(false),
        MAX_READABLE_FRAMES,
        (id) => session.targetForFrame(id),
        () => session.getFrameTree(),
      );
      if (!focused?.ok)
        throw new Error(
          focused?.error ||
            "The selected control could not receive keyboard focus.",
        );
      const target = frameId
        ? await session.targetForFrame(frameId)
        : session.rootTarget;
      try {
        return await pressNavigationKey(
          session.sendCommand.bind(session),
          target,
          key,
        );
      } finally {
        if (focused.temporaryFocus) {
          await evaluateFrameAction(
            session.sendCommand.bind(session),
            session.rootTarget,
            frameId,
            `(() => {
              const element = document.querySelector(${JSON.stringify(selector)});
              if (element?.getAttribute('tabindex') === '-1') element.removeAttribute('tabindex');
              return { ok: true };
            })()`,
            () => pageSnapshotExpression(false),
            MAX_READABLE_FRAMES,
            (id) => session.targetForFrame(id),
            () => session.getFrameTree(),
          );
        }
      }
    },
    typeof frameId === "string",
  );
}

async function getWebTab(tabId, activate = false) {
  const tab =
    typeof tabId === "number"
      ? await chromeCall(chrome.tabs.get.bind(chrome.tabs), tabId)
      : (
          await chromeCall(chrome.tabs.query.bind(chrome.tabs), {
            active: true,
            lastFocusedWindow: true,
          })
        )[0];
  if (
    !tab ||
    typeof tab.id !== "number" ||
    !tab.url ||
    !/^https?:/i.test(tab.url)
  ) {
    throw new Error("No active HTTP or HTTPS Edge tab is available.");
  }
  const loaded =
    tab.status === "loading" ? await waitForTabComplete(tab.id) : tab;
  return activate && !loaded.active
    ? chromeCall(chrome.tabs.update.bind(chrome.tabs), loaded.id, {
        active: true,
      })
    : loaded;
}

function waitForTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (error, tab) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (error) reject(error);
      else resolve(tab);
    };
    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId === tabId && changeInfo.status === "complete")
        finish(undefined, tab);
    };
    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId)
        finish(new Error("Edge tab was closed before the page loaded."));
    };

    timer = setTimeout(
      () => finish(new Error("Timed out waiting for the Edge page to load.")),
      TAB_LOAD_TIMEOUT_MS,
    );
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chromeCall(chrome.tabs.get.bind(chrome.tabs), tabId)
      .then((tab) => {
        if (tab.status === "complete") finish(undefined, tab);
      })
      .catch((error) => finish(error));
  });
}

function sendDebuggerCommand(target, method, params = {}) {
  return chromeCall(
    chrome.debugger.sendCommand.bind(chrome.debugger),
    target,
    method,
    params,
  );
}

function checkedWebUrl(rawUrl) {
  if (typeof rawUrl !== "string")
    throw new Error("An HTTP or HTTPS URL is required.");
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("The URL is invalid.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "Only HTTP or HTTPS URLs without embedded credentials are supported.",
    );
  }
  return url;
}

function safeUrl(rawUrl) {
  const url = checkedWebUrl(rawUrl);
  return url.origin + url.pathname;
}

function safeFrameUrl(rawUrl) {
  try {
    return safeUrl(rawUrl);
  } catch {
    return "";
  }
}

function chromeCall(method, ...args) {
  return new Promise((resolve, reject) => {
    method(...args, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message || "Edge operation failed."));
      else resolve(result);
    });
  });
}
