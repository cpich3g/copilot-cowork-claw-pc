import { z } from 'zod';

const WEB_URL_ERROR = 'Only HTTP or HTTPS URLs without embedded credentials are supported.';

export const httpUrlSchema = z.string().url().refine(isHttpUrl, WEB_URL_ERROR);

export function parseHttpUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The URL is invalid.');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(WEB_URL_ERROR);
  }
  return url;
}

export function safeHttpUrl(value: string): string {
  try {
    const url = parseHttpUrl(value);
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

function isHttpUrl(value: string): boolean {
  try {
    parseHttpUrl(value);
    return true;
  } catch {
    return false;
  }
}
