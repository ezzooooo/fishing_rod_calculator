import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, quote } from './transfer-fixture';
import { stage, decodeExport, activate, fingerprint } from '../scripts/firestore-transfer';
import { openDb, readSnapshot, writeChange } from '../src/backend/database';
import { normalizeQuoteRecord, normalizeFishingRod } from '../src/lib/domain';
import { QuoteConflictError } from '../src/lib/repository';
import type { RecordRow, Snapshot } from '../src/lib/helper-contract';

const url = new URL(process.env.TEST_HELPER_DB ?? 'https://missing.invalid');
if (
  url.hostname !== '127.0.0.1' ||
  !/^postgres(ql)?:$/u.test(url.protocol) ||
  url.search ||
  !/^\/fj_switch_\d+_audit$/u.test(url.pathname)
) {
  throw Error('Use a disposable local fj_switch_*_audit database, with only the helper schema installed.');
}

test('locked one-time import, live repository, rollback guards and concurrent staff', async () => {
  const db = openDb(url.href),
    other = openDb(url.href);
  try {
    await db`truncate helper_documents, helper_state, helper_receipts`;
    const seed = decodeExport(fixture());
    const hash = await stage(db, seed);
    assert.equal(hash, fingerprint(seed));
    assert.equal(await stage(db, [...seed].reverse()), hash);
    await assert.rejects(stage(db, seed.slice(1)), /덮어쓰지/);
    await assert.rejects(
      writeChange(db, 'staff', { action: 'createQuote', args: [quote], requestId: crypto.randomUUID() }),
      /전환/,
    );
    await assert.rejects(activate(db, 'wrong'), /검증/);
    await activate(db, hash);
    await assert.rejects(stage(db, seed), /덮어쓰지/);
    assert.deepEqual(await readSnapshot(db, 'catalog', 1), { revision: 1 });
    const site = await readSnapshot(db, 'catalog', 0, true);
    assert(!('rows' in site));
    assert(!JSON.stringify(site).includes('고객'));
    await assert.rejects(readSnapshot(db, 'quotes', 0, true), /허용/);
    const snapshot = async (key: string) => (await readSnapshot(db, key, 0)) as Snapshot;
    const getQuote = async () => {
      const current = (await snapshot('quote:q1')).rows![0];
      return normalizeQuoteRecord(current.data, current.id);
    };
    const original = await getQuote();
    const same = {
      action: 'createQuote' as const,
      args: [quote] as [typeof quote],
      requestId: crypto.randomUUID(),
    };
    const saved = await Promise.all([writeChange(db, 'a', same), writeChange(other, 'a', same)]);
    assert.equal(saved[0].value, saved[1].value);
    assert.equal((await snapshot('quotes')).rows?.length, 2);
    await assert.rejects(writeChange(db, 'b', same), /중복/);
    const edits = await Promise.allSettled(
      [db, other].map((conn, i) =>
        writeChange(conn, 'actor' + i, {
          action: 'updateQuote',
          args: [{ ...original, title: '편집' + i }],
          requestId: crypto.randomUUID(),
        }),
      ),
    );
    assert.equal(edits.filter((r) => r.status === 'fulfilled').length, 1);
    assert(edits.find((r) => r.status === 'rejected')?.reason instanceof QuoteConflictError);
    const after = await getQuote();
    assert.equal(after.revision, 1);
    assert.equal(after.createdBy, 'owner');
    await writeChange(db, 'staff', {
      action: 'updatePurchaseOutcome',
      args: [
        after,
        {
          status: 'completed',
          quantities: [2],
          actualAmount: 155000,
          purchasedOn: '2026-10-02',
          reason: '',
          note: '완료',
        },
      ],
      requestId: crypto.randomUUID(),
    });
    const outcome = (await getQuote()).purchaseOutcome!;
    assert.equal(outcome.updatedBy, 'staff');
    assert.equal(outcome.actualAmount, 155000);
    assert.equal(outcome.quotedItems[0].finalUnitPrice, 77000);
    const r = (await snapshot('catalog')).rows!.find((row) => row.id === 'r1')!;
    const rod = normalizeFishingRod(r.data, r.id);
    await writeChange(db, 'a', {
      action: 'saveRod',
      expected: 1,
      args: [{ ...rod, usedLengthPrices: { 34: 130000 } }],
      requestId: crypto.randomUUID(),
    });
    assert.equal((await getQuote()).items[0].finalUnitPrice, 77000);
    assert.equal((await snapshot('catalog')).revision, 2);
    await assert.rejects(
      writeChange(db, 'b', { action: 'saveRod', expected: 1, args: [rod], requestId: crypto.randomUUID() }),
      /다른 직원/,
    );
    // The listener has the latest revision, but the user started editing the old price.
    await assert.rejects(
      writeChange(db, 'b', {
        action: 'saveRod',
        expected: 2,
        args: [rod, { updatedAt: rod.updatedAt }],
        requestId: crypto.randomUUID(),
      }),
      /다른 직원/,
    );
    await assert.rejects(
      writeChange(db, 'b', {
        action: 'saveRod',
        expected: 2,
        args: [rod, null],
        requestId: crypto.randomUUID(),
      }),
      /다른 직원/,
    );
    const before = await snapshot('equipment');
    await writeChange(db, 'b', {
      action: 'createBrand',
      args: ['연습브랜드'],
      requestId: crypto.randomUUID(),
    });
    assert.equal((await snapshot('equipment')).revision, before.revision + 1);
    await writeChange(db, 'a', {
      action: 'importRods',
      args: [[{ brand: '천류', name: '설화수 골드', lengths: [34, 36], usedPrices: { 34: 1, 36: 50000 } }]],
      requestId: crypto.randomUUID(),
    });
    const next = (await snapshot('catalog')).rows!.find((row) => row.id === 'r1')!;
    assert.equal(normalizeFishingRod(next.data, next.id).usedLengthPrices[34], 130000);
    assert.equal(normalizeFishingRod(next.data, next.id).usedLengthPrices[36], 50000);
    await assert.rejects(
      writeChange(db, 'b', {
        action: 'deleteQuote',
        args: ['q1'],
        expected: 1,
        requestId: crypto.randomUUID(),
      }),
      QuoteConflictError,
    );
    assert.equal(
      (await db<RecordRow[]>`select * from helper_documents where kind='equipment_products'`)[0].data
        .purchasePrice,
      null,
    );
    assert.equal((await db`select count(*) from helper_receipts`)[0].count, '6');
  } finally {
    await Promise.all([db.end(), other.end()]);
  }
});
