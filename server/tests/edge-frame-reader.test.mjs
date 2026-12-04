import { describe, expect, it, vi } from 'vitest';
import {
  captureVisibleScreenshot,
  evaluateFrameAction,
  readAccessibilitySnapshot,
  readFrameSnapshots,
} from '../../edge-extension/page-reader.mjs';

describe('readFrameSnapshots', () => {
  it('evaluates embedded HTTP(S) frames in isolated contexts', async () => {
    const sendCommand = vi.fn(async (_target, method, params) => {
      const owner = ownerResponse(method, params);
      if (owner) return owner;
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://msxi.example/report' },
            childFrames: [
              {
                frame: {
                  id: 'report',
                  name: 'report',
                  parentId: 'main',
                  url: 'https://powerbi.example/view',
                },
                childFrames: [
                  {
                    frame: {
                      id: 'visual',
                      name: 'visual',
                      parentId: 'report',
                      url: 'https://visuals.example/chart',
                    },
                  },
                ],
              },
              { frame: { id: 'blank', parentId: 'main', url: 'about:blank' } },
            ],
          },
        };
      }
      if (method === 'Page.createIsolatedWorld') {
        return { executionContextId: params.frameId === 'report' ? 2 : 3 };
      }
      if (method === 'Runtime.evaluate') {
        const isMainFrame = params.contextId === undefined;
        return {
          result: {
            value: {
              title: isMainFrame ? 'MSXI' : `Embedded ${params.contextId}`,
              text: isMainFrame ? 'MSXI shell' : 'Report data',
              controls: [],
              iframes: isMainFrame
                ? [
                    {
                      url: 'https://powerbi.example/view',
                      name: 'report',
                      visible: true,
                    },
                  ]
                : [
                    {
                      url: 'https://visuals.example/chart',
                      name: 'visual',
                      visible: true,
                    },
                  ],
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${method}`);
    });

    const result = await readFrameSnapshots(
      sendCommand,
      { tabId: 5 },
      (frame, mainFrameId) => (frame.id === mainFrameId ? 'main' : 'embedded'),
      12,
    );

    expect(result).toMatchObject({
      mainFrameId: 'main',
      frameCount: 3,
      framesTruncated: false,
      frames: [
        { frameId: 'main', ok: true, value: { text: 'MSXI shell' } },
        { frameId: 'report', ok: true, value: { text: 'Report data' } },
        { frameId: 'visual', ok: true, value: { text: 'Report data' } },
      ],
    });
    expect(sendCommand).toHaveBeenCalledWith({ tabId: 5 }, 'Page.createIsolatedWorld', {
      frameId: 'report',
      worldName: 'jj-pc-reader',
    });
    expect(sendCommand).toHaveBeenCalledWith(
      { tabId: 5 },
      'Runtime.evaluate',
      expect.objectContaining({ contextId: 2, expression: 'embedded' }),
    );
  });

  it('routes out-of-process and nested frame reads through their debugger sessions', async () => {
    const rootTarget = { tabId: 5 };
    const reportTarget = { tabId: 5, sessionId: 'report-session' };
    const visualTarget = { tabId: 5, sessionId: 'visual-session' };
    const sendCommand = vi.fn(async (target, method, params = {}) => {
      const owner = ownerResponse(method, params);
      if (owner) return owner;
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://msxi.example/report' },
            childFrames: [
              {
                frame: {
                  id: 'report',
                  name: 'report',
                  parentId: 'main',
                  url: 'https://powerbi.example/view',
                },
                childFrames: [
                  {
                    frame: {
                      id: 'visual',
                      name: 'visual',
                      parentId: 'report',
                      url: 'https://visuals.example/chart',
                    },
                  },
                ],
              },
            ],
          },
        };
      }
      if (method === 'Page.createIsolatedWorld') {
        return { executionContextId: params.frameId === 'report' ? 2 : 3 };
      }
      if (method === 'Runtime.evaluate') {
        const isMainFrame = params.contextId === undefined;
        const isReportFrame = target.sessionId === 'report-session';
        return {
          result: {
            value: {
              text: isMainFrame ? 'MSXI shell' : `Frame ${params.contextId}`,
              iframes: isMainFrame
                ? [
                    {
                      url: 'https://powerbi.example/view',
                      name: 'report',
                      visible: true,
                    },
                  ]
                : isReportFrame
                  ? [
                      {
                        url: 'https://visuals.example/chart',
                        name: 'visual',
                        visible: true,
                      },
                    ]
                  : [],
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${method}`);
    });
    const targetForFrame = async (frameId) => (frameId === 'report' ? reportTarget : visualTarget);

    const result = await readFrameSnapshots(
      sendCommand,
      rootTarget,
      (frame, mainFrameId) => (frame.id === mainFrameId ? 'main' : 'embedded'),
      12,
      targetForFrame,
    );

    expect(result.frames.map((frame) => frame.frameId)).toEqual(['main', 'report', 'visual']);
    expect(sendCommand).toHaveBeenCalledWith(reportTarget, 'Page.createIsolatedWorld', {
      frameId: 'report',
      worldName: 'jj-pc-reader',
    });
    expect(sendCommand).toHaveBeenCalledWith(
      visualTarget,
      'Runtime.evaluate',
      expect.objectContaining({ contextId: 3 }),
    );
  });

  it('routes click and fill actions to a currently visible embedded frame', async () => {
    const rootTarget = { tabId: 5 };
    const reportTarget = { tabId: 5, sessionId: 'report-session' };
    const targetForFrame = async () => reportTarget;

    for (const action of [
      { name: 'click', expression: 'click-action' },
      { name: 'fill', expression: 'fill-action' },
    ]) {
      const sendCommand = vi.fn(async (target, method, params = {}) => {
        const owner = ownerResponse(method, params);
        if (owner) return owner;
        if (method === 'Page.getFrameTree') {
          return {
            frameTree: {
              frame: { id: 'main', url: 'https://msxi.example/report' },
              childFrames: [
                {
                  frame: {
                    id: 'report',
                    name: 'report',
                    parentId: 'main',
                    url: 'https://powerbi.example/view',
                  },
                },
              ],
            },
          };
        }
        if (method === 'Page.createIsolatedWorld') {
          return { executionContextId: params.frameId === 'report' ? 2 : 3 };
        }
        if (method === 'Runtime.evaluate') {
          if (params.expression === 'main-snapshot') {
            return {
              result: {
                value: {
                  text: 'Shell',
                  iframes: [
                    {
                      url: 'https://powerbi.example/view',
                      name: 'report',
                      visible: true,
                    },
                  ],
                },
              },
            };
          }
          if (params.expression === 'frame-snapshot') {
            return { result: { value: { text: 'Report', iframes: [] } } };
          }
          if (params.expression === action.expression) {
            return {
              result: {
                value: { ok: true, action: action.name },
              },
            };
          }
        }
        throw new Error(`Unexpected command: ${method}`);
      });

      const result = await evaluateFrameAction(
        sendCommand,
        rootTarget,
        'report',
        action.expression,
        (frame, mainFrameId) => (frame.id === mainFrameId ? 'main-snapshot' : 'frame-snapshot'),
        12,
        targetForFrame,
      );

      expect(result).toEqual({ ok: true, action: action.name });
      expect(sendCommand).toHaveBeenCalledWith(
        reportTarget,
        'Runtime.evaluate',
        expect.objectContaining({
          expression: action.expression,
          contextId: 2,
        }),
      );
    }
  });

  it('keeps top-level actions on the main debugger target when frameId is omitted', async () => {
    const target = { tabId: 5 };
    const sendCommand = vi.fn(async (_target, method, params) => {
      if (method === 'Runtime.evaluate' && params.expression === 'main-action') {
        return { result: { value: { ok: true } } };
      }
      throw new Error(`Unexpected command: ${method}`);
    });

    const result = await evaluateFrameAction(sendCommand, target, undefined, 'main-action', () => 'unused', 12);

    expect(result).toEqual({ ok: true });
    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith(target, 'Runtime.evaluate', {
      expression: 'main-action',
      awaitPromise: true,
      returnByValue: true,
    });
  });

  it('rejects actions against hidden embedded frames', async () => {
    const sendCommand = vi.fn(async (_target, method, params = {}) => {
      const owner = ownerResponse(method, params, false);
      if (owner) return owner;
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://msxi.example/report' },
            childFrames: [
              {
                frame: {
                  id: 'hidden',
                  name: 'report',
                  parentId: 'main',
                  url: 'https://powerbi.example/view',
                },
              },
            ],
          },
        };
      }
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            value: {
              text: 'Shell',
              iframes: [
                {
                  url: 'https://powerbi.example/view',
                  name: 'report',
                  visible: false,
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${method} ${JSON.stringify(params)}`);
    });

    await expect(
      evaluateFrameAction(
        sendCommand,
        { tabId: 5 },
        'hidden',
        'click-action',
        () => 'main-snapshot',
        12,
        async () => ({ tabId: 5, sessionId: 'hidden-session' }),
      ),
    ).rejects.toThrow(/not currently visible and readable/);
    expect(sendCommand).not.toHaveBeenCalledWith(expect.anything(), 'Page.createIsolatedWorld', expect.anything());
    expect(sendCommand).not.toHaveBeenCalledWith(
      expect.anything(),
      'Runtime.evaluate',
      expect.objectContaining({ expression: 'click-action' }),
    );
  });

  it('reports a frame that could not be inspected without losing the main page', async () => {
    const sendCommand = vi.fn(async (_target, method, _params) => {
      const owner = ownerResponse(method, _params);
      if (owner) return owner;
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://msxi.example/report' },
            childFrames: [
              {
                frame: {
                  id: 'locked',
                  name: 'report',
                  parentId: 'main',
                  url: 'https://powerbi.example/view',
                },
              },
            ],
          },
        };
      }
      if (method === 'Page.createIsolatedWorld') throw new Error('Protocol failure');
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            value: {
              title: 'MSXI',
              text: 'MSXI shell',
              controls: [],
              iframes: [
                {
                  url: 'https://powerbi.example/view',
                  name: 'report',
                  visible: true,
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${method}`);
    });

    const result = await readFrameSnapshots(sendCommand, { tabId: 5 }, () => 'snapshot', 12);

    expect(result.frames).toMatchObject([
      { frameId: 'main', ok: true },
      {
        frameId: 'locked',
        ok: false,
        error: 'The frame content could not be inspected.',
      },
    ]);
  });

  it('limits inspected frames and ignores non-web frame URLs', async () => {
    const sendCommand = vi.fn(async (_target, method, params) => {
      const owner = ownerResponse(method, params);
      if (owner) return owner;
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://msxi.example/report' },
            childFrames: [
              {
                frame: {
                  id: 'one',
                  parentId: 'main',
                  url: 'https://powerbi.example/one',
                },
              },
              {
                frame: {
                  id: 'two',
                  parentId: 'main',
                  url: 'https://powerbi.example/two',
                },
              },
              { frame: { id: 'blank', url: 'about:blank' } },
            ],
          },
        };
      }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 9 };
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            value: {
              text: 'content',
              iframes: [
                {
                  url: 'https://powerbi.example/one',
                  visible: true,
                },
                {
                  url: 'https://powerbi.example/two',
                  visible: true,
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${method}`);
    });

    const result = await readFrameSnapshots(sendCommand, { tabId: 5 }, () => 'snapshot', 2);

    expect(result).toMatchObject({
      frameCount: 2,
      framesTruncated: true,
      frames: [{ frameId: 'main' }, { frameId: 'one' }],
    });
    expect(sendCommand).not.toHaveBeenCalledWith(
      { tabId: 5 },
      'Page.createIsolatedWorld',
      expect.objectContaining({ frameId: 'two' }),
    );
  });

  it('skips hidden embedded frames', async () => {
    const sendCommand = vi.fn(async (_target, method, params) => {
      const owner = ownerResponse(method, params, false);
      if (owner) return owner;
      if (method === 'Page.getFrameTree') {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://msxi.example/report' },
            childFrames: [
              {
                frame: {
                  id: 'refresh',
                  parentId: 'main',
                  url: 'https://msxi.example/sandbox/iframe/RefreshToken',
                },
              },
            ],
          },
        };
      }
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            value: {
              text: 'MSXI shell',
              iframes: [
                {
                  url: 'https://msxi.example/sandbox/iframe/RefreshToken',
                  visible: false,
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${method}`);
    });

    const result = await readFrameSnapshots(sendCommand, { tabId: 5 }, () => 'snapshot', 12);

    expect(result.frames.map((frame) => frame.frameId)).toEqual(['main']);
    expect(sendCommand).not.toHaveBeenCalledWith(
      { tabId: 5 },
      'Page.createIsolatedWorld',
      expect.objectContaining({ frameId: 'refresh' }),
    );
  });
});

function ownerResponse(method, params, visible = true) {
  if (method === 'DOM.getFrameOwner') return { backendNodeId: params.frameId };
  if (method === 'DOM.resolveNode') return { object: { objectId: params.backendNodeId } };
  if (method === 'Runtime.callFunctionOn') return { result: { value: visible } };
  if (method === 'Runtime.releaseObject') return {};
  return undefined;
}

describe('readAccessibilitySnapshot', () => {
  it('extracts visible names and descriptions without form values', async () => {
    const sendCommand = vi.fn(async () => ({
      nodes: [
        {
          role: { value: 'heading' },
          name: { value: 'Azure Consumption Date Grain' },
          description: { value: 'Current month by day' },
          value: { value: 'hidden visual value' },
        },
        {
          role: { value: 'textbox' },
          name: { value: 'Account search' },
          value: { value: 'private typed value' },
        },
        {
          role: { value: 'generic' },
          name: { value: 'Hidden token frame' },
          ignored: true,
        },
      ],
    }));

    const result = await readAccessibilitySnapshot(sendCommand, { tabId: 5 }, 'main');

    expect(result).toMatchObject({ ok: true, nodeCount: 3 });
    expect(result.text).toContain('Azure Consumption Date Grain');
    expect(result.text).toContain('Current month by day');
    expect(result.text).toContain('Account search');
    expect(result.text).not.toContain('hidden visual value');
    expect(result.text).not.toContain('private typed value');
    expect(result.text).not.toContain('Hidden token frame');
  });
});

describe('captureVisibleScreenshot', () => {
  it('captures the viewport as a JPEG at the default quality', async () => {
    const sendCommand = vi.fn(async () => ({ data: 'AA==' }));
    const target = { tabId: 5 };

    const result = await captureVisibleScreenshot(sendCommand, target);

    expect(result).toEqual({ data: 'AA==', mimeType: 'image/jpeg' });
    expect(sendCommand).toHaveBeenCalledWith(target, 'Page.captureScreenshot', {
      format: 'jpeg',
      quality: 70,
      fromSurface: true,
      captureBeyondViewport: false,
    });
  });

  it('reduces JPEG quality when the image exceeds the transfer limit', async () => {
    const sendCommand = vi
      .fn()
      .mockResolvedValueOnce({ data: 'A'.repeat(500_000) })
      .mockResolvedValueOnce({ data: 'AA==' });

    const result = await captureVisibleScreenshot(sendCommand, { tabId: 5 });

    expect(result).toEqual({ data: 'AA==', mimeType: 'image/jpeg' });
    expect(sendCommand.mock.calls.map((call) => call[2].quality)).toEqual([70, 55]);
  });

  it('fails explicitly when the screenshot remains too large', async () => {
    const sendCommand = vi.fn(async () => ({ data: 'A'.repeat(500_000) }));

    await expect(captureVisibleScreenshot(sendCommand, { tabId: 5 })).rejects.toThrow(
      'The visible Edge screenshot is too large to process safely.',
    );
    expect(sendCommand).toHaveBeenCalledTimes(3);
  });
});
