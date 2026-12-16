import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeExport, exportCollections, fingerprint } from '../scripts/firestore-transfer';
import { saleCatalog } from '../src/backend/database';
import { Changes, planChange } from '../src/backend/commands';
import { fixture, row } from './transfer-fixture';
import { collections } from '../src/lib/helper-contract';
import { normalizeQuoteRecord } from '../src/lib/domain';
import { QuoteConflictError } from '../src/lib/repository';
import { serve } from '../src/backend/worker';

test('all source pages share the Firebase server read time and staff never leaves Firebase', async () => {
  const source = fixture();
  const paths: string[] = [];
  const exported = await exportCollections(async <T>(path: string) => {
    paths.push(path);
    if (path.endsWith(':batchGet')) return [{ readTime: source.readTime }] as T;
    const url = new URL(path);
    assert.equal(url.searchParams.get('readTime'), source.readTime);
    const kind = collections.find((kind) => path.includes('/' + kind + '?'))!;
    const docs = source.documents[kind];
    if (kind === 'brands' && !url.searchParams.has('pageToken'))
      return { documents: docs.slice(0, 1), nextPageToken: 'next' } as T;
    return { documents: kind === 'brands' ? docs.slice(1) : docs } as T;
  });
  assert.equal(paths.length, 7);
  assert(!paths.some((p) => p.includes('/staff/')));
  assert.deepEqual(exported, source);
  const rows = decodeExport(source);
  assert.equal(rows.length, 6);
  assert.equal(fingerprint(rows), fingerprint([...rows].reverse()));
  const [model] = saleCatalog(rows);
  assert.equal(model.brand, '천류');
  assert.deepEqual(model.usedPrices, { '30': 90000, '34': 110000 });
  assert.deepEqual(model.lengths, [30, 34, 44]);
  assert(!JSON.stringify(model).includes('연습용 고객'));
  assert(!JSON.stringify(model).includes('290000'));
  assert.equal(row(rows, 'r1').data.custom, null);
  assert.equal(row(rows, 'p1').data.purchasePrice, null);
  const stored = normalizeQuoteRecord(row(rows, 'q1').data, 'q1');
  assert.equal(stored.createdAt, '2026-10-01T03:00:00.000Z');
  assert.equal(stored.items[0].finalUnitPrice, 77000);
});

test('stops instead of losing unsupported fields, precision, duplicate IDs or unlisted collections', () => {
  let source = fixture();
  source.documents.brands.push(source.documents.brands[0]);
  assert.throws(() => decodeExport(source), /중복/);
  source = fixture();
  source.documents.brands[0].fields!.bad = { integerValue: '9007199254740992' };
  assert.throws(() => decodeExport(source), /손실/);
  source = fixture();
  Object.assign(source.documents, { staff: [] });
  assert.throws(() => decodeExport(source));
});

test('prevent stale quote updates, actor spoofing and non-admin replacement', () => {
  const tx = new Changes(decodeExport(fixture()));
  const original = normalizeQuoteRecord(row(tx.rows, 'q1').data, 'q1');
  const now = new Date().toISOString();
  assert.throws(
    () => planChange(tx, { action: 'updateQuote', args: [{ ...original, revision: 3 }] }, 'writer', now),
    QuoteConflictError,
  );
  assert.throws(() => planChange(tx, { action: 'replaceRods', args: [[]] }, 'writer', now), /관리자/);
  planChange(
    tx,
    { action: 'updateQuote', args: [{ ...original, title: '변경', createdBy: 'other', createdAt: now }] },
    'writer',
    now,
  );
  assert.equal(tx.edits[0].data?.createdBy, 'owner');
  assert.equal(tx.edits[0].data?.createdAt, original.createdAt);
  assert.equal(tx.edits[0].data?.revision, 1);
});
test('untrusted browser, no session, invalid token cannot reach the database', async () => {
  const env = {} as Parameters<typeof serve>[1];
  for (const [origin, authorization, status] of [
    ['https://example.test', '', 403],
    ['https://helper.fishjoongo.com', '', 401],
    ['https://helper.fishjoongo.com', 'Bearer wrong.token.value', 401],
  ] as const) {
    const res = await serve(
      new Request('https://fishjoongo.com/api/helper/read', {
        method: 'POST',
        headers: { origin, authorization },
      }),
      env,
      { waitUntil() {} },
    );
    assert.equal(res.status, status);
    if (status === 403) assert(!res.headers.has('access-control-allow-origin'));
  }
});
