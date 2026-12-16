import { RequestError, topicOf } from '../lib/helper-contract';
import { QuoteConflictError } from '../lib/repository';
import { openDb, readSnapshot, writeChange, type Write } from './database';
import { staffIdentity } from './identity';
export { HelperUpdates } from './updates';

interface Endpoint {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}
type Env = { HYPERDRIVE: { connectionString: string }; CHANGES: { getByName(name: string): Endpoint } };
type Context = { waitUntil(work: Promise<unknown>): void };
const origins = new Set(['https://helper.fishjoongo.com', 'https://fishjoongo-helper.pages.dev']);
const siteOrigins = new Set(['https://fishjoongo.com', 'https://www.fishjoongo.com']);
const maxBytes = 5 * 1024 * 1024;
async function body(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    throw new RequestError('JSON 요청이 필요합니다.', 415);
  if (Number(request.headers.get('content-length')) > maxBytes)
    throw new RequestError('요청 용량을 줄여주세요.', 413);
  const text = await request.text();
  if (text.length > maxBytes) throw new RequestError('요청 용량을 줄여주세요.', 413);
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {}
  throw new RequestError('잘못된 요청입니다.');
}

// /internal/catalog can only be reached through a private service binding. The public
// gateway does not forward this path and authorizes staff in the sales site separately.
export async function serve(request: Request, env: Env, ctx: Context, identify = staffIdentity) {
  const url = new URL(request.url);
  const path = url.pathname;
  const origin = request.headers.get('origin') ?? '';
  const internal = path === '/internal/catalog' && url.hostname === 'private';
  const live = path === '/api/helper/live';
  if (!internal && !origins.has(origin) && !(live && siteOrigins.has(origin)))
    return new Response(null, { status: 403 });
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
  });
  if (!internal) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    headers.set('Access-Control-Max-Age', '600');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  }
  const send = (value: unknown, status = 200) => Response.json(value, { status, headers });
  const hub = () => env.CHANGES.getByName('inventory');
  const ticket = async (audience: string) => {
    const r = await hub().fetch('https://private/ticket?for=' + audience, { method: 'POST' });
    if (!r.ok) throw new RequestError('실시간 연결을 다시 확인해주세요.', 503);
    return r.json();
  };
  try {
    if (live) return await hub().fetch(request);
    if (request.method !== 'POST') return send({ message: '잘못된 요청입니다.' }, 405);
    if (!internal && !['/api/helper/ticket', '/api/helper/read', '/api/helper/write'].includes(path))
      return send({}, 404);
    const uid = internal ? '' : await identify(request);
    const input = await body(request);
    if (path === '/api/helper/ticket' || (internal && input.ticket === true))
      return send(await ticket(internal ? 'site' : 'staff'));
    const sql = openDb(env.HYPERDRIVE.connectionString);
    try {
      if (internal || path === '/api/helper/read') {
        const key = internal ? 'catalog' : input.key;
        if (typeof key !== 'string' || !/^(catalog|equipment|quotes|quote:[^/\x00-\x1F]{1,1500})$/u.test(key))
          throw new RequestError('목록을 확인해주세요.');
        topicOf(key);
        return send(await readSnapshot(sql, key, Number(input.since) || 0, internal));
      }
      const result = await writeChange(sql, uid, input as Write);
      if (result.notify.length) {
        // A committed save is successful even if realtime delivery is briefly unavailable.
        try {
          const r = await hub().fetch('https://private/notify', {
            method: 'POST',
            body: JSON.stringify(result.notify),
          });
          if (!r.ok) console.warn('Helper notification delayed');
        } catch {
          console.warn('Helper notification delayed');
        }
      }
      return send(result);
    } finally {
      ctx.waitUntil(sql.end({ timeout: 1 }));
    }
  } catch (error) {
    if (error instanceof QuoteConflictError)
      return send({ code: 'quote-conflict', message: error.message }, 409);
    if (error instanceof RequestError) return send({ message: error.message }, error.status);
    console.error('Helper request failed', error instanceof Error ? error.name : 'unknown');
    return send({ message: '저장 결과를 확인할 수 없습니다. 최신 목록을 확인해주세요.' }, 503);
  }
}
const worker = { fetch: (request: Request, env: Env, ctx: Context) => serve(request, env, ctx) };
export default worker;
