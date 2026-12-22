import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planGranted, validClientId } from '../../experiments/chatgpt-translation/protocol.mjs';

function checkOwnership(info, permissions) {
  if ((info.mode & 0o777) !== permissions || info.uid !== process.getuid()) {
    throw new Error('Insecure local ChatGPT credentials.');
  }
}

function validateSession(session) {
  const { hostId, registration, credentials } = session;
  if (typeof hostId !== 'string' || !/^urn:uuid:[a-f0-9-]{36}$/.test(hostId)) throw new Error('Invalid host ID.');
  if (registration && (!validClientId(registration.clientId) || typeof registration.subject !== 'string'
    || !registration.subject.trim())) throw new Error('Invalid saved ChatGPT registration.');
  if (credentials && (!registration || !planGranted(credentials.scopes)
    || typeof credentials.accessToken !== 'string' || !/^[A-Za-z0-9_.~+\/-]+=*$/.test(credentials.accessToken)
    || typeof credentials.refreshToken !== 'string' || !credentials.refreshToken
    || typeof credentials.idToken !== 'string' || !credentials.idToken
    || !Number.isFinite(credentials.expiresAt))) throw new Error('Invalid saved ChatGPT session.');
  return session;
}

export function credentialStore(directory) {
  const path = join(directory, 'session.json');
  async function checkDirectory() {
    const info = await lstat(directory);
    if (!info.isDirectory() || await realpath(directory) !== directory) {
      throw new Error('Invalid local ChatGPT credential directory.');
    }
    checkOwnership(info, 0o700);
  }
  return {
    async load() {
      try {
        await checkDirectory();
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > 262_144) throw new Error('Invalid local ChatGPT credential file.');
          checkOwnership(info, 0o600);
          return validateSession(JSON.parse(await handle.readFile('utf8')));
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return { hostId: 'urn:uuid:' + randomUUID() };
      }
    },
    async save(session, canCommit = () => true) {
      validateSession(session);
      await mkdir(directory, { mode: 0o700, recursive: true });
      await checkDirectory();
      const temporary = join(directory, '.' + randomUUID() + '.tmp');
      try {
        await writeFile(temporary, JSON.stringify(session) + '\n', { mode: 0o600, flag: 'wx' });
        if (canCommit()) await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}
