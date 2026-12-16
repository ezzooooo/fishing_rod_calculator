import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { staffIdentity } from '../src/backend/identity';
import { serve } from '../src/backend/worker';
import { project } from '../scripts/firestore-transfer';

// A disposable certificate exercises the same verification as an ID token. No
// service account, Firebase account or network access is needed by this test.
test('a signed token cannot bypass revoked staff permission, the expected project, or expiry', async (t) => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certificate = execFileSync(
    'openssl',
    ['req', '-new', '-x509', '-key', '/dev/stdin', '-days', '1', '-subj', '/CN=localhost'],
    {
      input: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      encoding: 'utf8',
    },
  );
  const now = Math.floor(Date.now() / 1000);
  const subject = 'fake-staff-uid';
  const base = {
    sub: subject,
    auth_time: now - 2000,
    iat: now - 3,
    exp: now + 3400,
    iss: 'https://securetoken.google.com/' + project,
    aud: project,
  };
  const encoded = (object: object) => Buffer.from(JSON.stringify(object)).toString('base64url');
  function request(changes: object = {}) {
    const body = encoded({ kid: 'test', alg: 'RS256' }) + '.' + encoded({ ...base, ...changes });
    const proof = sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
    return new Request('https://example.test/', {
      headers: { Authorization: 'Bearer ' + body + '.' + proof },
    });
  }
  let allowed = true,
    staffReads = 0;
  const original = request();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('https://www.googleapis.com/robot/')) return Response.json({ test: certificate });
    assert.equal(
      url,
      'https://firestore.googleapis.com/v1/projects/' +
        project +
        '/databases/(default)/documents/staff/' +
        subject +
        '?mask.fieldPaths=enabled',
    );
    assert.equal(new Headers(init.headers).get('Authorization'), original.headers.get('Authorization'));
    assert.equal(init.redirect, 'manual');
    staffReads++;
    if (staffReads === 3) return Response.redirect('https://example.test/', 307);
    return Response.json({ fields: { enabled: { booleanValue: allowed } } });
  });
  assert.equal(await staffIdentity(original), subject);
  allowed = false;
  await assert.rejects(staffIdentity(original), { status: 403 });
  await assert.rejects(staffIdentity(original), { status: 503 });
  for (const change of [
    { aud: 'other-project' },
    { iss: 'https://example.test' },
    { sub: 'else/other' },
    { auth_time: now + 120 },
    { exp: now - 50 },
  ]) {
    await assert.rejects(staffIdentity(request(change)), { status: 401 });
  }
  assert.equal(staffReads, 3);
});

test('only the sales service binding can use the internal catalog path', async () => {
  const env = {} as Parameters<typeof serve>[1];
  for (const host of ['fishjoongo.com', 'helper.fishjoongo.com', 'example.test']) {
    const req = new Request('https://' + host + '/internal/catalog', {
      method: 'POST',
      headers: { Origin: 'https://helper.fishjoongo.com' },
    });
    const response = await serve(req, env, { waitUntil() {} });
    assert.equal(response.status, 404);
  }
});
