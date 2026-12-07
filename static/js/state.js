/** Centralized client workspace state, optimistic-locking persistence, and period helpers. */
import { api } from './api.js';

export const store = {
  account: null,
  catalog: null,
  state: null,
  version: 0,
  tab: 'cogs',
  cogsView: 'outlet',
  movement: 'purchases',
  docIndex: 0,
  wasteDay: 1,
  takeId: null,
  review: false,
  scanResult: null,
  lastReport: null,
  lastOverview: null,
  filterGroup: '',
  filterQuery: '',
  filterUncounted: false,
  filterLimit: 25,
  revision: 0,
  stored: 0,
  timer: null,
  pending: null,
  conflicted: false,
  switching: false,
  reportToken: 0,
  listeners: {
    onStatus: () => {},
    onNotice: () => {},
    onRecovery: () => {},
    onRender: () => {},
  },
};

export function setKey(obj, key, value) {
  if (value == null || value === '') delete obj[key];
  else obj[key] = value;
}

export function periodQuery(outlet = store.state.outlet, month = store.state.month) {
  return '?' + new URLSearchParams({ outlet, month });
}

export function periodEnd(month = store.state.month) {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m, 0)).getUTCDate();
}

export function defaultDate(month = store.state.month) {
  const now = new Date();
  const thisMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  const day = thisMonth === month ? Math.min(now.getDate(), periodEnd(month)) : 1;
  return month + '-' + String(day).padStart(2, '0');
}

export function staffReadOnly() {
  return store.account?.role === 'staff' && store.tab !== 'movements';
}

export function isCounted(id, counts) {
  return Object.values(counts?.[id] || {}).some(v => v != null);
}

export function currentTake() {
  return (store.state?.stockTakes || []).find(t => t.id === store.takeId) || null;
}

export function closingTake() {
  return (store.state?.stockTakes || []).find(t => t.monthEnd) || null;
}

export function syncClosing() {
  if (!store.state) return;
  store.state.counts = closingTake()?.counts ?? {};
}

export function stockProgress(counts = store.state?.counts) {
  const items = store.catalog?.items || [];
  const count = items.filter(item => isCounted(item.id, counts)).length;
  return { count, total: items.length, left: items.length - count };
}

export function resetFilters() {
  store.filterGroup = '';
  store.filterQuery = '';
  store.filterUncounted = false;
  store.filterLimit = 25;
}

export function touch() {
  store.revision++;
  store.lastReport = null;
  store.lastOverview = null;
  store.listeners.onStatus('Unsaved changes', 'dirty');
  clearTimeout(store.timer);
  store.timer = setTimeout(() => {
    flush().catch(() => {});
  }, 650);
}

export function downloadDraft() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(store.state, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `outlet-draft-${store.state.month}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function flush() {
  clearTimeout(store.timer);
  while (store.pending) await store.pending;
  if (store.conflicted) throw new Error('A newer copy of this period is on the server.');
  if (store.stored === store.revision || !store.state) return;
  const current = store.revision;
  store.listeners.onStatus('Saving…', 'dirty');
  store.pending = api('/api/state' + periodQuery(), 'PUT', { state: store.state, version: store.version })
    .then(result => {
      store.version = result.version;
      store.stored = current;
      const synced = store.stored === store.revision;
      store.listeners.onStatus(synced ? `Saved · v${store.version}` : 'Unsaved changes', synced ? 'ok' : 'dirty');
      store.listeners.onRecovery(null);
    })
    .catch(err => {
      store.conflicted = err.status === 409;
      store.listeners.onStatus('Changes unsaved', 'error');
      store.listeners.onRecovery(err);
      throw err;
    })
    .finally(() => {
      store.pending = null;
    });
  await store.pending;
  if (store.revision !== store.stored) await flush();
}

export async function loadPeriod(outlet, month) {
  if (!outlet || !/^\d{4}-\d{2}$/.test(month) || store.switching) return false;
  store.switching = true;
  try {
    if (store.state) await flush();
    const result = await api('/api/state?' + new URLSearchParams({ outlet, month }));
    store.state = Object.assign(
      {
        counts: {},
        stockTakes: [],
        purchases: [],
        transfersIn: {},
        transfersOut: {},
        rawWaste: [],
        completedWaste: [],
        opening: {},
        locked: false,
      },
      result.state || {},
      { outlet, month },
    );
    store.takeId = (closingTake() || store.state.stockTakes[0])?.id || null;
    syncClosing();
    store.version = result.version;
    store.revision = 0;
    store.stored = 0;
    store.docIndex = 0;
    store.scanResult = null;
    store.lastReport = null;
    store.lastOverview = null;
    store.review = false;
    store.conflicted = false;
    resetFilters();
    store.listeners.onNotice('');
    store.listeners.onRecovery(null);
    store.listeners.onStatus(store.version ? `Saved · v${store.version}` : 'New period', 'ok');
    store.listeners.onRender();
    return true;
  } catch (err) {
    store.listeners.onNotice(err.message);
    return false;
  } finally {
    store.switching = false;
  }
}
