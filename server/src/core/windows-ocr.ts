import path from 'node:path';
import { runProcess } from './process.js';

const MAX_SCREENSHOT_BASE64_LENGTH = 420 * 1024;
const MAX_SCREENSHOT_BYTES = 315 * 1024;
const MAX_OCR_TEXT_LENGTH = 12_000;
const MAX_OCR_LINES = 150;
const OCR_TIMEOUT_SECONDS = 10;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const WINDOWS_OCR_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $imageData = [Console]::In.ReadToEnd().Trim()
  $imageBytes = [Convert]::FromBase64String($imageData)

  function Wait-Operation([object]$Operation, [type]$ResultType) {
    $method = [System.WindowsRuntimeSystemExtensions].GetMethods() |
      Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
      } | Select-Object -First 1
    if ($null -eq $method) { throw 'WinRT async bridge unavailable.' }
    $task = $method.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    return $task.GetAwaiter().GetResult()
  }

  $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]::new()
  $writer = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]::new($stream)
  $writer.WriteBytes($imageBytes)
  $null = Wait-Operation ($writer.StoreAsync()) ([UInt32])
  $null = $writer.DetachStream()
  $stream.Seek(0)

  $decoder = Wait-Operation (
    [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::CreateAsync($stream)
  ) ([Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime])
  $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync()) (
    [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  )
  $engine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::TryCreateFromUserProfileLanguages()
  if ($null -eq $engine) {
    [Console]::Error.WriteLine('NO_WINDOWS_OCR_ENGINE')
    exit 10
  }

  $recognized = Wait-Operation ($engine.RecognizeAsync($bitmap)) (
    [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  )
  $text = $recognized.Text
  $lines = @($recognized.Lines | Select-Object -First ${MAX_OCR_LINES} | ForEach-Object {
    $words = @($_.Words)
    if ($words.Count -eq 0) { throw 'Windows OCR returned a line without word bounds.' }
    $left = [double]::PositiveInfinity
    $top = [double]::PositiveInfinity
    $right = [double]::NegativeInfinity
    $bottom = [double]::NegativeInfinity
    foreach ($word in $words) {
      $bounds = $word.BoundingRect
      $left = [Math]::Min($left, $bounds.X)
      $top = [Math]::Min($top, $bounds.Y)
      $right = [Math]::Max($right, $bounds.X + $bounds.Width)
      $bottom = [Math]::Max($bottom, $bounds.Y + $bounds.Height)
    }
    @{
      text = [string]$_.Text
      x = $left
      y = $top
      width = $right - $left
      height = $bottom - $top
    }
  })
  $truncated = $text.Length -gt ${MAX_OCR_TEXT_LENGTH} -or @($recognized.Lines).Count -gt ${MAX_OCR_LINES}
  if ($text.Length -gt ${MAX_OCR_TEXT_LENGTH}) { $text = $text.Substring(0, ${MAX_OCR_TEXT_LENGTH}) }
  [Console]::Out.WriteLine((@{
    text = $text
    truncated = $truncated
    lines = $lines
    imageWidth = [int]$decoder.PixelWidth
    imageHeight = [int]$decoder.PixelHeight
  } | ConvertTo-Json -Depth 6 -Compress))
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;

export interface WindowsOcrResult {
  text: string;
  truncated: boolean;
  lines: Array<{ text: string; x: number; y: number; width: number; height: number }>;
  imageWidth: number;
  imageHeight: number;
}

export async function readVisibleTextWithWindowsOcr(imageData: string): Promise<WindowsOcrResult> {
  const imageBytes = decodeJpeg(imageData);
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== 'win32' || !systemRoot) {
    throw new Error('Visible Edge OCR requires the built-in Windows OCR engine.');
  }

  const result = await runProcess({
    command: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(WINDOWS_OCR_SCRIPT, 'utf16le').toString('base64'),
    ],
    stdin: imageBytes.toString('base64'),
    timeoutSeconds: OCR_TIMEOUT_SECONDS,
  });

  if (result.timedOut) throw new Error('Local Windows OCR timed out.');
  if (result.exitCode === 10) {
    throw new Error('Windows OCR is unavailable for the current user language.');
  }
  if (result.exitCode !== 0) {
    throw new Error(`Local Windows OCR failed (PowerShell exit code ${result.exitCode ?? 'unknown'}).`);
  }

  return parseWindowsOcrResult(result.stdout);
}

export function parseWindowsOcrResult(output: string): WindowsOcrResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new Error('Local Windows OCR returned an invalid response.');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('text' in parsed) ||
    typeof parsed.text !== 'string' ||
    !('truncated' in parsed) ||
    typeof parsed.truncated !== 'boolean' ||
    !('lines' in parsed) ||
    !Array.isArray(parsed.lines) ||
    !('imageWidth' in parsed) ||
    typeof parsed.imageWidth !== 'number' ||
    !Number.isInteger(parsed.imageWidth) ||
    parsed.imageWidth <= 0 ||
    !('imageHeight' in parsed) ||
    typeof parsed.imageHeight !== 'number' ||
    !Number.isInteger(parsed.imageHeight) ||
    parsed.imageHeight <= 0
  ) {
    throw new Error('Local Windows OCR returned an invalid response.');
  }
  const imageWidth = parsed.imageWidth;
  const imageHeight = parsed.imageHeight;
  const lines = parsed.lines.slice(0, MAX_OCR_LINES).map((line) => {
    if (
      !line ||
      typeof line !== 'object' ||
      !('text' in line) ||
      typeof line.text !== 'string' ||
      !('x' in line) ||
      typeof line.x !== 'number' ||
      !('y' in line) ||
      typeof line.y !== 'number' ||
      !('width' in line) ||
      typeof line.width !== 'number' ||
      !('height' in line) ||
      typeof line.height !== 'number' ||
      ![line.x, line.y, line.width, line.height].every(Number.isFinite) ||
      line.x < 0 ||
      line.y < 0 ||
      line.width <= 0 ||
      line.height <= 0 ||
      line.x + line.width > imageWidth ||
      line.y + line.height > imageHeight
    ) {
      throw new Error('Local Windows OCR returned invalid text bounds.');
    }
    return {
      text: line.text.slice(0, MAX_OCR_TEXT_LENGTH),
      x: line.x,
      y: line.y,
      width: line.width,
      height: line.height,
    };
  });

  return {
    text: parsed.text.slice(0, MAX_OCR_TEXT_LENGTH),
    truncated: parsed.truncated || parsed.text.length > MAX_OCR_TEXT_LENGTH || parsed.lines.length > MAX_OCR_LINES,
    lines,
    imageWidth,
    imageHeight,
  };
}

function decodeJpeg(imageData: string): Buffer {
  if (
    imageData.length === 0 ||
    imageData.length > MAX_SCREENSHOT_BASE64_LENGTH ||
    imageData.length % 4 !== 0 ||
    !BASE64_PATTERN.test(imageData)
  ) {
    throw new Error('Edge returned an invalid or oversized screenshot.');
  }

  const imageBytes = Buffer.from(imageData, 'base64');
  if (
    imageBytes.length === 0 ||
    imageBytes.length > MAX_SCREENSHOT_BYTES ||
    imageBytes.toString('base64') !== imageData ||
    imageBytes[0] !== 0xff ||
    imageBytes[1] !== 0xd8
  ) {
    throw new Error('Edge returned an invalid or oversized JPEG screenshot.');
  }
  return imageBytes;
}
