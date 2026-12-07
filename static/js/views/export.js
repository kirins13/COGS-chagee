/** Export Excel Workbook & Immutable Period Audit Trail View. */
import { api, downloadBlob } from '../api.js';
import { store, flush, periodQuery } from '../state.js';
import { el, btn, selectEl, formatTimestamp } from '../components.js';

const ACTION_LABELS = {
  'period.save': 'Period saved',
  'period.lock': 'Period locked',
  'period.reopen': 'Period reopened',
  'period.purchases': 'DO updated',
  'period.carry_forward': 'Carry-forward B/F',
  'period.export': 'Workbook exported',
  'user.create': 'Account created',
  'user.delete': 'Account deleted',
  'user.reset-password': 'Password reset',
  'user.set-active': 'Status changed',
  'account.password': 'Password changed',
};

export function renderExport(screen) {
  const head = el(
    'div',
    { class: 'page-head' },
    el('div', {}, el('h1', {}, 'Export & Audit Trail'), el('p', {}, 'Download the XML-patched 9-sheet HQ Excel workbook and review period history.')),
  );

  // Left Card: Excel Exporter
  const takes = [...(store.state.stockTakes || [])].sort((a, b) => b.date.localeCompare(a.date));
  const takeOptions = takes.map((t, i) => [
    t.id,
    t.date + (t.monthEnd ? ' (Month end)' : '') + (takes.some(o => o !== t && o.date === t.date) ? ` #${i + 1}` : ''),
  ]);
  const takePicker = selectEl(takeOptions, takes[0]?.id || '');
  const dateWrap = el('label', { class: 'field' }, el('span', {}, 'Stock count date'), takePicker);
  const emptyHint = el('p', { class: 'text-xs muted' }, 'No dated stock counts recorded for this month yet.');

  const kindSelect = selectEl(
    [
      ['full', 'Full Operations COGS Workbook (.xlsx)'],
      ['count', 'Dated Stock Count Sheet Only (.xlsx)'],
    ],
    'full',
    updateControls,
  );

  const downloadBtn = btn(
    'Download Excel (.xlsx)',
    async () => {
      const isCount = kindSelect.value === 'count';
      const selected = takes.find(t => t.id === takePicker.value);
      const qs = periodQuery() + '&' + new URLSearchParams(isCount ? { kind: 'count', take: selected.id } : { kind: 'full' });
      const filename = [isCount ? 'Stock count' : 'Operations COGS', store.state.outlet, isCount ? selected.date : store.state.month].join(' - ') + '.xlsx';
      kindSelect.disabled = takePicker.disabled = downloadBtn.disabled = true;
      try {
        await flush();
        await downloadBlob('/api/export' + qs, filename);
        loadAudit();
      } catch (err) {
        store.listeners.onNotice(err.message);
      } finally {
        kindSelect.disabled = takePicker.disabled = false;
        updateControls();
      }
    },
    'btn-primary btn-full',
  );

  function updateControls() {
    const isCount = kindSelect.value === 'count';
    dateWrap.hidden = !isCount || !takes.length;
    emptyHint.hidden = !isCount || !!takes.length;
    downloadBtn.disabled = isCount && !takes.length;
  }
  updateControls();

  const exportCard = el(
    'section',
    { class: 'card col-5' },
    el('div', { class: 'card-head' }, el('h2', {}, 'Export Excel Workbook')),
    el(
      'div',
      { class: 'card-pad stack-md' },
      el('p', { class: 'text-xs muted' }, 'Patches only worksheet values and caches inside the master workbook so all formulas, comments, and print layouts stay intact.'),
      el('label', { class: 'field' }, el('span', {}, 'Report format'), kindSelect),
      dateWrap,
      emptyHint,
      downloadBtn,
    ),
  );

  // Right Card: Audit Log
  const auditBody = el('div', { class: 'card-pad' }, el('div', { class: 'empty-state' }, 'Loading period audit log…'));
  const auditCard = el(
    'section',
    { class: 'card col-7' },
    el(
      'div',
      { class: 'card-head' },
      el('h2', {}, 'Period Audit Log'),
      btn('Refresh', () => loadAudit(), 'btn-secondary btn-sm'),
    ),
    auditBody,
  );

  async function loadAudit() {
    try {
      const data = await api('/api/audit' + periodQuery());
      if (!auditBody.isConnected) return;
      const logs = data.logs || [];
      if (!logs.length) {
        auditBody.replaceChildren(el('div', { class: 'empty-state' }, 'No audit events recorded for this outlet and month yet.'));
        return;
      }
      const list = el('div');
      for (const entry of logs) {
        const badgeType = entry.action === 'period.reopen' ? 'badge-warn' : entry.action === 'period.lock' ? 'badge-open' : 'badge-neutral';
        list.append(
          el(
            'div',
            { class: 'audit-item' },
            el(
              'div',
              { class: 'min-w-0' },
              el('div', { class: 'item-name-line' }, el('span', { class: `badge ${badgeType}` }, ACTION_LABELS[entry.action] || entry.action), el('span', { class: 'strong' }, entry.detail || '')),
            ),
            el(
              'div',
              { class: 'item-totals' },
              el('div', { class: 'strong text-xs' }, entry.username),
              el('div', { class: 'text-xs muted tabular' }, formatTimestamp(entry.atTime)),
            ),
          ),
        );
      }
      auditBody.replaceChildren(list);
    } catch (err) {
      if (auditBody.isConnected) {
        auditBody.replaceChildren(el('div', { class: 'alert alert-danger' }, err.message));
      }
    }
  }

  screen.replaceChildren(head, el('div', { class: 'grid-12' }, exportCard, auditCard));
  loadAudit();
}
