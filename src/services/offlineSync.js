/**
 * Brasti Offline-First Cache & FIFO Sync Queue
 * - Caches Supabase table reads in localStorage so the app works seamlessly offline.
 * - Queues inserts, updates, upserts, and deletes locally when offline (or on network failure).
 * - Automatically syncs pending operations in strict FIFO order when internet returns.
 */

const QUEUE_KEY = 'brasti_offline_queue_v1';
const CACHE_PREFIX = 'brasti_tcache_v1_';
const SESSION_BACKUP_KEY = 'brasti_offline_session_v1';
const PROFILE_CACHE_PREFIX = 'brasti_offline_profile_v1_';

let isSyncing = false;

function genUUID() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function isNetworkError(err) {
  if (!err) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = String(err.message || err.details || err || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('fetch') && msg.includes('error') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('err_name_not_resolved') ||
    msg.includes('timeout')
  );
}

/* ── Session & Profile Offline Backups ─────────────────────── */
export function saveOfflineSession(session) {
  try {
    if (session?.user?.id) {
      localStorage.setItem(SESSION_BACKUP_KEY, JSON.stringify(session));
    }
  } catch {}
}

export function getOfflineSession() {
  try {
    const raw = localStorage.getItem(SESSION_BACKUP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearOfflineAuth() {
  try {
    localStorage.removeItem(SESSION_BACKUP_KEY);
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith(PROFILE_CACHE_PREFIX)) localStorage.removeItem(k);
    });
  } catch {}
}

export function saveOfflineProfile(userId, data) {
  try {
    if (userId && data) {
      localStorage.setItem(PROFILE_CACHE_PREFIX + userId, JSON.stringify(data));
    }
  } catch {}
}

export function getOfflineProfile(userId) {
  try {
    if (!userId) return null;
    const raw = localStorage.getItem(PROFILE_CACHE_PREFIX + userId);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/* ── Queue Helpers ─────────────────────────────────────────── */
export function getOfflineQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    window.dispatchEvent(new CustomEvent('brasti-sync-change', { detail: { count: queue.length } }));
  } catch (e) {
    console.warn('Could not save offline queue:', e);
  }
}

export function getPendingCount() {
  return getOfflineQueue().length;
}

/* ── Local Table Cache Helpers ─────────────────────────────── */
function readTableCache(table) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + table);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeTableCache(table, rows) {
  try {
    localStorage.setItem(CACHE_PREFIX + table, JSON.stringify(rows || []));
  } catch (e) {
    console.warn('Cache write quota warning for', table, e);
  }
}

function applyFilters(rows, filters) {
  if (!filters || filters.length === 0) return rows;
  return rows.filter((row) =>
    filters.every((f) => {
      if (f.op === 'eq') return String(row?.[f.col]) === String(f.val);
      if (f.op === 'neq') return String(row?.[f.col]) !== String(f.val);
      return true;
    })
  );
}

function mergeOnlineSelectIntoCache(table, filters, onlineRows) {
  if (!Array.isArray(onlineRows)) return;
  const existing = readTableCache(table);

  // If query is scoped by user_id (or no filters), replace matching slice cleanly
  const userFilter = filters.find((f) => f.op === 'eq' && f.col === 'user_id');
  if (filters.length === 0) {
    writeTableCache(table, onlineRows);
    return;
  }
  if (userFilter && filters.length === 1) {
    const others = existing.filter((r) => String(r?.user_id) !== String(userFilter.val));
    writeTableCache(table, [...others, ...onlineRows]);
    return;
  }

  // Otherwise merge by id
  const map = new Map();
  existing.forEach((r) => { if (r?.id != null) map.set(String(r.id), r); });
  onlineRows.forEach((r) => { if (r?.id != null) map.set(String(r.id), r); });
  writeTableCache(table, Array.from(map.values()));
}

function applyLocalMutationToCache(table, method, payload, filters) {
  let rows = readTableCache(table);

  if (method === 'insert') {
    const list = Array.isArray(payload) ? payload : [payload];
    const withIds = list.map((item) => ({
      ...item,
      id: item.id || genUUID(),
      created_at: item.created_at || new Date().toISOString(),
    }));
    rows = [...withIds, ...rows];
    writeTableCache(table, rows);
    return withIds;
  }

  if (method === 'upsert') {
    const list = Array.isArray(payload) ? payload : [payload];
    const map = new Map(rows.map((r) => [String(r.id), r]));
    const withIds = list.map((item) => {
      const id = item.id || genUUID();
      const merged = { ...(map.get(String(id)) || {}), ...item, id };
      map.set(String(id), merged);
      return merged;
    });
    writeTableCache(table, Array.from(map.values()));
    return withIds;
  }

  if (method === 'update') {
    const updated = [];
    rows = rows.map((r) => {
      const matches = applyFilters([r], filters).length > 0;
      if (matches) {
        const next = { ...r, ...payload };
        updated.push(next);
        return next;
      }
      return r;
    });
    writeTableCache(table, rows);
    return updated;
  }

  if (method === 'delete') {
    const remaining = rows.filter((r) => applyFilters([r], filters).length === 0);
    writeTableCache(table, remaining);
    return [];
  }

  return [];
}

function executeOfflineQuery(state) {
  const { table, method, payload, filters, orders, limitVal, rangeVal, selectOpts, isSingle, isMaybeSingle } = state;

  if (method === 'select') {
    let rows = applyFilters(readTableCache(table), filters);

    if (orders.length > 0) {
      rows = [...rows].sort((a, b) => {
        for (const ord of orders) {
          const av = a?.[ord.col] ?? '';
          const bv = b?.[ord.col] ?? '';
          if (av < bv) return ord.ascending ? -1 : 1;
          if (av > bv) return ord.ascending ? 1 : -1;
        }
        return 0;
      });
    }

    const totalCount = rows.length;
    if (rangeVal) {
      rows = rows.slice(rangeVal.from, rangeVal.to + 1);
    } else if (typeof limitVal === 'number') {
      rows = rows.slice(0, limitVal);
    }

    if (selectOpts?.head) {
      return { data: null, count: totalCount, error: null };
    }
    if (isSingle || isMaybeSingle) {
      return { data: rows[0] || null, error: null };
    }
    return { data: rows, count: selectOpts?.count ? totalCount : undefined, error: null };
  }

  // Write operation (insert / update / upsert / delete)
  const mutatedRows = applyLocalMutationToCache(table, method, payload, filters);
  const queuedPayload = (method === 'insert' || method === 'upsert') ? mutatedRows : payload;

  const queue = getOfflineQueue();
  queue.push({
    opId: genUUID(),
    timestamp: Date.now(),
    table,
    method,
    payload: queuedPayload,
    filters,
  });
  saveOfflineQueue(queue);

  if (isSingle || isMaybeSingle) {
    return { data: mutatedRows[0] || null, error: null, offlineQueued: true };
  }
  return { data: mutatedRows, error: null, offlineQueued: true };
}

/* ── Replay Queue to Supabase when Online ──────────────────── */
export async function syncPendingOperations(rawSupabase) {
  if (isSyncing) return { synced: 0, remaining: getPendingCount() };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { synced: 0, remaining: getPendingCount() };
  }

  let queue = getOfflineQueue();
  if (queue.length === 0) return { synced: 0, remaining: 0 };

  isSyncing = true;
  window.dispatchEvent(new CustomEvent('brasti-sync-start', { detail: { count: queue.length } }));
  let syncedCount = 0;

  try {
    while (queue.length > 0) {
      const op = queue[0];
      let query;

      if (op.method === 'insert') {
        query = rawSupabase.from(op.table).insert(op.payload);
      } else if (op.method === 'upsert') {
        query = rawSupabase.from(op.table).upsert(op.payload);
      } else if (op.method === 'update') {
        query = rawSupabase.from(op.table).update(op.payload);
      } else if (op.method === 'delete') {
        query = rawSupabase.from(op.table).delete();
      } else {
        queue.shift();
        saveOfflineQueue(queue);
        continue;
      }

      if (op.filters && op.filters.length > 0) {
        for (const f of op.filters) {
          if (f.op === 'eq') query = query.eq(f.col, f.val);
          else if (f.op === 'neq') query = query.neq(f.col, f.val);
        }
      }

      const { error } = await query;

      if (error) {
        if (isNetworkError(error)) {
          // Stop and keep remaining items safely in queue
          break;
        }
        // Non-network DB error (e.g. duplicate key 23505 already synced): skip item so queue doesn't jam
        console.warn('Sync item skipped due to DB error:', op.table, op.method, error.message);
      }

      queue.shift();
      syncedCount++;
      saveOfflineQueue(queue);
    }
  } catch (err) {
    console.warn('Sync interrupted by network:', err);
  } finally {
    isSyncing = false;
    window.dispatchEvent(
      new CustomEvent('brasti-sync-complete', {
        detail: { synced: syncedCount, remaining: queue.length },
      })
    );
  }

  return { synced: syncedCount, remaining: queue.length };
}

/* ── Transparent Supabase Client Wrapper ───────────────────── */
export function createOfflineAwareSupabase(rawSupabase) {
  function makeBuilder(table) {
    const state = {
      table,
      method: 'select',
      selectCols: '*',
      selectOpts: undefined,
      payload: null,
      filters: [],
      orders: [],
      limitVal: null,
      rangeVal: null,
      wantSelectAfterWrite: false,
      isSingle: false,
      isMaybeSingle: false,
    };

    const runOnline = async () => {
      let q = rawSupabase.from(state.table);

      if (state.method === 'select') {
        q = q.select(state.selectCols, state.selectOpts);
      } else if (state.method === 'insert') {
        q = q.insert(state.payload);
      } else if (state.method === 'update') {
        q = q.update(state.payload);
      } else if (state.method === 'upsert') {
        q = q.upsert(state.payload);
      } else if (state.method === 'delete') {
        q = q.delete();
      }

      for (const f of state.filters) {
        if (f.op === 'eq') q = q.eq(f.col, f.val);
        else if (f.op === 'neq') q = q.neq(f.col, f.val);
      }

      if (state.wantSelectAfterWrite && state.method !== 'select') {
        q = q.select();
      }

      for (const o of state.orders) {
        q = q.order(o.col, { ascending: o.ascending });
      }
      if (state.rangeVal) q = q.range(state.rangeVal.from, state.rangeVal.to);
      if (typeof state.limitVal === 'number') q = q.limit(state.limitVal);
      if (state.isSingle) q = q.single();
      if (state.isMaybeSingle) q = q.maybeSingle();

      return await q;
    };

    const execute = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return executeOfflineQuery(state);
      }

      try {
        // Flush pending queue before reading so server has latest offline writes
        if (state.method === 'select' && getPendingCount() > 0 && !isSyncing) {
          await syncPendingOperations(rawSupabase);
        }

        const res = await runOnline();

        if (res.error && isNetworkError(res.error)) {
          return executeOfflineQuery(state);
        }

        // Cache successful online reads
        if (!res.error && state.method === 'select' && !state.selectOpts?.head) {
          if (Array.isArray(res.data)) {
            mergeOnlineSelectIntoCache(state.table, state.filters, res.data);
          } else if (res.data && typeof res.data === 'object') {
            mergeOnlineSelectIntoCache(state.table, state.filters, [res.data]);
          }
        }

        return res;
      } catch (err) {
        if (isNetworkError(err)) {
          return executeOfflineQuery(state);
        }
        return { data: null, error: err };
      }
    };

    const builder = {
      select(cols = '*', opts) {
        if (state.method === 'insert' || state.method === 'update' || state.method === 'upsert') {
          state.wantSelectAfterWrite = true;
        } else {
          state.method = 'select';
          state.selectCols = cols;
          state.selectOpts = opts;
        }
        return builder;
      },
      insert(rows) {
        state.method = 'insert';
        state.payload = rows;
        return builder;
      },
      update(vals) {
        state.method = 'update';
        state.payload = vals;
        return builder;
      },
      upsert(rows) {
        state.method = 'upsert';
        state.payload = rows;
        return builder;
      },
      delete() {
        state.method = 'delete';
        return builder;
      },
      eq(col, val) {
        state.filters.push({ op: 'eq', col, val });
        return builder;
      },
      neq(col, val) {
        state.filters.push({ op: 'neq', col, val });
        return builder;
      },
      order(col, opts = {}) {
        state.orders.push({ col, ascending: opts.ascending !== false });
        return builder;
      },
      limit(n) {
        state.limitVal = n;
        return builder;
      },
      range(from, to) {
        state.rangeVal = { from, to };
        return builder;
      },
      single() {
        state.isSingle = true;
        return builder;
      },
      maybeSingle() {
        state.isMaybeSingle = true;
        return builder;
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
      catch(reject) {
        return execute().catch(reject);
      },
    };

    return builder;
  }

  return new Proxy(rawSupabase, {
    get(target, prop) {
      if (prop === 'from') {
        return (table) => makeBuilder(table);
      }
      if (prop === 'raw') {
        return rawSupabase;
      }
      const val = target[prop];
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
}
