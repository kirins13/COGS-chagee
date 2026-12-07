/** Store-Room Stock Count View with category chips, quick-0, dated takes, and lock modal. */
import {
  store,
  setKey,
  touch,
  flush,
  periodEnd,
  defaultDate,
  currentTake,
  closingTake,
  syncClosing,
  stockProgress,
  staffReadOnly,
  resetFilters,
} from '../state.js';
import {
  el,
  btn,
  byId,
  money,
  num,
  quantityInput,
  createProductList,
  openModal,
} from '../components.js';

let takesDrawerOpen = false;

function updateProgressUI() {
  const take = currentTake();
  if (!take) return;
  const { count, total, left } = stockProgress(take.counts);
  const label = byId('count-progress-text');
  const bar = byId('count-progress-bar');
  if (label) label.textContent = `${count} of ${total} items counted (${total ? Math.round((count / total) * 100) : 0}%)`;
  if (bar) bar.style.width = `${total ? (100 * count) / total : 0}%`;
  const lockBtn = byId('confirm-take-btn');
  if (lockBtn && !store.state.locked) {
    lockBtn.disabled = !take.monthEnd || left > 0;
  }
}

export function buildQuantityRow(item, modeKey, onCountChanged) {
  const entries = modeKey === 'counts' ? currentTake().counts : store.state[modeKey];
  const values = entries[item.id] || {};
  const moneyEl = el('div', { class: 'item-money tabular' });
  const convEl = el('div', { class: 'item-converted tabular' });
  const row = el('div', { class: 'item-row' });
  const readOnly = !!store.state.locked || staffReadOnly();

  const inputsGrid = el('div', { class: 'qty-grid' });
  const inputRefs = [];

  function refresh() {
    const line = entries[item.id] || {};
    const has = Object.keys(line).length > 0;
    const qty = item.fields.reduce((sum, f) => sum + (line[f.key] ?? 0) * f.factor, 0);
    row.classList.toggle('is-uncounted', modeKey === 'counts' && !has);
    moneyEl.classList.toggle('is-missing', !has);
    moneyEl.textContent = has && item.price != null ? money(qty * item.price) : modeKey === 'counts' ? 'Not counted' : '—';
    convEl.textContent = has ? `${num(qty)} ${item.unit} total` : modeKey === 'counts' ? 'Enter qty or tap 0' : 'No transfer entered';
  }

  for (const f of item.fields) {
    const inp = quantityInput(`${item.name} ${f.label}`, values[f.key], val => {
      const line = (entries[item.id] ??= {});
      setKey(line, f.key, val);
      if (!Object.keys(line).length) delete entries[item.id];
      refresh();
      if (modeKey === 'counts') {
        updateProgressUI();
        if (onCountChanged) onCountChanged();
      }
      touch();
    });
    inputRefs.push({ key: f.key, input: inp });
    inputsGrid.append(el('label', { class: 'field' }, el('span', {}, f.label), inp));
  }

  if (modeKey === 'counts' && !readOnly) {
    const zeroBtn = btn(
      'Mark 0 on hand',
      () => {
        const line = (entries[item.id] ??= {});
        for (const ref of inputRefs) {
          line[ref.key] = 0;
          ref.input.value = '0';
        }
        refresh();
        updateProgressUI();
        if (onCountChanged) onCountChanged();
        touch();
      },
      'btn-secondary qty-zero-btn',
    );
    inputsGrid.append(zeroBtn);
  }

  const specDesc = [item.spec, `${money(item.price)} / ${item.unit}`].filter(Boolean).join(' — ');
  row.append(
    el(
      'div',
      { class: 'item-top' },
      el(
        'div',
        { class: 'min-w-0' },
        el('div', { class: 'item-name-line' }, el('span', { class: 'item-name' }, item.name), el('span', { class: 'badge badge-neutral tabular' }, item.id)),
        el('div', { class: 'item-meta' }, specDesc),
      ),
      el('div', { class: 'item-totals' }, moneyEl, convEl),
    ),
    inputsGrid,
  );
  refresh();
  return row;
}

function renderTakesManager(screen) {
  const readOnly = !!store.state.locked || staffReadOnly();
  const card = el('div', { class: 'card card-pad stack-md mb-md' });

  const dayInput = el('input', {
    type: 'date',
    min: store.state.month + '-01',
    max: store.state.month + '-' + periodEnd(),
    value: defaultDate(),
    required: true,
    disabled: readOnly,
  });

  const startBtn = btn(
    'Start new take',
    () => {
      if (!dayInput.reportValidity()) return;
      const take = { id: crypto.randomUUID(), date: dayInput.value, monthEnd: store.state.stockTakes.length === 0, counts: {} };
      store.state.stockTakes.push(take);
      store.takeId = take.id;
      store.review = false;
      takesDrawerOpen = false;
      syncClosing();
      resetFilters();
      touch();
      renderCounts(screen);
    },
    'btn-primary',
    { disabled: readOnly },
  );

  card.append(
    el(
      'div',
      { class: 'filter-bar' },
      el('label', { class: 'field flex-1' }, el('span', {}, 'New stock take date'), dayInput),
      startBtn,
    ),
  );

  if (store.state.stockTakes.length) {
    const tbody = el('tbody');
    for (const t of store.state.stockTakes) {
      const stats = stockProgress(t.counts);
      const radio = el('input', {
        type: 'radio',
        name: 'monthEndRadio',
        'aria-label': `Set ${t.date} as Month End`,
        disabled: readOnly,
      });
      radio.checked = !!t.monthEnd;
      radio.onchange = () => {
        store.state.stockTakes.forEach(other => {
          other.monthEnd = other === t;
        });
        store.takeId = t.id;
        syncClosing();
        touch();
        renderCounts(screen);
      };

      const tr = el(
        'tr',
        { class: t.id === store.takeId ? 'is-selected' : '' },
        el(
          'td',
          {},
          btn(
            t.date,
            () => {
              store.takeId = t.id;
              store.review = false;
              takesDrawerOpen = false;
              resetFilters();
              renderCounts(screen);
            },
            t.id === store.takeId ? 'btn-primary btn-sm' : 'btn-secondary btn-sm',
          ),
        ),
        el('td', { class: 'tabular text-xs muted' }, `${stats.count} / ${stats.total} counted`),
        el('td', {}, radio),
        el(
          'td',
          { class: 'num-col' },
          btn(
            'Delete',
            async () => {
              const ok = await openModal({
                title: `Delete stock take (${t.date})?`,
                message: 'This removes the stock take and all quantities counted inside it.',
                confirmText: 'Delete take',
                danger: true,
              });
              if (!ok) return;
              store.state.stockTakes = store.state.stockTakes.filter(other => other !== t);
              store.takeId = (closingTake() || store.state.stockTakes[0])?.id || null;
              store.review = false;
              syncClosing();
              touch();
              renderCounts(screen);
            },
            'btn-danger-outline btn-sm',
            { disabled: readOnly },
          ),
        ),
      );
      tbody.append(tr);
    }

    card.append(
      el(
        'div',
        { class: 'table-wrap' },
        el(
          'table',
          { class: 'ledger-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Progress'), el('th', {}, 'Month End'), el('th', { class: 'num-col' }, 'Action'))),
          tbody,
        ),
      ),
    );
  }
  return card;
}

export function renderCounts(screen) {
  const take = currentTake();
  const readOnly = !!store.state.locked || staffReadOnly();

  const headerActions = el('div', { class: 'page-actions' });
  const takesCount = store.state.stockTakes.length;
  headerActions.append(
    btn(
      takesDrawerOpen ? 'Hide takes' : `Stock takes (${takesCount})`,
      () => {
        takesDrawerOpen = !takesDrawerOpen;
        renderCounts(screen);
      },
      takesDrawerOpen ? 'btn-soft' : 'btn-secondary',
    ),
  );

  if (take && !staffReadOnly()) {
    headerActions.append(
      btn(
        store.review ? 'Back to full list' : 'Review uncounted',
        () => {
          store.review = !store.review;
          resetFilters();
          renderCounts(screen);
        },
        'btn-secondary',
      ),
    );

    const { left } = stockProgress(take.counts);
    const lockBtn = btn(
      store.state.locked ? 'Reopen period' : 'Confirm & lock',
      async () => {
        if (store.state.locked) {
          const reason = await openModal({
            title: 'Reopen confirmed period?',
            message: 'Reopening unlocks editing for this month and logs your reason in the immutable audit trail.',
            confirmText: 'Reopen & log',
            requireReason: true,
            reasonLabel: 'Reason for reopening (required)',
            reasonPlaceholder: 'e.g. Late dairy delivery order arrived',
          });
          if (!reason) return;
          store.state.correctionReason = reason;
        } else {
          const ok = await openModal({
            title: 'Confirm Month-End stock count?',
            message: 'Locking finalizes this period for COGS reporting. Any edits later require a logged reopen reason.',
            confirmText: 'Confirm & lock',
          });
          if (!ok) return;
        }
        const before = !!store.state.locked;
        store.state.locked = !before;
        touch();
        try {
          await flush();
          store.listeners.onRender();
        } catch (err) {
          store.state.locked = before;
          store.listeners.onNotice(err.message);
          store.listeners.onRender();
        }
      },
      store.state.locked ? 'btn-brass' : 'btn-primary',
      { id: 'confirm-take-btn', disabled: !store.state.locked && (!take.monthEnd || left > 0) },
    );
    headerActions.append(lockBtn);
  }

  const head = el(
    'div',
    { class: 'page-head' },
    el(
      'div',
      {},
      el(
        'div',
        { class: 'item-name-line' },
        el('h1', {}, take ? `Stock Take · ${take.date}` : 'Stock Count'),
        take?.monthEnd ? el('span', { class: 'badge badge-open' }, 'Month End') : null,
        store.state.locked ? el('span', { class: 'badge badge-locked' }, 'Locked') : null,
      ),
      el('p', { id: 'count-progress-text', class: 'tabular' }, take ? '' : 'Start a dated stock take to begin counting store inventory.'),
    ),
    headerActions,
  );

  const nodes = [head];
  if (takesDrawerOpen || !take) {
    nodes.push(renderTakesManager(screen));
  }

  if (!take) {
    nodes.push(
      el(
        'div',
        { class: 'card empty-state' },
        readOnly
          ? 'No stock takes have been recorded for this month yet.'
          : 'Pick a date above and select Start new take to begin counting.',
      ),
    );
    screen.replaceChildren(...nodes);
    return;
  }

  // Progress bar card
  const barFill = el('div', { id: 'count-progress-bar', class: 'progress-fill' });
  const progressCard = el(
    'div',
    { class: 'card card-pad mb-md' },
    el('div', { class: 'progress-track' }, barFill),
    !take.monthEnd && !store.state.locked
      ? el('p', { class: 'text-xs muted mt-sm' }, 'Open Stock takes above and mark one take as Month End before confirming the period.')
      : null,
  );
  nodes.push(progressCard);

  nodes.push(
    createProductList(store.catalog.items, (item, cb) => buildQuantityRow(item, 'counts', cb), {
      allowUncountedToggle: !store.review,
      forceUncounted: store.review,
    }),
  );

  screen.replaceChildren(...nodes);
  updateProgressUI();
}
