import { isVisibleElement } from "./page-snapshot.mjs";

const HTTP_URL_PATTERN = /^https?:\/\//i;
const MAX_SCREENSHOT_BASE64_LENGTH = 420 * 1024;
const SCREENSHOT_QUALITIES = [70, 55, 40];
const SAFE_FRAME_ERRORS = new Set([
  "Edge could not attach to the embedded frame target.",
  "The Edge browser attached more embedded frames than it can safely inspect.",
  "Edge could not attach to a nested embedded frame.",
]);

export async function readFrameSnapshots(
  sendCommand,
  target,
  expressionForFrame,
  maxFrames,
  resolveTargetForFrame = async () => target,
  getFrameTree = () => sendCommand(target, "Page.getFrameTree"),
) {
  const response = await getFrameTree();
  const frameTree = response?.frameTree;
  if (!frameTree?.frame || typeof frameTree.frame.id !== "string") {
    throw new Error("Edge did not return a readable frame tree.");
  }

  const candidates = collectFrames(frameTree).filter(
    (frame) =>
      typeof frame.url === "string" && HTTP_URL_PATTERN.test(frame.url),
  );
  const frames = [];
  const snapshotsById = new Map();
  let framesTruncated = false;

  for (const frame of candidates) {
    if (frame.id !== frameTree.frame.id) {
      const parent = snapshotsById.get(frame.parentId);
      if (!parent?.ok) continue;
    }
    if (frames.length >= maxFrames) {
      framesTruncated = true;
      continue;
    }

    let snapshot;
    try {
      if (frame.id !== frameTree.frame.id) {
        const parentTarget =
          frame.parentId === frameTree.frame.id
            ? target
            : await resolveTargetForFrame(frame.parentId);
        if (!(await isFrameOwnerVisible(sendCommand, parentTarget, frame.id)))
          continue;
      }
      const frameTarget =
        frame.id === frameTree.frame.id
          ? target
          : await resolveTargetForFrame(frame.id);
      let contextId;
      if (frame.id !== frameTree.frame.id) {
        const world = await sendCommand(
          frameTarget,
          "Page.createIsolatedWorld",
          {
            frameId: frame.id,
            worldName: "jj-pc-reader",
          },
        );
        if (typeof world?.executionContextId !== "number") {
          throw new Error("Edge did not create an isolated frame context.");
        }
        contextId = world.executionContextId;
      }

      const params = {
        expression: expressionForFrame(frame, frameTree.frame.id),
        awaitPromise: true,
        returnByValue: true,
      };
      if (contextId !== undefined) params.contextId = contextId;

      const evaluated = await sendCommand(
        frameTarget,
        "Runtime.evaluate",
        params,
      );
      if (
        evaluated?.exceptionDetails ||
        !evaluated?.result ||
        !evaluated.result.value ||
        typeof evaluated.result.value !== "object" ||
        Array.isArray(evaluated.result.value)
      ) {
        throw new Error("Edge could not evaluate the frame content.");
      }

      snapshot = {
        frameId: frame.id,
        url: frame.url,
        ok: true,
        value: evaluated.result.value,
      };
    } catch (error) {
      snapshot = {
        frameId: frame.id,
        url: frame.url,
        ok: false,
        error:
          error instanceof Error && SAFE_FRAME_ERRORS.has(error.message)
            ? error.message
            : "The frame content could not be inspected.",
      };
    }
    frames.push(snapshot);
    snapshotsById.set(frame.id, snapshot);
  }

  return {
    mainFrameId: frameTree.frame.id,
    discoveredFrameCount: candidates.length,
    discoveryErrors: response.frameErrors ?? [],
    frameCount: frames.length,
    framesTruncated,
    frames,
  };
}

export async function evaluateFrameAction(
  sendCommand,
  target,
  frameId,
  expression,
  expressionForFrame,
  maxFrames,
  resolveTargetForFrame = async () => target,
  getFrameTree = () => sendCommand(target, "Page.getFrameTree"),
) {
  let actionTarget = target;
  let contextId;

  if (frameId !== undefined) {
    if (
      typeof frameId !== "string" ||
      frameId.length < 1 ||
      frameId.length > 256
    ) {
      throw new Error("A valid embedded frame ID is required.");
    }

    const snapshot = await readFrameSnapshots(
      sendCommand,
      target,
      expressionForFrame,
      maxFrames,
      resolveTargetForFrame,
      getFrameTree,
    );
    if (frameId === snapshot.mainFrameId) {
      throw new Error("Omit frameId to target the top-level Edge page.");
    }
    const frame = snapshot.frames.find(
      (candidate) => candidate.frameId === frameId,
    );
    if (!frame) {
      throw new Error(
        "The requested frame is not currently visible and readable. Use a frameId from edge_read.",
      );
    }
    if (!frame.ok) {
      throw new Error(
        frame.error || "The requested embedded frame could not be inspected.",
      );
    }

    actionTarget = await resolveTargetForFrame(frameId);
    const world = await sendCommand(actionTarget, "Page.createIsolatedWorld", {
      frameId,
      worldName: "jj-pc-action",
    });
    if (typeof world?.executionContextId !== "number") {
      throw new Error("Edge did not create an isolated frame context.");
    }
    contextId = world.executionContextId;
  }

  const params = { expression, awaitPromise: true, returnByValue: true };
  if (contextId !== undefined) params.contextId = contextId;
  const evaluated = await sendCommand(actionTarget, "Runtime.evaluate", params);
  if (evaluated?.exceptionDetails) {
    throw new Error("The Edge page action could not be completed.");
  }
  return evaluated?.result?.value;
}

export async function captureVisibleScreenshot(sendCommand, target) {
  for (const quality of SCREENSHOT_QUALITIES) {
    const response = await sendCommand(target, "Page.captureScreenshot", {
      format: "jpeg",
      quality,
      fromSurface: true,
      captureBeyondViewport: false,
    });
    if (typeof response?.data !== "string" || response.data.length === 0) {
      throw new Error("Edge did not return a screenshot.");
    }
    if (response.data.length <= MAX_SCREENSHOT_BASE64_LENGTH) {
      return { data: response.data, mimeType: "image/jpeg" };
    }
  }
  throw new Error(
    "The visible Edge screenshot is too large to process safely.",
  );
}

export async function readAccessibilitySnapshot(
  sendCommand,
  target,
  frameId,
  maxNodes = 1_500,
  maxText = 12_000,
) {
  try {
    const result = await sendCommand(target, "Accessibility.getFullAXTree", {
      frameId,
    });
    const nodes = Array.isArray(result?.nodes) ? result.nodes : [];
    const seen = new Set();
    let text = "";
    let truncated = nodes.length > maxNodes;

    for (const node of nodes.slice(0, maxNodes)) {
      if (
        node?.ignored === true ||
        hasTrueAxProperty(node, "hidden") ||
        hasTrueAxProperty(node, "invisible")
      ) {
        continue;
      }

      const role = axValue(node?.role);
      const name = axValue(node?.name);
      const description = axValue(node?.description);
      const content = [
        name,
        description && description !== name ? description : "",
      ]
        .filter(Boolean)
        .join(" — ");
      if (!content) continue;

      const line = `${role ? `[${role}] ` : ""}${content}`;
      if (seen.has(line)) continue;
      seen.add(line);
      const separator = text ? "\n" : "";
      const available = maxText - text.length;
      if (available <= separator.length) {
        truncated = true;
        break;
      }
      const included = line.slice(0, available - separator.length);
      text += separator + included;
      if (included.length < line.length) {
        truncated = true;
        break;
      }
    }

    return { ok: true, nodeCount: nodes.length, text, truncated };
  } catch {
    return {
      ok: false,
      nodeCount: 0,
      text: "",
      truncated: false,
      error: "The page accessibility tree could not be inspected.",
    };
  }
}

function collectFrames(node, frames = []) {
  if (node?.frame && typeof node.frame.id === "string") frames.push(node.frame);
  for (const child of node?.childFrames ?? []) collectFrames(child, frames);
  return frames;
}

async function isFrameOwnerVisible(sendCommand, parentTarget, frameId) {
  const owner = await sendCommand(parentTarget, "DOM.getFrameOwner", {
    frameId,
  });
  const resolved = await sendCommand(parentTarget, "DOM.resolveNode", {
    backendNodeId: owner?.backendNodeId,
  });
  const objectId = resolved?.object?.objectId;
  if (!objectId)
    throw new Error("The embedded frame owner could not be inspected.");
  try {
    const result = await sendCommand(parentTarget, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function() { return (${isVisibleElement.toString()})(this); }`,
      returnByValue: true,
    });
    if (
      result?.exceptionDetails ||
      typeof result?.result?.value !== "boolean"
    ) {
      throw new Error("The embedded frame visibility could not be verified.");
    }
    return result.result.value;
  } finally {
    await sendCommand(parentTarget, "Runtime.releaseObject", { objectId });
  }
}

function axValue(value) {
  return typeof value?.value === "string" ? value.value.trim() : "";
}

function hasTrueAxProperty(node, name) {
  return (
    Array.isArray(node?.properties) &&
    node.properties.some(
      (property) => property?.name === name && property.value?.value === true,
    )
  );
}
