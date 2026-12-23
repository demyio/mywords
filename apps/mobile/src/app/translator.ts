import { translatorUrl } from './translator-url';

const storageKey = 'mywords-translator-access';

export function isTranslatorAccessCode(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

export function consumeTranslatorAccessLink(): string | null {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const access = fragment.get('access');
  if (access === null) return null;

  fragment.delete('access');
  url.hash = fragment.toString();
  window.history.replaceState(window.history.state, '', url.href);
  if (!isTranslatorAccessCode(access)) return null;
  saveTranslatorAccess(access);
  return access;
}

export function loadTranslatorAccess(): string | null {
  try {
    const saved = window.localStorage.getItem(storageKey);
    return saved && isTranslatorAccessCode(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function saveTranslatorAccess(access: string): void {
  try {
    window.localStorage.setItem(storageKey, access);
  } catch {
    // Access remains usable for the current session if local storage is unavailable.
  }
}

export class TranslatorError extends Error {
  constructor(readonly status: number) {
    super('Translation request failed');
  }
}

export async function translate(text: string, access: string, signal: AbortSignal): Promise<string[]> {
  if (!translatorUrl) throw new TranslatorError(503);
  const response = await fetch(translatorUrl, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (!response.ok) throw new TranslatorError(response.status);
  const { options } = await response.json();
  if (!Array.isArray(options) || options.some(option => typeof option !== 'string')) {
    throw new Error('Invalid translation response');
  }
  return options;
}
