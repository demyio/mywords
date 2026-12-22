import { setTimeout } from 'node:timers/promises';
import {
  beginAuthorization, exchangeAuthorization, refreshAuthorization, revokeAuthorization, secret, stateMatches,
} from '../../experiments/chatgpt-translation/protocol.mjs';
import { translationOptions } from './translation.mjs';

const terminalRefreshErrors = new Set([
  'invalid_grant', 'invalid_client', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused', 'plan_grant_removed',
]);

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const signInRequired = () => new ApiError(401, 'SIGN_IN_REQUIRED');
const authorizationRejected = (error) => error.status === 401 || error.code === 'subscription_sharing_invalid_user';

export async function chatgptConnection(store, origin, fetcher = fetch) {
  let session = await store.load();
  let pending;
  let successfulAttempt;
  let signInError;
  let operations = Promise.resolve();
  let connection = new AbortController();

  function serialize(operation) {
    const result = operations.then(operation);
    operations = result.catch(() => {});
    return result;
  }

  async function save(next) {
    await store.save(next);
    session = next;
  }

  async function forgetCredentials({ keepRegistration = true } = {}) {
    connection.abort();
    connection = new AbortController();
    successfulAttempt = undefined;
    const next = { hostId: session.hostId, registration: keepRegistration ? session.registration : undefined };
    session = next;
    await store.save(next);
  }

  function currentAttempt() {
    return pending && !pending.signal.aborted ? pending : undefined;
  }

  function invalidateAttempt(attempt) {
    if (!attempt) return;
    attempt.controller.abort();
    if (pending === attempt) pending = undefined;
  }

  async function endSession(keepRegistration) {
    connection.abort();
    let revoked = false;
    try {
      if (!session.credentials) return;
      for (const delay of [0, 500, 1000]) {
        if (delay) await setTimeout(delay);
        try {
          await revokeAuthorization(session, fetcher);
          revoked = true;
          break;
        } catch (error) {
          if (error.status && error.status < 500) break;
        }
      }
    } finally {
      await forgetCredentials({ keepRegistration });
    }
    if (!revoked) throw new ApiError(502, 'REVOCATION_UNCONFIRMED');
  }

  async function credentials(previousToken) {
    return serialize(async () => {
      if (!session.credentials) throw signInRequired();
      if (session.credentials.accessToken !== previousToken && session.credentials.expiresAt > Date.now() + 60_000) {
        return { token: session.credentials.accessToken, signal: connection.signal };
      }
      try {
        await save({ ...session, credentials: await refreshAuthorization(session, fetcher) });
      } catch (error) {
        if (!terminalRefreshErrors.has(error.code)) throw new ApiError(503, 'SERVICE_UNAVAILABLE');
        await forgetCredentials();
        throw signInRequired();
      }
      return { token: session.credentials.accessToken, signal: connection.signal };
    });
  }

  return {
    status() {
      const connected = Boolean(session.credentials);
      return {
        connected,
        ...(!connected && session.registration ? { hasRegistration: true } : {}),
        ...(signInError ? { signInError } : {}),
      };
    },
    async begin() {
      invalidateAttempt(pending);
      return serialize(async () => {
        if (session.credentials) throw new ApiError(409, 'ALREADY_CONNECTED');
        await save(session);
        signInError = undefined;
        invalidateAttempt(pending);
        const controller = new AbortController();
        pending = {
          ...beginAuthorization(origin + '/auth/callback', session.hostId, session.registration, {
            promptConsent: session.needsConsent,
          }),
          id: secret(),
          startKey: secret(),
          controller,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)]),
        };
        return { url: origin + '/auth/start/' + pending.startKey, attemptId: pending.id };
      });
    },
    async cancel(attemptId) {
      if (pending?.id === attemptId) invalidateAttempt(pending);
      return serialize(async () => {
        if (successfulAttempt === attemptId) await endSession(true);
      });
    },
    start(key) {
      const attempt = currentAttempt();
      if (attempt?.startKey !== key) return;
      attempt.startKey = undefined;
      return attempt.url.href;
    },
    async complete(params) {
      const attempt = currentAttempt();
      if (!attempt || attempt.startKey || attempt.exchanging || !stateMatches(params, attempt.state)) return 'invalid';
      attempt.exchanging = true;
      const isCurrent = () => currentAttempt() === attempt;
      return serialize(async () => {
        if (!isCurrent()) return 'invalid';
        let next;
        try {
          const { registration, credentials } = await exchangeAuthorization(params, attempt, (url, init) => fetcher(url, {
            ...init,
            signal: AbortSignal.any([init.signal, attempt.signal]),
          }));
          next = { hostId: session.hostId, registration, credentials, needsConsent: !credentials };
          if (!isCurrent()) return 'invalid';
          await store.save(next, isCurrent);
          if (!isCurrent()) {
            await store.save(session);
            return 'invalid';
          }
          session = next;
          if (!credentials) throw new Error('ChatGPT did not grant renewable plan credentials.');
          successfulAttempt = attempt.id;
          return 'connected';
        } catch {
          if (!isCurrent()) return 'invalid';
          signInError = 'SIGN_IN_FAILED';
          return 'failed';
        } finally {
          const canceled = attempt.signal.aborted;
          if (pending === attempt) pending = undefined;
          if (next?.credentials && (canceled || successfulAttempt !== attempt.id)) {
            // The exchange can finish before cancellation or a local storage failure.
            await revokeAuthorization(next, fetcher).catch(() => {});
          }
        }
      });
    },
    async translate(english) {
      let access = await credentials();
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const options = await translationOptions(access.token, english, (url, init) => fetcher(url, {
            ...init,
            signal: AbortSignal.any([init.signal, access.signal]),
          }));
          if (access.signal.aborted) throw signInRequired();
          if (!options.length) throw new ApiError(400, 'INVALID_INPUT');
          return options;
        } catch (error) {
          if (access.signal.aborted) throw signInRequired();
          if (error instanceof ApiError) throw error;
          if (error.code === 'model_not_found') throw new ApiError(503, 'MODEL_UNAVAILABLE');
          if (error.status === 429 || ['rate_limit_exceeded', 'subscription_sharing_usage_limit_exceeded'].includes(error.code)) {
            throw new ApiError(429, 'USAGE_LIMIT');
          }
          if (attempt === 0 && authorizationRejected(error)) access = await credentials(access.token);
          else throw new ApiError(502, 'TRANSLATION_UNAVAILABLE');
        }
      }
    },
    async disconnect() {
      invalidateAttempt(pending);
      return serialize(async () => {
        signInError = undefined;
        if (session.credentials || session.registration) await endSession(false);
      });
    },
  };
}
