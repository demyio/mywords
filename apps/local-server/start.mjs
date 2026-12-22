import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialStore } from './credential-store.mjs';
import { startLocalServer } from './server.mjs';

function port(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1024 || number > 65535) throw new Error('Invalid port.');
  return number;
}

async function main() {
  const webPort = port(process.env.PORT ?? '4200');
  const chatgptPort = port(process.env.MYWORDS_CHATGPT_PORT ?? '4319');
  if (webPort === chatgptPort) throw new Error('MyWords web and ChatGPT ports must differ.');
  const settingsName = chatgptPort === 4319 ? 'mywords-chatgpt' : 'mywords-chatgpt-' + chatgptPort;
  const store = credentialStore(join(homedir(), '.config', settingsName));
  const server = await startLocalServer({ port: chatgptPort, webPort, store });

  const angular = spawn(process.execPath, [
    fileURLToPath(new URL('../../node_modules/@angular/cli/bin/ng.js', import.meta.url)),
    'serve', '--host', '127.0.0.1', '--port', String(webPort),
  ], { cwd: fileURLToPath(new URL('../mobile/', import.meta.url)), stdio: 'inherit' });

  function stop(signal) {
    server.close();
    server.closeAllConnections();
    angular.kill(signal);
  }
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
  angular.once('error', () => {
    console.error('Could not launch Angular.');
    process.exitCode = 1;
    server.close();
  });
  angular.once('exit', (status, signal) => {
    server.close();
    server.closeAllConnections();
    process.exitCode = status ?? (signal === 'SIGINT' ? 130 : 143);
  });
}

main().catch((error) => {
  console.error(error.code === 'EADDRINUSE' ? 'MyWords ChatGPT port is already in use.'
    : 'Could not start MyWords. Check the local port settings.');
  process.exitCode = 1;
});
