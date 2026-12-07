/** Movements View: visible 5-tab sub-bar, DO Summary Register, Gemini OCR Review, Transfers & Wastage. */
import { api, readPhoto, readPdfDataUrl } from '../api.js';
import {
  store,
  setKey,
  touch,
  periodEnd,
  defaultDate,
  resetFilters,
} from '../state.js';
import {
  el,
  btn,
  money,
  num,
  selectEl,
  quantityInput,
  createProductList,
  openModal,
} from '../components.js';
import { buildQuantityRow } from './counts.js';

const MOVEMENT_TABS = [
  ['purchases', 'Purchases (DO)'],
  ['transfersIn', 'Transfer In'],
  ['transfersOut', 'Transfer Out'],
  ['rawWaste', 'Raw Waste'],
  ['completedWaste', 'Completed Waste'],
];

function doTotalValue(doc) {
  return store.catalog.items.reduce((sum, it) => sum + (doc.items?.[it.id] || 0) * (it.purchasePrice || 0), 0);
}

async function scanPhoto(file, isPdf, screen) {
  const activePeriod = store.state;
  store.listeners.onNotice(isPdf ? 'Reading delivery order PDF with Gemini…' : 'Reading delivery order photo with Gemini…');
  try {
    const image = isPdf ? await readPdfDataUrl(file) : await readPhoto(file);
    if (store.state !== activePeriod) return;
    const result = await api('/api/ocr-do', 'POST', { image, month: store.state.month });
    if (store.state !== activePeriod) return;
    if (!result.lines?.length) {
      store.listeners.onNotice('No delivery items found. Choose a clearer photo or PDF of the delivery order.');
      return;
    }
    for (const line of result.lines) line.suggestedSku = line.sku || null;
    store.scanResult = result;
    store.listeners.onNotice('');
    resetFilters();
    renderMovements(screen);
  } catch (err) {
    store.listeners.onNotice(err.message);
  }
}

function renderScanReview(screen) {
  const result = store.scanResult;
  const inMonth = result.date && result.date.startsWith(store.state.month);
  const dateInput = el('input', {
    type: 'date',
    min: store.state.month + '-01',
    max: store.state.month + '-' + periodEnd(),
    value: inMonth ? result.date : defaultDate(),
    required: true,
    disabled: !!store.state.locked,
  });
  const soInput = el('input', {
    type: 'text',
    value: result.soNumber || '',
    placeholder: 'Enter SO number',
    maxlength: '128',
    autocomplete: 'off',
    disabled: !!store.state.locked,
  });

  const panel = el(
    'section',
    { class: 'ocr-panel' },
    el(
      'div',
      { class: 'item-top' },
      el(
        'div',
        {},
        el('span', { class: 'badge badge-open' }, 'Gemini OCR Draft'),
        el('h2', { class: 'mt-xs' }, 'Review scanned delivery order before saving'),
      ),
      result.supplier ? el('span', { class: 'text-xs muted' }, `Supplier: ${result.supplier}`) : null,
    ),
    result.date && !inMonth
      ? el('div', { class: 'alert alert-warning' }, `Document shows ${result.date} (outside ${store.state.month}). Confirm the receiving date below.`)
      : null,
    el(
      'div',
      { class: 'grid-2' },
      el('label', { class: 'field' }, el('span', {}, 'Date received'), dateInput),
      el('label', { class: 'field' }, el('span', {}, 'SO Number'), soInput),
    ),
  );

  const itemOptions = [['', 'Choose workbook item…'], ...store.catalog.items.map(it => [it.id, `${it.id} — ${it.name} (${it.unit})`])];
  const linesCard = el('div', { class: 'card' });

  for (const line of result.lines) {
    const lineRow = el('div', { class: 'ocr-line' });
    const badgeSlot = el('div', { class: 'item-name-line' });
    const noteEl = el('div', { class: 'text-xs muted' });
    const qtyInput = el('input', {
      type: 'number',
      min: '0',
      step: 'any',
      inputmode: 'decimal',
      value: line.quantity ?? '',
      'aria-label': `Quantity for ${line.name}`,
    });
    qtyInput.addEventListener('input', () => {
      line.quantity = qtyInput.value === '' ? null : qtyInput.valueAsNumber;
    });

    const itemSelect = selectEl(itemOptions, line.sku || '', val => {
      line.sku = val || null;
      line.learned = false;
      refreshLine();
    });

    function refreshLine() {
      const item = store.catalog.items.find(i => i.id === line.sku);
      const mismatch = Boolean(item && line.unitPrice != null && Math.abs(item.purchasePrice - line.unitPrice) > 0.01);
      lineRow.classList.toggle('is-mismatch', mismatch);
      badgeSlot.replaceChildren(
        el('span', { class: 'text-xs strong' }, `Printed: ${line.name}`),
        line.learned ? el('span', { class: 'badge badge-open' }, 'Learned alias') : null,
        mismatch ? el('span', { class: 'badge badge-warn' }, `Price differs (${money(line.unitPrice)} vs ${money(item.purchasePrice)})`) : null,
        !item ? el('span', { class: 'badge badge-danger' }, 'Select item') : null,
      );
      const printedParts = [
        line.quantity != null ? `${num(line.quantity)} ${line.unit || ''}`.trim() : null,
        line.unitPrice != null ? `@ ${money(line.unitPrice)}` : null,
      ].filter(Boolean);
      noteEl.textContent = item
        ? `Printed ${printedParts.join(' ')} — Workbook price: ${money(item.purchasePrice)} / ${item.unit}`
        : `Printed ${printedParts.join(' ')} — No automatic workbook match; choose the matching item above.`;
    }
    refreshLine();

    lineRow.append(
      badgeSlot,
      el(
        'div',
        { class: 'ocr-line-grid' },
        el('label', { class: 'field' }, el('span', {}, 'Workbook item'), itemSelect),
        el('label', { class: 'field' }, el('span', {}, 'Quantity received'), qtyInput),
      ),
      noteEl,
    );
    linesCard.append(lineRow);
  }

  panel.append(
    linesCard,
    el(
      'div',
      { class: 'row-actions' },
      btn(
        'Add to delivery orders',
        () => {
          const items = {};
          for (const line of result.lines) {
            if (!line.sku || line.quantity == null || !(line.quantity > 0)) continue;
            items[line.sku] = (items[line.sku] || 0) + line.quantity;
          }
          if (!Object.keys(items).length) {
            store.listeners.onNotice('Choose a workbook item and a quantity above zero for at least one line.');
            return;
          }
          if (!dateInput.reportValidity()) return;
          const learned = [];
          for (const line of result.lines) {
            if (line.sku && line.name && line.sku !== line.suggestedSku) {
              learned.push({ name: line.name, sku: line.sku });
            }
          }
          store.state.purchases.push({
            date: dateInput.value,
            soNumber: soInput.value.trim(),
            reference: result.supplier || soInput.value.trim(),
            items,
          });
          store.docIndex = store.state.purchases.length - 1;
          store.scanResult = null;
          if (learned.length) api('/api/aliases', 'POST', { aliases: learned }).catch(() => {});
          resetFilters();
          touch();
          renderMovements(screen);
        },
        'btn-primary',
      ),
      btn(
        'Discard scan',
        () => {
          store.scanResult = null;
          renderMovements(screen);
        },
        'btn-secondary',
      ),
    ),
  );
  return panel;
}

function renderPurchases(container, screen) {
  const docs = store.state.purchases;
  const locked = !!store.state.locked;
  const atLimit = docs.length >= 20;

  const photoInput = el('input', { type: 'file', accept: 'image/*', hidden: true });
  photoInput.addEventListener('change', () => {
    if (photoInput.files.length) scanPhoto(photoInput.files[0], false, screen);
    photoInput.value = '';
  });

  const pdfInput = el('input', { type: 'file', accept: '.pdf,application/pdf', hidden: true });
  pdfInput.addEventListener('change', () => {
    if (pdfInput.files.length) scanPhoto(pdfInput.files[0], true, screen);
    pdfInput.value = '';
  });

  const monthTotal = docs.reduce((sum, d) => sum + doTotalValue(d), 0);
  const head = el(
    'div',
    { class: 'page-head' },
    el('div', {}, el('h2', {}, 'Delivery Orders'), el('p', { class: 'tabular' }, `${docs.length} of 20 monthly DO slots used · Total ${money(monthTotal)}`)),
    el(
      'div',
      { class: 'page-actions' },
      btn('Scan DO photo', () => photoInput.click(), 'btn-primary', { disabled: locked || atLimit }),
      btn('Upload DO PDF', () => pdfInput.click(), 'btn-secondary', { disabled: locked || atLimit }),
      btn(
        '+ Manual DO',
        () => {
          docs.push({ date: defaultDate(), soNumber: '', reference: '', items: {} });
          store.docIndex = docs.length - 1;
          resetFilters();
          touch();
          renderMovements(screen);
        },
        'btn-secondary',
        { disabled: locked || atLimit },
      ),
      photoInput,
      pdfInput,
    ),
  );
  container.append(head);

  if (store.scanResult) {
    container.append(renderScanReview(screen));
  }

  if (!docs.length) {
    container.append(el('div', { class: 'card empty-state' }, 'No delivery orders recorded yet. Scan a DO photo/PDF or add a manual DO.'));
    return;
  }

  if (store.docIndex >= docs.length) store.docIndex = docs.length - 1;

  // Structured DO Register Summary Table
  const tbody = el('tbody');
  docs.forEach((d, idx) => {
    const itemCount = Object.keys(d.items || {}).length;
    const total = doTotalValue(d);
    const tr = el(
      'tr',
      {
        class: `is-clickable${idx === store.docIndex ? ' is-selected' : ''}`,
        onclick: () => {
          store.docIndex = idx;
          resetFilters();
          renderMovements(screen);
        },
      },
      el('td', { class: 'tabular text-xs muted' }, d.date),
      el('td', { class: 'tabular strong' }, d.soNumber || `DO #${idx + 1}`),
      el('td', { class: 'text-xs muted' }, d.reference || '—'),
      el('td', { class: 'num-col tabular text-xs' }, String(itemCount)),
      el('td', { class: 'num-col tabular strong' }, money(total)),
    );
    tbody.append(tr);
  });

  const registerCard = el(
    'div',
    { class: 'card mb-md' },
    el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'ledger-table' },
        el(
          'thead',
          {},
          el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'SO Number'), el('th', {}, 'Supplier / Ref'), el('th', { class: 'num-col' }, 'Lines'), el('th', { class: 'num-col' }, 'Order Value')),
        ),
        tbody,
      ),
    ),
  );
  container.append(registerCard);

  // Selected DO Detail Editor
  const doc = docs[store.docIndex];
  const valueBadge = el('span', { class: 'badge badge-open tabular' }, money(doTotalValue(doc)));
  const refreshDocTotal = () => {
    valueBadge.textContent = money(doTotalValue(doc));
  };

  const dateInput = el('input', {
    type: 'date',
    min: store.state.month + '-01',
    max: store.state.month + '-' + periodEnd(),
    value: doc.date,
    required: true,
    disabled: locked,
  });
  dateInput.addEventListener('change', () => {
    if (!dateInput.validity.valid) {
      dateInput.reportValidity();
      return;
    }
    doc.date = dateInput.value;
    touch();
    renderMovements(screen);
  });

  const soInput = el('input', {
    type: 'text',
    value: doc.soNumber || '',
    placeholder: 'e.g. 100-SO-2611-0142',
    maxlength: '128',
    autocomplete: 'off',
    disabled: locked,
  });
  soInput.addEventListener('input', () => {
    doc.soNumber = soInput.value.trim();
    touch();
  });

  const refInput = el('input', {
    type: 'text',
    value: doc.reference || '',
    placeholder: 'Supplier name or optional note',
    maxlength: '100',
    disabled: locked,
  });
  refInput.addEventListener('input', () => {
    setKey(doc, 'reference', refInput.value.trim());
    touch();
  });

  const editorCard = el(
    'div',
    { class: 'card card-pad stack-md mb-md' },
    el(
      'div',
      { class: 'item-top' },
      el('div', { class: 'item-name-line' }, el('h3', {}, `Editing DO #${store.docIndex + 1}`), valueBadge),
      btn(
        'Remove DO',
        async () => {
          const ok = await openModal({
            title: 'Remove this delivery order?',
            message: `This removes DO #${store.docIndex + 1} (${doc.soNumber || doc.date}) and all of its received item quantities.`,
            confirmText: 'Remove DO',
            danger: true,
          });
          if (!ok) return;
          docs.splice(store.docIndex, 1);
          store.docIndex = Math.max(0, store.docIndex - 1);
          touch();
          renderMovements(screen);
        },
        'btn-danger-outline btn-sm',
        { disabled: locked },
      ),
    ),
    el(
      'div',
      { class: 'grid-3' },
      el('label', { class: 'field' }, el('span', {}, 'Date received'), dateInput),
      el('label', { class: 'field' }, el('span', {}, 'SO Number'), soInput),
      el('label', { class: 'field' }, el('span', {}, 'Supplier / Reference'), refInput),
    ),
  );
  container.append(editorCard);

  container.append(
    createProductList(store.catalog.items, item => {
      const inp = quantityInput(`Quantity received for ${item.name}`, doc.items[item.id], val => {
        setKey(doc.items, item.id, val);
        touch();
        refreshDocTotal();
      });
      return el(
        'div',
        { class: 'item-row' },
        el(
          'div',
          { class: 'item-top' },
          el(
            'div',
            { class: 'min-w-0' },
            el('div', { class: 'item-name-line' }, el('span', { class: 'item-name' }, item.name), el('span', { class: 'badge badge-neutral tabular' }, item.id)),
            el('div', { class: 'item-meta' }, `${money(item.purchasePrice)} / ${item.unit}`),
          ),
        ),
        el('div', { class: 'qty-grid' }, el('label', { class: 'field' }, el('span', {}, `Quantity received (${item.unit})`), inp)),
      );
    }),
  );
}

function renderWaste(container, screen) {
  const days = periodEnd();
  if (store.wasteDay > days) store.wasteDay = 1;
  const daySelect = selectEl(
    Array.from({ length: days }, (_, i) => [i + 1, `Day ${i + 1} (${store.state.month}-${String(i + 1).padStart(2, '0')})`]),
    store.wasteDay,
    val => {
      store.wasteDay = Number(val);
      renderMovements(screen);
    },
  );

  container.append(
    el(
      'div',
      { class: 'card card-pad mb-md' },
      el('label', { class: 'field narrow-field' }, el('span', {}, 'Wastage day of month'), daySelect),
    ),
  );

  const lines = store.state[store.movement];
  const wasteItems = store.catalog[store.movement] || [];
  container.append(
    createProductList(wasteItems, item => {
      let record = lines.find(r => r.day === store.wasteDay && String(r.item) === String(item.id));
      const unavailable = Boolean(item.unavailable || item.price == null);
      const q = quantityInput(
        `${item.name} quantity wasted`,
        record?.qty,
        qty => {
          if (qty == null && record) {
            lines.splice(lines.indexOf(record), 1);
            record = null;
          } else if (qty != null && record) {
            record.qty = qty;
          } else if (qty != null) {
            record = { day: store.wasteDay, item: item.id, qty };
            lines.push(record);
          }
          touch();
        },
        { disabled: unavailable },
      );

      const row = el(
        'div',
        { class: 'item-row' },
        el('div', { class: 'item-name' }, item.name),
        el('div', { class: 'item-meta' }, `${item.category || 'Unclassified'} — ${money(item.price)} / ${item.unit || ''}`),
        el('div', { class: 'qty-grid' }, el('label', { class: 'field' }, el('span', {}, `Quantity wasted (${item.unit || 'unit'})`), q)),
      );
      if (unavailable) {
        row.append(
          el(
            'div',
            { class: 'text-xs muted mt-xs' },
            typeof item.unavailable === 'string' ? item.unavailable : 'Unavailable until the workbook price is confirmed.',
          ),
        );
      }
      return row;
    }),
  );
}

export function renderMovements(screen) {
  const allowedTabs = store.account.role === 'staff' ? MOVEMENT_TABS.slice(0, 1) : MOVEMENT_TABS;
  if (!allowedTabs.some(([id]) => id === store.movement)) {
    store.movement = 'purchases';
  }

  const head = el(
    'div',
    { class: 'page-head' },
    el('div', {}, el('h1', {}, 'Stock Movements'), el('p', {}, 'Record delivery orders, inter-outlet transfers, and daily wastage.')),
  );

  const subbar = el(
    'div',
    { class: 'subtabs', role: 'tablist', 'aria-label': 'Movement types' },
    ...allowedTabs.map(([id, labelText]) =>
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-current': String(store.movement === id),
          onclick: () => {
            store.movement = id;
            resetFilters();
            renderMovements(screen);
          },
        },
        labelText,
      ),
    ),
  );

  const body = el('div');
  if (store.movement === 'purchases') {
    renderPurchases(body, screen);
  } else if (store.movement === 'transfersIn' || store.movement === 'transfersOut') {
    body.append(createProductList(store.catalog.items, item => buildQuantityRow(item, store.movement)));
  } else {
    renderWaste(body, screen);
  }

  screen.replaceChildren(head, subbar, body);
}
