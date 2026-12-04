import { describe, expect, it, vi } from 'vitest';
import { DebuggerSessionManager, mergeFrameTrees } from '../../edge-extension/debugger-session-manager.mjs';

describe('DebuggerSessionManager', () => {
  it('routes OOPIF and nested iframe targets through flattened sessions', async () => {
    const harness = createDebuggerHarness();
    harness.api.sendCommand.mockImplementation(async (target, method) => {
      if (method === 'Target.setAutoAttach') {
        if (!target.sessionId) {
          harness.emitEvent({ tabId: 7 }, 'Target.attachedToTarget', {
            sessionId: 'report-session',
            targetInfo: {
              targetId: 'report-frame',
              type: 'iframe',
              url: 'https://powerbi.example/report',
            },
          });
        } else if (target.sessionId === 'report-session') {
          harness.emitEvent({ tabId: 7, sessionId: 'report-session' }, 'Target.attachedToTarget', {
            sessionId: 'visual-session',
            targetInfo: {
              targetId: 'visual-frame',
              type: 'iframe',
              url: 'https://visuals.example/chart',
            },
          });
        }
        return {};
      }
      if (method === 'Page.enable') return {};
      if (method === 'Page.getFrameTree') {
        if (!target.sessionId) {
          return { frameTree: { frame: { id: 'main', url: 'https://msxi.example/report' } } };
        }
        if (target.sessionId === 'report-session') {
          return {
            frameTree: {
              frame: { id: 'report-frame', parentId: 'main', url: 'https://powerbi.example/report' },
              childFrames: [
                {
                  frame: {
                    id: 'same-process-frame',
                    parentId: 'report-frame',
                    url: 'https://visuals.example/same-process',
                  },
                },
              ],
            },
          };
        }
        if (target.sessionId === 'visual-session') {
          return {
            frameTree: {
              frame: {
                id: 'visual-frame',
                parentId: 'report-frame',
                url: 'https://visuals.example/chart',
              },
            },
          };
        }
      }
      throw new Error(`Unexpected debugger command: ${method}`);
    });

    const manager = new DebuggerSessionManager(7, harness.api);
    await manager.attach();

    expect(await manager.targetForFrame('report-frame')).toEqual({ tabId: 7, sessionId: 'report-session' });
    expect(await manager.targetForFrame('same-process-frame')).toEqual({ tabId: 7, sessionId: 'report-session' });
    expect(await manager.targetForFrame('visual-frame')).toEqual({ tabId: 7, sessionId: 'visual-session' });
    const { frameTree } = await manager.getFrameTree();
    expect(frameTree.childFrames.map((node) => node.frame.id)).toEqual(['report-frame']);
    expect(frameTree.childFrames[0].childFrames.map((node) => node.frame.id)).toEqual([
      'same-process-frame',
      'visual-frame',
    ]);
    harness.emitEvent({ tabId: 7 }, 'Target.detachedFromTarget', { sessionId: 'visual-session' });
    const afterDetach = await manager.getFrameTree();
    expect(afterDetach.frameTree.childFrames[0].childFrames.map((node) => node.frame.id)).toEqual([
      'same-process-frame',
    ]);
    expect(harness.api.sendCommand).toHaveBeenCalledWith(
      { tabId: 7 },
      'Target.setAutoAttach',
      expect.objectContaining({ autoAttach: true, flatten: true }),
    );
    expect(harness.api.sendCommand).toHaveBeenCalledWith(
      { tabId: 7, sessionId: 'report-session' },
      'Target.setAutoAttach',
      expect.objectContaining({ autoAttach: true, flatten: true }),
    );

    await manager.detach();
    expect(harness.api.detach).toHaveBeenCalledWith({ tabId: 7 });
    expect(harness.eventListeners.size).toBe(0);
    expect(harness.detachListeners.size).toBe(0);
  });

  describe('mergeFrameTrees', () => {
    it('merges target trees without duplicates or mutations, including nested OOPIFs', () => {
      const root = {
        frame: { id: 'main', url: 'https://msxi.example' },
        childFrames: [{ frame: { id: 'report', parentId: 'main', url: 'https://report.example' } }],
      };
      const original = structuredClone(root);
      const merged = mergeFrameTrees(root, [
        { frame: { id: 'visual', parentId: 'report', url: 'https://visual.example' } },
        {
          frame: { id: 'report', parentId: 'main', url: 'https://report.example' },
          childFrames: [{ frame: { id: 'same-process', url: 'https://report.example/nested' } }],
        },
      ]);
      expect(root).toEqual(original);
      expect(merged.childFrames).toHaveLength(1);
      expect(merged.childFrames[0].childFrames.map((node) => node.frame.id)).toEqual(['visual', 'same-process']);
    });
  });

  it('reports a failed child-target attachment instead of routing to the main page', async () => {
    const harness = createDebuggerHarness();
    harness.api.sendCommand.mockImplementation(async (_target, method) => {
      if (method === 'Target.setAutoAttach') {
        harness.emitEvent({ tabId: 7 }, 'Target.attachedToTarget', {
          sessionId: 'failed-session',
          targetInfo: { targetId: 'locked-frame', type: 'iframe' },
        });
        return {};
      }
      if (method === 'Page.enable') throw new Error('Protocol failure');
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'main', url: 'https://msxi.example/report' } } };
      }
      throw new Error(`Unexpected debugger command: ${method}`);
    });

    const manager = new DebuggerSessionManager(7, harness.api);
    await manager.attach();

    await expect(manager.targetForFrame('locked-frame')).rejects.toThrow(
      'Edge could not attach to the embedded frame target.',
    );
    expect((await manager.getFrameTree()).frameErrors).toEqual([
      { frameId: 'locked-frame', error: 'Edge could not attach to the embedded frame target.' },
    ]);
    await manager.detach();
  });

  it('detaches excess iframe targets after reaching its session limit', async () => {
    const harness = createDebuggerHarness();
    harness.api.sendCommand.mockImplementation(async (target, method) => {
      if (method === 'Target.setAutoAttach' && !target.sessionId) {
        for (let index = 0; index < 65; index++) {
          harness.emitEvent({ tabId: 7 }, 'Target.attachedToTarget', {
            sessionId: `session-${index}`,
            targetInfo: {
              targetId: `frame-${index}`,
              type: 'iframe',
            },
          });
        }
        return {};
      }
      if (method === 'Page.enable') return {};
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: {
              id: target.sessionId.replace('session-', 'frame-'),
              url: 'https://powerbi.example/report',
            },
          },
        };
      }
      if (method === 'Target.setAutoAttach') return {};
      if (method === 'Target.detachFromTarget') return {};
      throw new Error(`Unexpected debugger command: ${method}`);
    });

    const manager = new DebuggerSessionManager(7, harness.api);
    await manager.attach();

    expect(harness.api.sendCommand).toHaveBeenCalledWith({ tabId: 7 }, 'Target.detachFromTarget', {
      sessionId: 'session-64',
    });
    await expect(manager.targetForFrame('frame-64')).rejects.toThrow(
      'The Edge browser attached more embedded frames than it can safely inspect.',
    );
    await manager.detach();
  });
});

function createDebuggerHarness() {
  const eventListeners = new Set();
  const detachListeners = new Set();
  return {
    api: {
      onEvent: {
        addListener: vi.fn((listener) => eventListeners.add(listener)),
        removeListener: vi.fn((listener) => eventListeners.delete(listener)),
      },
      onDetach: {
        addListener: vi.fn((listener) => detachListeners.add(listener)),
        removeListener: vi.fn((listener) => detachListeners.delete(listener)),
      },
      attach: vi.fn(async () => undefined),
      detach: vi.fn(async () => undefined),
      sendCommand: vi.fn(),
    },
    eventListeners,
    detachListeners,
    emitEvent(source, method, params) {
      for (const listener of eventListeners) listener(source, method, params);
    },
  };
}
