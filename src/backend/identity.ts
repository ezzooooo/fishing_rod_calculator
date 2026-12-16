import { importX509, jwtVerify } from 'jose';
import { RequestError } from '../lib/helper-contract';

const project = 'frc-staff-juwon-20260226';
const certsUrl = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let certs: { keys: Record<string, string>; until: number; read: number } | undefined;
const denied = () => new RequestError('로그인을 다시 확인해주세요.', 401);
const temporarilyUnavailable = () =>
  new RequestError('직원 권한을 확인하지 못했습니다. 잠시 후 다시 시도해주세요.', 503);

async function signingKey(kid: string) {
  const now = Date.now();
  if (!certs || certs.until <= now || (!Object.hasOwn(certs.keys, kid) && now - certs.read > 60000)) {
    const response = await fetch(certsUrl, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw temporarilyUnavailable();
    const seconds = Number(response.headers.get('cache-control')?.match(/max-age=(\d+)/i)?.[1] ?? 120);
    certs = {
      keys: (await response.json()) as Record<string, string>,
      until: now + seconds * 1000,
      read: now,
    };
  }
  if (!Object.hasOwn(certs.keys, kid)) throw denied();
  return importX509(certs.keys[kid], 'RS256');
}

export async function staffIdentity(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i)?.[1];
  if (!token || token.length > 8192) throw denied();
  const { payload } = await jwtVerify(
    token,
    (header) => {
      if (!header.kid || header.alg !== 'RS256') throw denied();
      return signingKey(header.kid);
    },
    {
      issuer: `https://securetoken.google.com/${project}`,
      audience: project,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'auth_time', 'iat', 'exp'],
      maxTokenAge: 3600,
      clockTolerance: 5,
    },
  ).catch((error) => {
    throw error instanceof RequestError ? error : denied();
  });
  const uid = payload.sub;
  if (
    !uid ||
    uid.length > 128 ||
    uid.includes('/') ||
    uid === '.' ||
    uid === '..' ||
    typeof payload.auth_time !== 'number' ||
    payload.auth_time > Date.now() / 1000 + 5
  )
    throw denied();

  // The caller's token is used only to read their own staff document. Recheck on every
  // request, including while a browser still holds a token after staff access ends.
  const name = `projects/${project}/databases/(default)/documents/staff/${encodeURIComponent(uid)}`;
  const response = await fetch(`https://firestore.googleapis.com/v1/${name}?mask.fieldPaths=enabled`, {
    headers: { Authorization: `Bearer ${token}` },
    // Workers accept only manual/follow. Never forward an ID token to a
    // redirect target. A 3xx response is rejected by the status check below.
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(6500),
  }).catch(() => {
    throw temporarilyUnavailable();
  });
  if (response.status === 401) throw denied();
  if (!response.ok && ![403, 404].includes(response.status)) throw temporarilyUnavailable();
  if (
    !response.ok ||
    ((await response.json()) as { fields?: { enabled?: { booleanValue?: boolean } } }).fields?.enabled
      ?.booleanValue !== true
  )
    throw new RequestError('사용 권한이 없는 직원입니다.', 403);
  return uid;
}
