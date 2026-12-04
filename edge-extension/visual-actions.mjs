const MAX_SCROLL_DELTA = 5_000;

export async function pressNavigationKey(sendCommand, target, key) {
  const keys = {
    ArrowLeft: ["ArrowLeft", 37],
    ArrowUp: ["ArrowUp", 38],
    ArrowRight: ["ArrowRight", 39],
    ArrowDown: ["ArrowDown", 40],
    Home: ["Home", 36],
    End: ["End", 35],
    PageUp: ["PageUp", 33],
    PageDown: ["PageDown", 34],
    Enter: ["Enter", 13],
    Space: [" ", 32],
    Escape: ["Escape", 27],
    Tab: ["Tab", 9],
  };
  const value = Object.hasOwn(keys, key) ? keys[key] : undefined;
  if (!value) throw new Error("Only supported navigation keys may be sent.");
  const params = { key: value[0], code: key, windowsVirtualKeyCode: value[1] };
  await sendCommand(target, "Input.dispatchKeyEvent", {
    type: "keyDown",
    ...params,
  });
  await sendCommand(target, "Input.dispatchKeyEvent", {
    type: "keyUp",
    ...params,
  });
  return { ok: true, key };
}

export async function clickAtFramePoint(sendCommand, target, frameId, point) {
  if (frameId) {
    const { frameTree } = await sendCommand(target, "Page.getFrameTree");
    if (!frameTree?.frame?.id)
      throw new Error("Edge did not return the click target's frame tree.");
    const frames = new Map();
    const collect = (node) => {
      frames.set(node.frame.id, node.frame);
      for (const child of node.childFrames ?? []) collect(child);
    };
    collect(frameTree);
    let frame = frames.get(frameId);
    if (!frame)
      throw new Error(
        "The click target frame has changed. Read the page again.",
      );
    while (frame.id !== frameTree.frame.id) {
      const owner = await sendCommand(target, "DOM.getFrameOwner", {
        frameId: frame.id,
      });
      const resolved = await sendCommand(target, "DOM.resolveNode", {
        backendNodeId: owner.backendNodeId,
      });
      const objectId = resolved?.object?.objectId;
      if (!objectId)
        throw new Error("The click target frame owner could not be resolved.");
      let geometry;
      try {
        const result = await sendCommand(target, "Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: `function() {
            const rect = this.getBoundingClientRect();
            return {
              x: rect.left, y: rect.top,
              scaleX: rect.width / this.offsetWidth, scaleY: rect.height / this.offsetHeight,
              borderX: this.clientLeft, borderY: this.clientTop
            };
          }`,
          returnByValue: true,
        });
        geometry = result?.result?.value;
      } finally {
        await sendCommand(target, "Runtime.releaseObject", { objectId });
      }
      if (
        !geometry ||
        !["x", "y", "scaleX", "scaleY", "borderX", "borderY"].every((key) =>
          Number.isFinite(geometry[key]),
        ) ||
        geometry.scaleX <= 0 ||
        geometry.scaleY <= 0
      )
        throw new Error("The click target frame geometry is invalid.");
      point = {
        x: geometry.x + (point.x + geometry.borderX) * geometry.scaleX,
        y: geometry.y + (point.y + geometry.borderY) * geometry.scaleY,
      };
      frame = frames.get(frame.parentId);
      if (!frame) throw new Error("The click target frame parent has changed.");
    }
  }
  const metrics = await sendCommand(target, "Page.getLayoutMetrics");
  const viewport = metrics?.cssVisualViewport;
  return clickAtViewportPoint(sendCommand, target, point.x, point.y, {
    width: viewport?.clientWidth,
    height: viewport?.clientHeight,
  });
}

export async function clickAtViewportPoint(
  sendCommand,
  target,
  x,
  y,
  viewport,
) {
  const point = validatePoint(x, y, viewport);
  await sendCommand(target, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...point,
    button: "none",
    buttons: 0,
    pointerType: "mouse",
  });
  await sendCommand(target, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    ...point,
    button: "left",
    buttons: 1,
    clickCount: 1,
    pointerType: "mouse",
  });
  await sendCommand(target, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...point,
    button: "left",
    buttons: 0,
    clickCount: 1,
    pointerType: "mouse",
  });
  return {
    ok: true,
    x: point.x,
    y: point.y,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
  };
}

export async function scrollAtViewportPoint(
  sendCommand,
  target,
  x,
  y,
  deltaX,
  deltaY,
  viewport,
) {
  const point = validatePoint(x, y, viewport);
  if (
    !Number.isFinite(deltaX) ||
    !Number.isFinite(deltaY) ||
    Math.abs(deltaX) > MAX_SCROLL_DELTA ||
    Math.abs(deltaY) > MAX_SCROLL_DELTA ||
    (deltaX === 0 && deltaY === 0)
  ) {
    throw new Error("Scroll deltas must be non-zero and within 5,000 pixels.");
  }

  await sendCommand(target, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...point,
    deltaX,
    deltaY,
    pointerType: "mouse",
  });
  return {
    ok: true,
    x: point.x,
    y: point.y,
    deltaX,
    deltaY,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
  };
}

function validatePoint(x, y, viewport) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(viewport?.width) ||
    !Number.isFinite(viewport?.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    x < 0 ||
    y < 0 ||
    x >= viewport.width ||
    y >= viewport.height
  ) {
    throw new Error(
      "The visual action point is outside the current Edge viewport.",
    );
  }
  return { x, y };
}
