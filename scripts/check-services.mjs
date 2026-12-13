import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';

const root = fileURLToPath(new URL('../', import.meta.url));
if (existsSync(resolve(root, '.env')))
  process.loadEnvFile(resolve(root, '.env'));
const enabled = (key) => process.env[key] === 'true';

async function scanner() {
  const host = process.env.CLAMAV_HOST ?? '127.0.0.1';
  const port = Number(process.env.CLAMAV_PORT ?? 3310);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return 'invalid-port';
  return new Promise((resolveResult) => {
    let reply = '';
    let finished = false;
    const socket = createConnection({ host, port });
    const timer = setTimeout(() => finish('unavailable-or-timeout'), 3000);
    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.destroy();
      resolveResult(result);
    }
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (chunk) => {
      reply += chunk.toString('utf8');
      if (reply.length > 64) return finish('unexpected-reply');
      if (/[\0\n]/.test(reply))
        finish(
          reply.replace(/[\0\r\n]/g, '') === 'PONG'
            ? 'reachable-pong'
            : 'unexpected-reply',
        );
    });
    socket.on('error', () => finish('unavailable-or-timeout'));
    socket.on('end', () =>
      finish(reply.trim() === 'PONG' ? 'reachable-pong' : 'incomplete-reply'),
    );
  });
}

function firebase() {
  const credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  let credentials = 'missing';
  if (credentialPath) {
    try {
      const value = JSON.parse(
        readFileSync(resolve(root, credentialPath), 'utf8'),
      );
      credentials =
        value.type === 'service_account' &&
        typeof value.client_email === 'string' &&
        typeof value.private_key === 'string' &&
        value.private_key.includes('PRIVATE KEY')
          ? 'service-account-fields-present'
          : 'invalid-service-account';
    } catch {
      credentials = 'unreadable-or-invalid-json';
    }
  }
  return {
    enabled: enabled('FIREBASE_PUSH_ENABLED'),
    projectConfigured: Boolean(process.env.FIREBASE_PROJECT_ID),
    credentials,
    delivery: 'not-tested-requires-real-mobile-device',
  };
}

// Read-only: no messages, object uploads, policy edits or configuration changes.
const result = {
  clamav: await scanner(),
  firebase: firebase(),
  privateStorage: {
    projectsEnabled: enabled('PROJECT_FILES_PRIVATE'),
    chatEnabled: enabled('CHAT_FILES_PRIVATE'),
    moderationEnabled: enabled('MODERATION_FILES_PRIVATE'),
    privacy: 'not-verified-flags-do-not-prove-S3-policy',
  },
};
console.log(JSON.stringify(result, null, 2));
const firebaseReady =
  !result.firebase.enabled ||
  (result.firebase.projectConfigured &&
    result.firebase.credentials === 'service-account-fields-present');
// Scanner readiness does not assert malware signature freshness or S3 privacy.
if (result.clamav !== 'reachable-pong' || !firebaseReady) process.exitCode = 1;
