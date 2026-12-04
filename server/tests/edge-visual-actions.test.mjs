import { describe, expect, it, vi } from 'vitest';
import {
  clickAtViewportPoint,
  pressNavigationKey,
  scrollAtViewportPoint,
} from '../../edge-extension/visual-actions.mjs';

describe('visual Edge actions', () => {
  it('dispatches navigation keys and refuses arbitrary text', async () => {
    const send = vi.fn(async () => ({}));
    await pressNavigationKey(send, { tabId: 9 }, 'ArrowRight');
    expect(send).toHaveBeenCalledWith({ tabId: 9 }, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'ArrowRight',
      code: 'ArrowRight',
      windowsVirtualKeyCode: 39,
    });
    expect(send).toHaveBeenLastCalledWith({ tabId: 9 }, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'ArrowRight',
      code: 'ArrowRight',
      windowsVirtualKeyCode: 39,
    });
    send.mockClear();
    await expect(pressNavigationKey(send, { tabId: 9 }, 'some text')).rejects.toThrow('navigation keys');
    expect(send).not.toHaveBeenCalled();
  });

  it('clicks a validated viewport point through CDP', async () => {
    const sendCommand = vi.fn(async () => ({}));
    const target = { tabId: 9 };

    const result = await clickAtViewportPoint(sendCommand, target, 24, 80, {
      width: 1024,
      height: 768,
    });

    expect(result).toEqual({
      ok: true,
      x: 24,
      y: 80,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    expect(sendCommand.mock.calls.map((call) => call[2].type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    expect(sendCommand).toHaveBeenLastCalledWith(
      target,
      'Input.dispatchMouseEvent',
      expect.objectContaining({ button: 'left', buttons: 0, x: 24, y: 80 }),
    );
  });

  it('rejects coordinates outside the viewport before dispatching input', async () => {
    const sendCommand = vi.fn();

    await expect(
      clickAtViewportPoint(sendCommand, { tabId: 9 }, 1024, 10, {
        width: 1024,
        height: 768,
      }),
    ).rejects.toThrow('outside the current Edge viewport');
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('scrolls at a viewport point with bounded deltas', async () => {
    const sendCommand = vi.fn(async () => ({}));
    const target = { tabId: 9 };

    const result = await scrollAtViewportPoint(sendCommand, target, 200, 300, 0, 640, { width: 1024, height: 768 });

    expect(result).toMatchObject({ ok: true, x: 200, y: 300, deltaY: 640 });
    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith(
      target,
      'Input.dispatchMouseEvent',
      expect.objectContaining({
        type: 'mouseWheel',
        x: 200,
        y: 300,
        deltaX: 0,
        deltaY: 640,
      }),
    );
  });

  it('rejects empty and oversized scroll deltas', async () => {
    const sendCommand = vi.fn();
    const viewport = { width: 1024, height: 768 };

    await expect(scrollAtViewportPoint(sendCommand, { tabId: 9 }, 10, 10, 0, 0, viewport)).rejects.toThrow(
      'Scroll deltas must be non-zero',
    );
    await expect(scrollAtViewportPoint(sendCommand, { tabId: 9 }, 10, 10, 0, 5_001, viewport)).rejects.toThrow(
      'Scroll deltas must be non-zero',
    );
    expect(sendCommand).not.toHaveBeenCalled();
  });
});
