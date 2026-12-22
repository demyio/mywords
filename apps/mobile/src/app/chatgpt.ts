import { Capacitor, registerPlugin } from '@capacitor/core';

export interface Connection {
  connected: boolean;
  hasRegistration?: boolean;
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

async function request<T>(path: string, signal?: AbortSignal, body?: object, keepalive = false): Promise<T> {
  const response = await fetch('/api/chatgpt/' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    keepalive,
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

  const poll = new AbortController();
  let attemptId: string | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const cancelAttempt = () => {
    if (!attemptId) return;
    const body = { attemptId };
    attemptId = undefined;
    void request('cancel-sign-in', undefined, body, true).catch(() => {
      // The broker also expires attempts if the app can no longer reach it.
    });
  };
  const stop = () => {
    poll.abort();
    popup.close();
    cancelAttempt();
  };

  signal.addEventListener('abort', stop, { once: true });
  window.addEventListener('pagehide', stop, { once: true });
  try {
    popup.opener = null;
    // Keep the initial request alive so a cancellation can use the returned attempt ID.
    const attempt = await request<{ url: string; attemptId: string }>('sign-in', undefined, {});
    attemptId = attempt.attemptId;
    if (poll.signal.aborted) throw new ChatGPTError('SIGN_IN_CANCELLED');
    popup.location.replace(signInUrl(attempt.url).href);

    timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, 300_000);
    while (!poll.signal.aborted) {
      // Cross-origin isolation can make an active sign-in window report itself closed.
      const connection = await status(poll.signal);
      if (poll.signal.aborted) break;
      if (connection.connected) {
        attemptId = undefined;
        return;
      }
      if (connection.signInError) throw new ChatGPTError(connection.signInError);
      await new Promise(resolve => setTimeout(resolve, 750));
    }
  } catch (error) {
    if (!poll.signal.aborted) throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    window.removeEventListener('pagehide', stop);
    stop();
  }
  throw new ChatGPTError(timedOut ? 'SIGN_IN_TIMED_OUT' : 'SIGN_IN_CANCELLED');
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
