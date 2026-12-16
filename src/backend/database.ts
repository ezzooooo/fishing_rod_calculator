import postgres from 'postgres';
import { availableLengths, normalizeBrand, normalizeFishingRod, priceForLength } from '../lib/domain';
import { resolveBrandId } from '../lib/brands';
import { documentId, QuoteConflictError } from '../lib/repository';
import {
  actionTopics,
  topicOf,
  RequestError,
  type Operation,
  type Topic,
  type RecordRow,
} from '../lib/helper-contract';
import { Changes, planChange } from './commands';

type State = { phase: 'staged' | 'live' | 'paused'; catalog: number; equipment: number; quotes: number };
type Tx = postgres.TransactionSql;
export function openDb(url: string) {
  // The URL comes from the private service binding, never from an HTTP request.
  return postgres(url, { prepare: false, fetch_types: false, max: 1, connect_timeout: 8, idle_timeout: 3 });
}
export type Connection = ReturnType<typeof openDb>;
const unavailable = () => new RequestError('데이터 전환 중입니다. 잠시 후 다시 열어주세요.', 503);
const keysByTopic = {
  catalog: ['brands', 'fishing_rods'],
  equipment: ['brands', 'equipment_categories', 'equipment_products'],
  quotes: ['quote_records'],
} as const;

// Hyperdrive can cache identical SELECTs, including the one immediately after
// a successful write. NOW() is a stable SQL function, so these reads use the
// current transaction snapshot even on a shared, cache-enabled binding.
async function documents(tx: Tx, topic: Topic, id?: string) {
  if (id)
    return tx<
      RecordRow[]
    >`select kind,id,data,version from helper_documents where now() is not null and kind='quote_records' and id=${documentId(id)}`;
  return tx<
    RecordRow[]
  >`select kind,id,data,version from helper_documents where now() is not null and kind in ${tx([...keysByTopic[topic]])} order by kind,id`;
}

export function saleCatalog(rows: RecordRow[]) {
  const brands = rows.filter((r) => r.kind === 'brands').map((row) => normalizeBrand(row.data, row.id));
  const lookup = new Map(brands.map((b) => [b.id, b]));
  return rows
    .filter((r) => r.kind === 'fishing_rods')
    .flatMap((row) => {
      const rod = normalizeFishingRod(row.data, row.id);
      const brand = lookup.get(resolveBrandId(brands, rod.brandId));
      if (!brand?.name.trim() || !rod.name.trim()) return [];
      if (!rod.lengths.length && (rod.minValue < 1 || rod.maxValue > 200 || rod.minValue > rod.maxValue))
        return [];
      const lengths = availableLengths(rod);
      const usedPrices = Object.fromEntries(
        lengths.map((n) => [n, priceForLength(rod, n)]).filter(([, p]) => p > 0 && Number.isSafeInteger(p)),
      );
      return [
        {
          id: rod.id,
          brand: brand.name.trim(),
          name: rod.name.trim(),
          aliases: brand.aliases ?? [],
          lengths,
          usedPrices,
        },
      ];
    })
    .sort((a, b) => (a.brand + a.name).localeCompare(b.brand + b.name, 'ko'));
}

export async function readSnapshot(sql: Connection, key: string, since: number, site = false) {
  const topic = topicOf(key);
  if (site && key !== 'catalog') throw new RequestError('허용되지 않은 조회입니다.', 403);
  return sql.begin('isolation level repeatable read read only', async (tx) => {
    const [state] = await tx<
      State[]
    >`select phase,catalog,equipment,quotes from helper_state where id=1 and now() is not null`;
    if (!state || state.phase === 'paused') throw unavailable();
    const revision = state[topic];
    if (since === revision) return { revision };
    const rows = await documents(tx, topic, key.startsWith('quote:') ? key.slice(6) : undefined);
    return site ? { revision, models: saleCatalog(rows) } : { revision, rows };
  });
}

export type Write = Operation & { requestId: string; expected?: number };
export async function writeChange(sql: Connection, uid: string, op: Write) {
  if (
    !op ||
    !Object.hasOwn(actionTopics, op.action) ||
    !Array.isArray(op.args) ||
    typeof op.requestId !== 'string' ||
    !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(op.requestId)
  )
    throw new RequestError('잘못된 저장 요청입니다.');
  const topic = actionTopics[op.action];
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(op)));
  const digest = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  return sql.begin(async (tx) => {
    const [state] = await tx<
      State[]
    >`select phase,catalog,equipment,quotes from helper_state where id=1 and now() is not null for update`;
    if (!state || state.phase !== 'live') throw unavailable();
    // A lost reply can be retried under the same request ID, never as a second sale/quote.
    const [receipt] =
      await tx`select uid,digest,result from helper_receipts where now() is not null and id=${op.requestId}`;
    if (receipt) {
      if (receipt.uid !== uid || receipt.digest !== digest)
        throw new RequestError('중복된 저장 요청입니다.', 409);
      return receipt.result as { value: unknown; notify: Topic[] };
    }
    const strict = op.action === 'replaceBrands' || op.action === 'replaceRods';
    if ((strict || op.expected !== undefined) && state[topic] !== op.expected && topic !== 'quotes')
      throw new RequestError('다른 직원이 목록을 수정했습니다. 최신 내역을 확인하고 다시 저장해주세요.', 409);
    let rows: RecordRow[] = [];
    if (topic !== 'quotes') rows = await documents(tx, topic);
    else if (op.action !== 'createQuote') {
      const first = op.args[0];
      const id = typeof first === 'string' ? first : (first as { id: string })?.id;
      if (!id) throw new RequestError('견적을 확인해주세요.');
      rows = await documents(tx, topic, id);
      if (op.action === 'deleteQuote' && (!rows.length || rows[0].version !== op.expected))
        throw new QuoteConflictError();
    }
    const change = new Changes(rows);
    let value: unknown;
    try {
      value = planChange(change, op, uid, new Date().toISOString()) ?? null;
    } catch (error) {
      if (error instanceof RequestError || error instanceof QuoteConflictError) throw error;
      throw new RequestError(
        error instanceof Error && !(error instanceof TypeError)
          ? error.message.slice(0, 240)
          : '입력값을 확인해주세요.',
      );
    }
    const ids = new Set<string>();
    for (const edit of change.edits) {
      const key = edit.kind + '/' + edit.id;
      if (ids.has(key)) throw new RequestError('한 항목에 변경이 겹칩니다. 미리보기를 다시 확인해주세요.');
      ids.add(key);
    }
    const notify: Topic[] = [];
    if (change.edits.length) {
      // Only edited documents are written. The transaction also covers bulk imports.
      const json = JSON.stringify(change.edits);
      await tx`with changes as (select * from jsonb_to_recordset(${json}::text::jsonb) as c(kind text,id text,data jsonb)),
        removed as (delete from helper_documents d using changes c
          where d.kind=c.kind and d.id=c.id and c.data is null)
        insert into helper_documents(kind,id,data)
        select kind,id,data from changes where data is not null
        on conflict(kind,id) do update set data=excluded.data,version=helper_documents.version+1`;
      notify.push(topic);
      if (change.edits.some((e) => e.kind === 'brands')) notify.push('equipment');
      await tx`update helper_state set catalog=catalog+${Number(notify.includes('catalog'))},
       equipment=equipment+${Number(notify.includes('equipment'))},quotes=quotes+${Number(notify.includes('quotes'))},changed_at=now() where id=1`;
    }
    const result = { value, notify };
    await tx`insert into helper_receipts(id,uid,digest,result) values(${op.requestId},${uid},${digest},${JSON.stringify(result)}::text::jsonb)`;
    await tx`delete from helper_receipts where recorded_at < now() - interval '2 days'`;
    return result;
  });
}
