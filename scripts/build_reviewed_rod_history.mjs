// Builds src/lib/data/reviewed-rod-price-history.json: for each rod of the current reviewed list and each
// length, every 신품가 an earlier committed version of the list shipped that differs from the current
// value. The 가격 정정 step only replaces a stored 신품가 that appears here.
// Usage: npm run build:reviewed-history  (deterministic; running it twice writes the same bytes)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listPath = 'src/lib/data/reviewed-rods.json';
const historyPath = 'src/lib/data/reviewed-rod-price-history.json';

// Same identity as reviewedRodKey / brandKey in src/lib (brand + name, NFKC, lower case, no spaces).
const normalize = value => String(value).normalize('NFKC').toLocaleLowerCase('ko').replace(/\s+/gu, '');
const rodKey = (brand, name) => `${normalize(brand)}\u0000${normalize(name)}`;
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

const current = JSON.parse(readFileSync(join(root, listPath), 'utf8'));
if (!Array.isArray(current)) throw new Error(`${listPath} must be an array`);
const currentByKey = new Map(current.map(entry => [rodKey(entry.brand, entry.name), entry]));

// Every commit that touched the list, HEAD included; the result does not depend on their order.
const commits = git(['log', '--format=%H', '--', listPath]).split('\n').filter(Boolean);
const collected = new Map();
for (const commit of commits) {
  let list;
  try { list = JSON.parse(git(['show', `${commit}:${listPath}`])); } catch (error) { throw new Error(`Cannot read ${listPath} at ${commit}: ${error.message}`); }
  if (!Array.isArray(list)) continue;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || typeof entry.brand !== 'string' || typeof entry.name !== 'string') continue;
    const key = rodKey(entry.brand, entry.name);
    const now = currentByKey.get(key);
    if (!now) continue;
    for (const [length, price] of Object.entries(entry.newPrices ?? {})) {
      if (!/^[1-9]\d*$/.test(length) || Number(length) > 200 || !positive(price)) continue;
      if (now.newPrices?.[length] === price) continue;
      if (!collected.has(key)) collected.set(key, new Map());
      const cells = collected.get(key);
      if (!cells.has(length)) cells.set(length, new Set());
      cells.get(length).add(price);
    }
  }
}

// Ordered like the current list; lengths and prices ascending.
const history = current.flatMap(entry => {
  const cells = collected.get(rodKey(entry.brand, entry.name));
  if (!cells) return [];
  const newPrices = Object.fromEntries([...cells.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([length, prices]) => [length, [...prices].sort((a, b) => a - b)]));
  return [{ brand: entry.brand, name: entry.name, newPrices }];
});
const text = `${JSON.stringify(history, null, 1)}\n`;
writeFileSync(join(root, historyPath), text);
const cellCount = history.reduce((total, entry) => total + Object.keys(entry.newPrices).length, 0);
console.log(`${historyPath}: ${history.length} rods, ${cellCount} cells from ${commits.length} commits`);
