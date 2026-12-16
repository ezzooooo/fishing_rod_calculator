import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { webEnvironment } from './web_env.mjs';

const env = webEnvironment();
if (!env.NEXT_PUBLIC_FIREBASE_API_KEY || env.NEXT_PUBLIC_DEMO_MODE === 'true')
  throw Error('운영 설정을 확인해주세요.');
const root = 'out';
const hash = createHash('sha256');
let hasLiveApi = false,
  configured = false;
for (const path of readdirSync(root, { recursive: true }).sort()) {
  const stat = lstatSync(join(root, path));
  if (stat.isDirectory()) continue;
  if (!stat.isFile()) throw Error('일반 파일로만 배포할 수 있습니다.');
  const data = readFileSync(join(root, path));
  if (path.endsWith('.js')) {
    if (data.includes('https://fishjoongo.com/api/helper/')) hasLiveApi = true;
    if (data.includes(env.NEXT_PUBLIC_FIREBASE_API_KEY)) configured = true;
    if (data.includes('http://127.0.0.1:3181') || data.includes('Bearer local-only'))
      throw Error('연습용 설정이 포함되었습니다.');
  }
  hash.update(JSON.stringify([path, createHash('sha256').update(data).digest('hex')]));
}
if (!hasLiveApi || !configured) throw Error('헬퍼 연결 설정을 확인해주세요.');
const digest = hash.digest('hex');
if (process.argv[2] && process.argv[2] !== digest) throw Error('검증한 헬퍼 파일이 변경되었습니다.');
console.log(digest);
