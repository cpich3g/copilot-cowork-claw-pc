const MAX_ATTACHED_SESSIONS = 64;
const AUTO_ATTACH_FILTER = [
  { type: "iframe", exclude: false },
  { type: "*", exclude: true },
];

export class DebuggerSessionManager {
  constructor(tabId, debuggerApi) {
    this.tabId = tabId;
    this.rootTarget = { tabId };
    this.debuggerApi = debuggerApi;
    this.frameTargets = new Map();
    this.frameTrees = new Map();
    this.sessionFrameIds = new Map();
    this.frameErrors = new Map();
    this.pendingSessions = new Set();
    this.attached = false;
    this.closed = false;
    this.onEvent = (source, method, params) =>
      this.handleEvent(source, method, params);
    this.onDetach = (source, reason) => this.handleDetach(source, reason);
  }

  async attach(includeFrames = true) {
    if (includeFrames) this.debuggerApi.onEvent.addListener(this.onEvent);
    this.debuggerApi.onDetach.addListener(this.onDetach);
    try {
      await this.debuggerApi.attach(this.rootTarget, "1.3");
      this.attached = true;
      if (includeFrames) {
        await this.configureAutoAttach(this.rootTarget);
        await this.waitForPendingSessions();
      }
    } catch (error) {
      this.removeListeners();
      if (this.attached) {
        this.attached = false;
        await this.debuggerApi.detach(this.rootTarget).catch(() => undefined);
      }
      throw error;
    }
  }

  async sendCommand(target, method, params = {}) {
    if (!this.attached || this.closed) {
      throw new Error("The Edge debugger session is not active.");
    }
    return this.debuggerApi.sendCommand(target, method, params);
  }

  async targetForFrame(frameId) {
    await this.waitForPendingSessions();
    const frameError = this.frameErrors.get(frameId);
    if (frameError) throw new Error(frameError);
    return this.frameTargets.get(frameId) ?? this.rootTarget;
  }

  async getFrameTree() {
    const response = await this.sendCommand(
      this.rootTarget,
      "Page.getFrameTree",
    );
    await this.waitForPendingSessions();
    return {
      frameTree: mergeFrameTrees(response?.frameTree, this.frameTrees.values()),
      frameErrors: Array.from(this.frameErrors, ([frameId, error]) => ({
        frameId,
        error,
      })),
    };
  }

  async detach() {
    if (this.closed) return;
    await this.waitForPendingSessions();
    this.closed = true;
    this.removeListeners();
    const wasAttached = this.attached;
    this.attached = false;
    this.clearFrameTargets();
    if (wasAttached) await this.debuggerApi.detach(this.rootTarget);
  }

  handleEvent(source, method, params) {
    if (source?.tabId !== this.tabId || this.closed) return;
    if (method === "Target.attachedToTarget") {
      this.handleTargetAttached(source, params);
    } else if (method === "Target.detachedFromTarget") {
      this.handleTargetDetached(params);
    }
  }

  handleDetach(source) {
    if (source?.tabId !== this.tabId) return;
    this.attached = false;
    this.clearFrameTargets();
    this.removeListeners();
  }

  handleTargetAttached(source, params) {
    const sessionId = params?.sessionId;
    const targetInfo = params?.targetInfo;
    if (
      typeof sessionId !== "string" ||
      targetInfo?.type !== "iframe" ||
      this.sessionFrameIds.has(sessionId)
    ) {
      return;
    }

    const target = { tabId: this.tabId, sessionId };
    const targetId =
      typeof targetInfo.targetId === "string" ? targetInfo.targetId : undefined;
    if (this.sessionFrameIds.size >= MAX_ATTACHED_SESSIONS) {
      if (targetId) {
        this.frameErrors.set(
          targetId,
          "The Edge browser attached more embedded frames than it can safely inspect.",
        );
      }
      void this.sendCommand(source, "Target.detachFromTarget", {
        sessionId,
      }).catch(() => undefined);
      return;
    }

    if (targetId) this.mapFrameTarget(targetId, target, true);
    this.sessionFrameIds.set(sessionId, new Set(targetId ? [targetId] : []));
    const pending = this.initializeSession(target).catch(() => {
      const frameIds = this.sessionFrameIds.get(sessionId);
      for (const frameId of frameIds ?? []) {
        this.frameErrors.set(
          frameId,
          "Edge could not attach to the embedded frame target.",
        );
      }
    });
    this.pendingSessions.add(pending);
    void pending.finally(() => this.pendingSessions.delete(pending));
  }

  async initializeSession(target) {
    await this.sendCommand(target, "Page.enable");
    const response = await this.sendCommand(target, "Page.getFrameTree");
    if (!response?.frameTree?.frame?.id) {
      throw new Error("Edge did not return the embedded frame tree.");
    }
    if (!this.sessionFrameIds.has(target.sessionId)) return;
    this.frameTrees.set(target.sessionId, response.frameTree);
    this.mapFrameTree(response.frameTree, target);

    try {
      await this.configureAutoAttach(target);
    } catch {
      for (const [frameId, frameTarget] of this.frameTargets) {
        if (
          frameTarget.sessionId === target.sessionId &&
          frameId !== response.frameTree.frame.id
        ) {
          this.frameErrors.set(
            frameId,
            "Edge could not attach to a nested embedded frame.",
          );
        }
      }
    }
  }

  async configureAutoAttach(target) {
    await this.sendCommand(target, "Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: AUTO_ATTACH_FILTER.map((entry) => ({ ...entry })),
    });
  }

  async waitForPendingSessions() {
    let idlePasses = 0;
    while (idlePasses < 2) {
      const pending = [...this.pendingSessions];
      if (pending.length > 0) {
        await Promise.all(pending);
        idlePasses = 0;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 0));
        idlePasses += 1;
      }
    }
  }

  mapFrameTree(node, target, isRoot = true) {
    const frameId = node?.frame?.id;
    if (typeof frameId === "string") {
      this.mapFrameTarget(frameId, target, isRoot);
    }
    for (const child of node?.childFrames ?? []) {
      this.mapFrameTree(child, target, false);
    }
  }

  mapFrameTarget(frameId, target, replace) {
    const current = this.frameTargets.get(frameId);
    if (current && !replace) return;
    if (current?.sessionId) {
      this.sessionFrameIds.get(current.sessionId)?.delete(frameId);
    }
    this.frameTargets.set(frameId, target);
    if (target.sessionId) {
      this.sessionFrameIds.get(target.sessionId)?.add(frameId);
    }
    this.frameErrors.delete(frameId);
  }

  handleTargetDetached(params) {
    const sessionId = params?.sessionId;
    if (typeof sessionId !== "string") return;
    for (const frameId of this.sessionFrameIds.get(sessionId) ?? []) {
      if (this.frameTargets.get(frameId)?.sessionId === sessionId) {
        this.frameTargets.delete(frameId);
      }
      this.frameErrors.delete(frameId);
    }
    this.sessionFrameIds.delete(sessionId);
    this.frameTrees.delete(sessionId);
  }

  clearFrameTargets() {
    this.frameTargets.clear();
    this.frameTrees.clear();
    this.sessionFrameIds.clear();
    this.frameErrors.clear();
  }

  removeListeners() {
    this.debuggerApi.onEvent.removeListener(this.onEvent);
    this.debuggerApi.onDetach.removeListener(this.onDetach);
  }
}

export function mergeFrameTrees(rootTree, attachedTrees) {
  if (typeof rootTree?.frame?.id !== "string") {
    throw new Error("Edge did not return a readable frame tree.");
  }
  const nodes = new Map();
  const collect = (tree, parentId) => {
    if (typeof tree?.frame?.id !== "string") return;
    const frame = { ...tree.frame };
    if (parentId) frame.parentId = parentId;
    const existing = nodes.get(frame.id);
    nodes.set(frame.id, { frame: { ...existing?.frame, ...frame } });
    for (const child of tree.childFrames ?? []) collect(child, frame.id);
  };
  collect(rootTree);
  for (const tree of attachedTrees) collect(tree);
  for (const [id, node] of nodes) {
    if (id === rootTree.frame.id) continue;
    const parent = nodes.get(node.frame.parentId);
    if (parent) (parent.childFrames ??= []).push(node);
  }
  return nodes.get(rootTree.frame.id);
}
