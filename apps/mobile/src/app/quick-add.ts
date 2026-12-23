import { translatorUrl } from './translator-url';

type PendingQuickAdd = { id: string; text: string };

const quickAddUrl = new URL('/quick-add', translatorUrl);
const edgePunctuation = /^[\s\p{Ps}“«‹",!?…;:]+|^\.{2,}|[\s\p{Pe}”»›".,!?…;:]+$/gu;

export function quickAddText(value: string): string {
  // Keep symbols and apostrophes that can be part of a word, such as C++ and 'tis.
  const text = value.replace(/\s+/gu, ' ').trim().replace(edgePunctuation, '')
    .replace(/^['‘](.*)['’]$/u, '$1').replace(edgePunctuation, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

function requestQuickAdd(url: URL, method: 'GET' | 'DELETE', access: string, signal?: AbortSignal) {
  return fetch(url, {
    method,
    headers: { Authorization: 'Bearer ' + access },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  });
}

export async function loadQuickAdd(access: string, signal: AbortSignal): Promise<PendingQuickAdd | null> {
  const response = await requestQuickAdd(quickAddUrl, 'GET', access, signal);
  if (response.status !== 200) return null;
  const item = await response.json();
  if (typeof item?.id !== 'string' || !item.id || typeof item.text !== 'string') return null;
  return { id: item.id, text: item.text };
}

export async function acknowledgeQuickAdd(id: string, access: string): Promise<boolean> {
  const url = new URL(quickAddUrl);
  url.searchParams.set('id', id);
  return (await requestQuickAdd(url, 'DELETE', access)).ok;
}
