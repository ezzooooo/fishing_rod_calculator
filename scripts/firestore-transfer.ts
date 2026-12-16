import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { collections, type CollectionName, type Fields, type RecordRow } from '../src/lib/helper-contract';
import { normalizeQuoteRecord } from '../src/lib/domain';
import {
  validateEquipmentCategory,
  validateEquipmentProduct,
  normalizeEquipmentCategory,
  normalizeEquipmentProduct,
} from '../src/lib/equipment';
import { documentId } from '../src/lib/repository';
import { saleCatalog, type Connection } from '../src/backend/database';

export const project = 'frc-staff-juwon-20260226';
const database = `projects/${project}/databases/(default)`;
const base = 'https://firestore.googleapis.com/v1/' + database + '/documents';
type Value = {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  doubleValue?: number;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields?: FieldsMap };
  timestampValue?: string;
  nullValue?: null;
};
type FieldsMap = Record<string, Value>;
type Original = { name: string; fields?: FieldsMap; createTime?: string; updateTime?: string };
export type ExportFile = { project: string; readTime: string; documents: Record<CollectionName, Original[]> };
type Rest = <T>(url: string, body?: object) => Promise<T>;

export async function exportCollections(rest: Rest): Promise<ExportFile> {
  // A common server timestamp keeps the five paginated collections consistent.
  const proof = await rest<{ readTime: string }[]>(base + ':batchGet', {
    documents: [database + '/documents/brands/fj-read-timestamp'],
  });
  const readTime = proof[0]?.readTime;
  if (!readTime || !Number.isFinite(Date.parse(readTime)))
    throw new Error('Firebase 읽기 시각을 확인하지 못했습니다.');
  const documents = {} as ExportFile['documents'];
  for (const name of collections) {
    const items: Original[] = [];
    const tokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams({ pageSize: '300', readTime });
      if (pageToken) query.set('pageToken', pageToken);
      const response: { documents?: Original[]; nextPageToken?: string } = await rest(
        base + '/' + name + '?' + query,
      );
      items.push(...(response.documents ?? []));
      pageToken = response.nextPageToken;
      if (pageToken) {
        if (tokens.has(pageToken)) throw new Error('Firebase 페이지 토큰이 반복됩니다.');
        tokens.add(pageToken);
      }
    } while (pageToken);
    documents[name] = items;
  }
  return { project, readTime, documents };
}

function field(value: Value): unknown {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('stringValue' in value) return value.stringValue;
  if ('timestampValue' in value && value.timestampValue && Number.isFinite(Date.parse(value.timestampValue)))
    return value.timestampValue;
  if ('integerValue' in value && Number.isSafeInteger(Number(value.integerValue)))
    return Number(value.integerValue);
  if ('doubleValue' in value && Number.isFinite(value.doubleValue)) return value.doubleValue;
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(field);
  if (value.mapValue) return unpack(value.mapValue.fields ?? {});
  throw new Error('손실 없이 변환할 수 없는 Firebase 값이 있습니다. 원본 보관 후 중단합니다.');
}
function unpack(fields: FieldsMap): Fields {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, field(value)]));
}

export function decodeExport(source: ExportFile): RecordRow[] {
  if (source.project !== project || Object.keys(source.documents).length !== collections.length)
    throw new Error('이전할 Firebase 프로젝트 또는 목록이 다릅니다.');
  const rows: RecordRow[] = [];
  for (const kind of collections) {
    const records = source.documents[kind];
    if (!Array.isArray(records)) throw new Error(kind + ' 원본이 빠졌습니다.');
    const ids = new Set<string>();
    const prefix = database + '/documents/' + kind + '/';
    for (const raw of records) {
      if (!raw.name.startsWith(prefix)) throw new Error('문서 경로가 다릅니다.');
      const id = documentId(raw.name.slice(prefix.length));
      if (ids.has(id)) throw new Error(kind + ' 원본 ID가 중복되었습니다.');
      ids.add(id);
      const data = unpack(raw.fields ?? {});
      if (kind === 'quote_records') normalizeQuoteRecord(data, id);
      if (kind === 'equipment_products') validateEquipmentProduct(normalizeEquipmentProduct(data, id));
      if (kind === 'equipment_categories') validateEquipmentCategory(normalizeEquipmentCategory(data, id));
      rows.push({ kind, id, data, version: 1 });
    }
  }
  if (!saleCatalog(rows).length)
    throw new Error('연결할 수 있는 브랜드와 낚싯대가 없습니다. 예시 목록을 대신 넣지 않습니다.');
  return rows;
}

export function fingerprint(rows: RecordRow[]) {
  const normalized = [...rows].sort((a, b) => {
    const l = a.kind + '/' + a.id,
      r = b.kind + '/' + b.id;
    return l < r ? -1 : l > r ? 1 : 0;
  });
  const json = JSON.stringify(normalized, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  );
  return createHash('sha256').update(json).digest('hex');
}

export function backup(folder: string, source: ExportFile, label: string) {
  const path = resolve(folder, label + '.json');
  const bytes = JSON.stringify(source);
  writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
  if (readFileSync(path, 'utf8') !== bytes) throw new Error('백업 검증에 실패했습니다.');
  return decodeExport(JSON.parse(bytes));
}

export async function stage(sql: Connection, rows: RecordRow[]) {
  const hash = fingerprint(rows);
  return sql.begin(async (tx) => {
    await tx`lock table helper_state,helper_documents in exclusive mode`;
    const [state] = await tx`select phase,source_hash from helper_state where id=1`;
    const existing = await tx<RecordRow[]>`select * from helper_documents`;
    if (state) {
      if (state.phase !== 'staged' || state.source_hash !== hash || fingerprint(existing) !== hash)
        throw new Error('이미 이전했거나 다른 자료가 있습니다. 기존 Neon 자료를 덮어쓰지 않습니다.');
      return hash;
    }
    if (existing.length) throw new Error('Neon에 기존 자료가 있습니다. 중단합니다.');
    for (let i = 0; i < rows.length; i += 150) {
      const data = JSON.stringify(rows.slice(i, i + 150));
      await tx`insert into helper_documents(kind,id,data)
        select kind,id,data from jsonb_to_recordset(${data}::text::jsonb) as doc(kind text,id text,data jsonb)`;
    }
    const saved = await tx<RecordRow[]>`select * from helper_documents`;
    if (saved.length !== rows.length || fingerprint(saved) !== hash)
      throw new Error('Neon 검증 불일치로 이전을 취소했습니다.');
    await tx`insert into helper_state(id,phase,source_hash) values(1,'staged',${hash})`;
    return hash;
  });
}

export async function activate(sql: Connection, hash: string) {
  await sql.begin(async (tx) => {
    const [state] = await tx`select * from helper_state where id=1 for update`;
    if (
      state?.phase !== 'staged' ||
      state.source_hash !== hash ||
      fingerprint(await tx<RecordRow[]>`select * from helper_documents`) !== hash
    )
      throw new Error('전환 직전 자료 검증에 실패했습니다.');
    await tx`update helper_state set phase='live',changed_at=now() where id=1`;
  });
}

// Only remove this run's staged duplicate after the old application is restored.
// No active rows or Firestore originals are removable by this path.
export async function unstage(sql: Connection, hash: string) {
  await sql.begin(async (tx) => {
    const [state] = await tx`select * from helper_state where id=1 for update`;
    if (!state) return;
    if (
      state.phase !== 'staged' ||
      state.source_hash !== hash ||
      (await tx`select 1 from helper_receipts limit 1`).length ||
      fingerprint(await tx<RecordRow[]>`select * from helper_documents`) !== hash
    )
      throw new Error('활성 데이터 또는 다른 이전본은 정리할 수 없습니다.');
    await tx`delete from helper_documents`;
    await tx`delete from helper_state where id=1 and phase='staged'`;
  });
}
