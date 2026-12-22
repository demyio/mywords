import { Capacitor, registerPlugin } from '@capacitor/core';

interface Connection {
  connected: boolean;
  signInError?: string;
}

interface ChatGPTPlugin {
  status(): Promise<Connection>;
  signIn(): Promise<void>;
  translate(input: { english: string }): Promise<{ options: string[] }>;
  disconnect(): Promise<void>;
}

class ChatGPTError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const native = registerPlugin<ChatGPTPlugin>('MyWordsChatGPT');
export const nativeChatGPT = Capacitor.isNativePlatform();

async function request<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  const response = await fetch('/api/chatgpt/' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal,
  });
  if (response.status === 204) return undefined as T;

  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    throw new ChatGPTError(result?.code ?? 'SERVICE_UNAVAILABLE');
  }
  return result as T;
}

function status(signal?: AbortSignal): Promise<Connection> {
  return nativeChatGPT ? native.status() : request<Connection>('status', signal);
}

function signInUrl(value: string): URL {
  const url = new URL(value, window.location.origin);
  const localBroker = url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/auth/start/');
  if (url.origin !== window.location.origin && !localBroker) {
    throw new ChatGPTError('SIGN_IN_FAILED');
  }
  return url;
}

async function signIn(signal: AbortSignal): Promise<void> {
  if (nativeChatGPT) return native.signIn();

  const popup = window.open('about:blank', '_blank', 'popup,width=520,height=680');
  if (!popup) throw new ChatGPTError('POPUP_BLOCKED');

  const close = () => popup.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    popup.opener = null;
    const { url } = await request<{ url: string }>('sign-in', signal, {});
    if (signal.aborted) return;
    popup.location.replace(signInUrl(url).href);

    const expires = Date.now() + 300_000;
    while (!signal.aborted && Date.now() < expires) {
      // Cross-origin isolation can make an active sign-in window report itself closed.
      const connection = await status(signal);
      if (connection.connected) return;
      if (connection.signInError) throw new ChatGPTError(connection.signInError);
      await new Promise(resolve => setTimeout(resolve, 750));
    }
    if (!signal.aborted) throw new ChatGPTError('SIGN_IN_TIMED_OUT');
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

export const chatGPT = {
  status,
  signIn,
  translate(english: string, signal: AbortSignal) {
    return nativeChatGPT
      ? native.translate({ english })
      : request<{ options: string[] }>('translate', signal, { english });
  },
  disconnect() {
    return nativeChatGPT ? native.disconnect() : request<void>('disconnect', undefined, {});
  },
};

export function chatGPTErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}
