import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { runProcess } from '../src/core/process.js';
import { parseWindowsOcrResult, readVisibleTextWithWindowsOcr } from '../src/core/windows-ocr.js';

describe('readVisibleTextWithWindowsOcr', () => {
  it.skipIf(process.platform !== 'win32' || process.env.JJ_PC_NATIVE_TESTS !== '1')(
    'reads non-zero bounds from the real Windows OCR engine',
    async () => {
      const systemRoot = process.env.SystemRoot;
      if (!systemRoot) throw new Error('SystemRoot is required for the Windows OCR test.');
      const fixture = await runProcess({
        command: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Drawing
        $bitmap = [Drawing.Bitmap]::new(640, 180)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $font = [Drawing.Font]::new('Arial', 28, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
        $stream = [IO.MemoryStream]::new()
        try {
          $graphics.Clear([Drawing.Color]::White)
          $graphics.DrawString('JJ PC OCR TEST', $font, [Drawing.Brushes]::Black, 96, 48)
          $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Jpeg)
          [Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))
        } finally {
          $stream.Dispose()
          $font.Dispose()
          $graphics.Dispose()
          $bitmap.Dispose()
        }
        `,
        ],
        timeoutSeconds: 10,
      });
      expect(fixture.exitCode).toBe(0);
      const result = await readVisibleTextWithWindowsOcr(fixture.stdout.trim());
      expect(result.text).toMatch(/OCR TEST/);
      expect(result.imageWidth).toBe(640);
      expect(result.imageHeight).toBe(180);
      expect(result.lines.length).toBeGreaterThan(0);
      for (const line of result.lines) {
        expect(line.x).toBeGreaterThan(0);
        expect(line.y).toBeGreaterThan(0);
        expect(line.width).toBeGreaterThan(0);
        expect(line.height).toBeGreaterThan(0);
      }
    },
    30_000,
  );

  it('rejects non-JPEG and oversized input before starting OCR', async () => {
    await expect(readVisibleTextWithWindowsOcr('AAAA')).rejects.toThrow(
      'Edge returned an invalid or oversized JPEG screenshot.',
    );
    await expect(readVisibleTextWithWindowsOcr('A'.repeat(421 * 1024))).rejects.toThrow(
      'Edge returned an invalid or oversized screenshot.',
    );
  });

  it('preserves OCR line bounds and screenshot dimensions', () => {
    const result = parseWindowsOcrResult(
      JSON.stringify({
        text: 'Azure Date Grain',
        truncated: false,
        lines: [{ text: 'Azure Date Grain', x: 24, y: 36, width: 240, height: 32 }],
        imageWidth: 1920,
        imageHeight: 1080,
      }),
    );

    expect(result).toEqual({
      text: 'Azure Date Grain',
      truncated: false,
      lines: [{ text: 'Azure Date Grain', x: 24, y: 36, width: 240, height: 32 }],
      imageWidth: 1920,
      imageHeight: 1080,
    });
  });

  it('rejects OCR bounds outside the screenshot', () => {
    expect(() =>
      parseWindowsOcrResult(
        JSON.stringify({
          text: 'Report',
          truncated: false,
          lines: [{ text: 'Report', x: 90, y: 10, width: 11, height: 12 }],
          imageWidth: 100,
          imageHeight: 100,
        }),
      ),
    ).toThrow('Local Windows OCR returned invalid text bounds.');
  });

  it('rejects zero-sized OCR bounds instead of treating the origin as a click target', () => {
    expect(() =>
      parseWindowsOcrResult(
        JSON.stringify({
          text: 'Report',
          truncated: false,
          lines: [{ text: 'Report', x: 0, y: 0, width: 0, height: 0 }],
          imageWidth: 100,
          imageHeight: 100,
        }),
      ),
    ).toThrow('Local Windows OCR returned invalid text bounds.');
  });
});
