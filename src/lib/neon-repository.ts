import { normalizeBrand, normalizeFishingRod, normalizeQuoteRecord } from './domain';
import { activeBrands, resolveBrandId } from './brands';
import {
  normalizeEquipmentCategory,
  normalizeEquipmentProduct,
  validateEquipmentCategory,
  validateEquipmentProduct,
} from './equipment';
import { type AppRepository, asError, documentId, QuoteConflictError } from './repository';
import {
  actionTopics,
  topicOf,
  RequestError,
  type Topic,
  type Action,
  type WatchKey,
  type RecordRow,
  type Snapshot,
  type OperationResult,
} from './helper-contract';
import { subscribeToChanges } from './live-updates';

type Listener = { render: (rows: RecordRow[]) => void; fail: (error: Error) => void };
type Subscription = {
  uid: string;
  listeners: Set<Listener>;
  snapshot?: Snapshot;
  pending?: Promise<void>;
  again?: boolean;
};
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ko');
const brandsIn = (rows: RecordRow[]) =>
  rows.filter((r) => r.kind === 'brands').map((r) => normalizeBrand(r.data, r.id));
const byDate = (a: { createdAt: string }, b: { createdAt: string }) => b.createdAt.localeCompare(a.createdAt);
const address = 'https://fishjoongo.com/api/helper/';
type Methods<K extends keyof AppRepository> = Parameters<AppRepository[K]>;

export class NeonRepository implements AppRepository {
  private subscriptions = new Map<WatchKey, Subscription>();
  private stopLive?: () => void;
  constructor(
    private readonly tokenFor: (uid: string) => Promise<string>,
    private readonly session: () => { uid: string | null; authorized: boolean },
    private readonly base = address,
  ) {}
  private authorize(expected?: string) {
    const { uid, authorized } = this.session();
    if (!uid || !authorized || (expected && uid !== expected))
      throw new Error('로그인한 직원만 데이터를 변경할 수 있습니다.');
    return uid;
  }
  private async request<T>(path: string, data: unknown, uid: string): Promise<T> {
    const token = await this.tokenFor(this.authorize(uid));
    this.authorize(uid);
    const response = await fetch(this.base + path, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json();
    this.authorize(uid);
    if (!response.ok) {
      if (result?.code === 'quote-conflict') throw new QuoteConflictError();
      throw new RequestError(result?.message || '목록을 다시 확인해주세요.', response.status);
    }
    return result as T;
  }
  private async refresh(key: WatchKey, sub: Subscription) {
    if (sub.pending) {
      sub.again = true;
      return sub.pending;
    }
    const current = () => this.subscriptions.get(key) === sub;
    sub.pending = (async () => {
      do {
        sub.again = false;
        try {
          const snapshot = await this.request<Snapshot>(
            'read',
            { key, since: sub.snapshot?.revision },
            sub.uid,
          );
          if (!current()) return;
          if (snapshot.rows) {
            sub.snapshot = snapshot;
            for (const entry of sub.listeners) this.publish(entry, snapshot.rows);
          }
        } catch (error) {
          if (!current()) return;
          sub.snapshot = undefined;
          for (const entry of sub.listeners) entry.fail(asError(error));
        }
      } while (sub.again && current());
    })().finally(() => {
      sub.pending = undefined;
    });
    return sub.pending;
  }
  private publish(entry: Listener, rows: RecordRow[]) {
    try {
      entry.render(rows);
    } catch (error) {
      entry.fail(asError(error));
    }
  }
  private refreshMatching(topics?: string[]) {
    return Promise.all(
      [...this.subscriptions]
        .filter(([key]) => !topics || topics.includes(topicOf(key)))
        .map(([key, sub]) => this.refresh(key, sub)),
    );
  }
  private watch(key: WatchKey, render: Listener['render'], fail: Listener['fail']) {
    const uid = this.authorize();
    const entry = { render, fail };
    const existing = this.subscriptions.get(key);
    const sub: Subscription = existing?.uid === uid ? existing : { uid, listeners: new Set() };
    this.subscriptions.set(key, sub);
    sub.listeners.add(entry);
    if (!this.stopLive)
      this.stopLive = subscribeToChanges({
        endpoint: this.base + 'live',
        ticket: async () => (await this.request<{ ticket: string }>('ticket', {}, uid)).ticket,
        refresh: (topics) => {
          void this.refreshMatching(topics);
        },
      });
    if (sub.snapshot?.rows)
      queueMicrotask(() => {
        if (
          sub.listeners.has(entry) &&
          sub.snapshot?.rows &&
          this.session().uid === uid &&
          this.session().authorized
        )
          this.publish(entry, sub.snapshot.rows);
      });
    else if (!sub.pending) void this.refresh(key, sub);
    return () => {
      sub.listeners.delete(entry);
      if (!sub.listeners.size && this.subscriptions.get(key) === sub) this.subscriptions.delete(key);
      if (!this.subscriptions.size) {
        this.stopLive?.();
        this.stopLive = undefined;
      }
    };
  }
  watchBrands(...[receive, fail]: Methods<'watchBrands'>) {
    return this.watch('catalog', (rows) => receive(activeBrands(brandsIn(rows)).sort(byName)), fail);
  }
  watchRods(...[receive, fail]: Methods<'watchRods'>) {
    return this.watch(
      'catalog',
      (rows) => {
        const brands = brandsIn(rows);
        receive(
          rows
            .filter((row) => row.kind === 'fishing_rods')
            .map((row) => {
              const rod = normalizeFishingRod(row.data, row.id);
              return { ...rod, brandId: resolveBrandId(brands, rod.brandId) };
            })
            .sort(byName),
        );
      },
      fail,
    );
  }
  watchEquipmentCategories(...[receive, fail]: Methods<'watchEquipmentCategories'>) {
    return this.watch(
      'equipment',
      (rows) =>
        receive(
          rows
            .filter((r) => r.kind === 'equipment_categories')
            .map((row) => {
              const category = normalizeEquipmentCategory(row.data, row.id);
              validateEquipmentCategory(category);
              return category;
            })
            .sort(byName),
        ),
      fail,
    );
  }
  watchEquipmentProducts(...[receive, fail]: Methods<'watchEquipmentProducts'>) {
    return this.watch(
      'equipment',
      (rows) => {
        const brands = brandsIn(rows);
        receive(
          rows
            .filter((r) => r.kind === 'equipment_products')
            .map((row) => {
              const product = normalizeEquipmentProduct(row.data, row.id);
              validateEquipmentProduct(product);
              return { ...product, brandId: resolveBrandId(brands, product.brandId) };
            })
            .sort(byName),
        );
      },
      fail,
    );
  }
  watchQuotes(...[receive, fail]: Methods<'watchQuotes'>) {
    return this.watch(
      'quotes',
      (rows) => receive(rows.map((row) => normalizeQuoteRecord(row.data, row.id)).sort(byDate)),
      fail,
    );
  }
  watchQuote(...[id, receive, fail]: Methods<'watchQuote'>) {
    return this.watch(
      `quote:${documentId(id)}`,
      (rows) => receive(rows[0] ? normalizeQuoteRecord(rows[0].data, id) : null),
      fail,
    );
  }
  private async save<A extends Action>(action: A, args: Methods<A>): Promise<OperationResult<A>> {
    const uid = this.authorize();
    const topic = actionTopics[action];
    const cached = this.subscriptions.get(topic)?.snapshot;
    let expected = cached?.revision;
    if (action === 'deleteQuote') {
      const id = String(args[0]);
      expected = (this.subscriptions.get(`quote:${id}`)?.snapshot ?? cached)?.rows?.find(
        (row) => row.id === id,
      )?.version;
      if (!expected) throw new QuoteConflictError();
    }
    const data = { requestId: crypto.randomUUID(), action, args, expected };
    const attempt = () => this.request<{ value: OperationResult<A>; notify: Topic[] }>('write', data, uid);
    const outcome = await attempt()
      .catch(async (error) => {
        // Never retry a rejected operation. A transport error reuses the original ID.
        if (error instanceof RequestError || error instanceof QuoteConflictError) throw error;
        return attempt();
      })
      .catch(async (error) => {
        if (error instanceof QuoteConflictError || (error instanceof RequestError && error.status === 409))
          await this.refreshMatching([topic]);
        throw error;
      });
    await this.refreshMatching(outcome.notify);
    return outcome.value;
  }
  saveEquipmentCategory(...args: Methods<'saveEquipmentCategory'>) {
    return this.save('saveEquipmentCategory', args);
  }
  importEquipmentCategories(...args: Methods<'importEquipmentCategories'>) {
    return this.save('importEquipmentCategories', args);
  }
  deleteEquipmentCategory(...args: Methods<'deleteEquipmentCategory'>) {
    return this.save('deleteEquipmentCategory', args);
  }
  saveEquipmentProduct(...args: Methods<'saveEquipmentProduct'>) {
    return this.save('saveEquipmentProduct', args);
  }
  deleteEquipmentProduct(...args: Methods<'deleteEquipmentProduct'>) {
    return this.save('deleteEquipmentProduct', args);
  }
  createBrand(...args: Methods<'createBrand'>) {
    return this.save('createBrand', args);
  }
  updateBrand(...args: Methods<'updateBrand'>) {
    return this.save('updateBrand', args);
  }
  importBrands(...args: Methods<'importBrands'>) {
    return this.save('importBrands', args);
  }
  deleteBrand(...args: Methods<'deleteBrand'>) {
    return this.save('deleteBrand', args);
  }
  saveRod(...args: Methods<'saveRod'>) {
    return this.save('saveRod', args);
  }
  importRods(...args: Methods<'importRods'>) {
    return this.save('importRods', args);
  }
  correctRodPrices(...args: Methods<'correctRodPrices'>) {
    return this.save('correctRodPrices', args);
  }
  deleteRod(...args: Methods<'deleteRod'>) {
    return this.save('deleteRod', args);
  }
  replaceBrands(...args: Methods<'replaceBrands'>) {
    return this.save('replaceBrands', args);
  }
  replaceRods(...args: Methods<'replaceRods'>) {
    return this.save('replaceRods', args);
  }
  createQuote(...args: Methods<'createQuote'>) {
    return this.save('createQuote', args);
  }
  updateQuote(...args: Methods<'updateQuote'>) {
    return this.save('updateQuote', args);
  }
  updatePurchaseOutcome(...args: Methods<'updatePurchaseOutcome'>) {
    return this.save('updatePurchaseOutcome', args);
  }
  deleteQuote(...args: Methods<'deleteQuote'>) {
    return this.save('deleteQuote', args);
  }
}
