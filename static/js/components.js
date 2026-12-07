/** Pure-DOM UI primitives (zero innerHTML), searchable outlet combobox, modals, and filters. */
import { store, isCounted, currentTake, staffReadOnly } from './state.js';

export const byId = id => document.getElementById(id);

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === null || val === undefined || val === false) continue;
    if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2), val);
    } else if (key === 'class') {
      node.className = val;
    } else if (val === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

export function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== null && val !== undefined) node.setAttribute(key, String(val));
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}

export function svgIcon(pathD, extraAttrs = {}) {
  return svgEl(
    'svg',
    {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.8',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      ...extraAttrs,
    },
    svgEl('path', { d: pathD }),
  );
}

export const ROLE_LABELS = {
  admin: 'Administrator',
  area_manager: 'Area Manager',
  supervisor: 'Supervisor',
  staff: 'Staff',
};

const ACRONYMS = new Set(['KL', 'JB', 'TRX', 'IOI', 'KLCC', 'PJ', 'KK', 'MY', 'AEON', 'GSC', 'SS2', 'USJ', '1U']);

export function formatOutletShort(name) {
  if (!name) return 'Outlet Stock';
  return name
    .replace(/^CHAGEE MY\s+/i, '')
    .split(/\s+/)
    .map(word => {
      const upper = word.toUpperCase();
      if (ACRONYMS.has(upper)) return upper;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function formatMonthLabel(month) {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return '';
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' }).format(
    new Date(month + '-01T12:00:00'),
  );
}

export function formatTimestamp(unixSec) {
  if (!unixSec) return '';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(unixSec * 1000));
}

export const money = value =>
  value == null
    ? '—'
    : 'RM ' + Number(value).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const num = value =>
  value == null ? '—' : Number(value).toLocaleString('en-MY', { maximumFractionDigits: 4 });

export const percent = value => (value == null ? '—' : Number(value).toFixed(2) + '%');

export function btn(text, onClick, variant = 'btn-secondary', extra = {}) {
  return el('button', { type: 'button', class: `btn ${variant}`, onclick: onClick, ...extra }, text);
}

export function selectEl(options, selected, onChange, extra = {}) {
  const node = el('select', extra);
  for (const option of options) {
    const [value, text] = Array.isArray(option) ? option : [option, option];
    node.add(new Option(text, value, false, String(value) === String(selected)));
  }
  if (onChange) node.addEventListener('change', () => onChange(node.value));
  return node;
}

export function quantityInput(ariaLabel, value, onChange, { disabled = false } = {}) {
  const input = el('input', {
    type: 'number',
    min: '0',
    step: 'any',
    inputmode: 'decimal',
    placeholder: '—',
    'aria-label': ariaLabel,
  });
  input.disabled = disabled || !!store.state?.locked || staffReadOnly();
  input.value = value ?? '';
  input.addEventListener('input', () => {
    if (!input.validity.valid || (input.value && !Number.isFinite(input.valueAsNumber))) {
      store.listeners.onNotice('Enter a number of zero or more. Your previous valid amount is retained.');
      return;
    }
    store.listeners.onNotice('');
    onChange(input.value === '' ? null : input.valueAsNumber);
  });
  return input;
}

export function kvRow(labelText, valueText) {
  return el('div', { class: 'kv-row' }, el('dt', {}, labelText), el('dd', {}, valueText));
}

/**
 * Accessible in-app modal replacing window.confirm and window.prompt.
 * Resolves to:
 * - boolean (when requireReason is false)
 * - string | null (when requireReason is true)
 */
export function openModal({
  title,
  message,
  confirmText = 'Confirm',
  danger = false,
  requireReason = false,
  reasonLabel = 'Reason',
  reasonPlaceholder = '',
}) {
  return new Promise(resolve => {
    const dialog = byId('app-modal');
    const form = byId('app-modal-form');
    const titleEl = byId('app-modal-title');
    const msgEl = byId('app-modal-message');
    const inputWrap = byId('app-modal-input-wrap');
    const inputLabel = byId('app-modal-input-label');
    const inputEl = byId('app-modal-input');
    const cancelBtn = byId('app-modal-cancel');
    const confirmBtn = byId('app-modal-confirm');

    titleEl.textContent = title;
    msgEl.textContent = message;
    confirmBtn.textContent = confirmText;
    confirmBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;

    inputWrap.hidden = !requireReason;
    inputEl.required = !!requireReason;
    inputEl.value = '';
    if (requireReason) {
      inputLabel.textContent = reasonLabel;
      inputEl.placeholder = reasonPlaceholder;
    }

    let settled = false;
    function finish(val) {
      if (settled) return;
      settled = true;
      form.onsubmit = null;
      cancelBtn.onclick = null;
      dialog.oncancel = null;
      if (dialog.open) dialog.close();
      resolve(val);
    }

    cancelBtn.onclick = () => finish(requireReason ? null : false);
    dialog.oncancel = e => {
      e.preventDefault();
      finish(requireReason ? null : false);
    };
    form.onsubmit = e => {
      e.preventDefault();
      if (requireReason) {
        const cleaned = inputEl.value.trim();
        if (!cleaned) {
          inputEl.focus();
          return;
        }
        finish(cleaned);
      } else {
        finish(true);
      }
    };

    dialog.showModal();
    if (requireReason) inputEl.focus();
    else confirmBtn.focus();
  });
}

/**
 * Searchable Outlet Combobox / Picker for Desktop Rail and Mobile Top Bar.
 */
export function mountOutletPicker(container, { outlets, current, onSelect, compact = false }) {
  container.replaceChildren();
  const single = outlets.length <= 1;
  let open = false;
  let query = '';
  let highlightIdx = 0;

  const searchIcon = svgIcon('M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z', {
    width: '14',
    height: '14',
  });
  const chevronIcon = svgIcon('M6 9l6 6 6-6', { width: '14', height: '14' });

  const triggerText = el(
    'span',
    { class: 'outlet-trigger-text' },
    compact ? 'Switch' : formatOutletShort(current),
  );
  const trigger = el(
    'button',
    {
      type: 'button',
      class: compact ? 'outlet-trigger outlet-trigger-compact' : 'outlet-trigger',
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      disabled: single,
    },
    el('span', { class: 'outlet-trigger-inner' }, searchIcon, triggerText),
    single ? null : chevronIcon,
  );

  const popover = el('div', {
    class: compact ? 'outlet-popover outlet-popover-right' : 'outlet-popover',
    hidden: true,
    role: 'dialog',
    'aria-label': 'Search outlets',
  });

  const searchInput = el('input', {
    type: 'search',
    class: 'outlet-search-input',
    placeholder: `Search ${outlets.length} outlets…`,
    autocomplete: 'off',
    'aria-label': 'Search outlets',
  });
  const countLabel = el('span', {}, `${outlets.length} outlets`);
  const listEl = el('div', { class: 'outlet-popover-list', role: 'listbox' });

  popover.append(
    el('div', { class: 'outlet-popover-head' }, searchInput, el('div', { class: 'outlet-popover-meta' }, countLabel, el('span', {}, 'Esc to close'))),
    listEl,
  );

  function getMatches() {
    const term = query.trim().toLowerCase();
    if (!term) return outlets;
    return outlets.filter(name => {
      const short = formatOutletShort(name).toLowerCase();
      return name.toLowerCase().includes(term) || short.includes(term);
    });
  }

  function closePopover() {
    if (!open) return;
    open = false;
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', handleOutsideClick);
  }

  function handleOutsideClick(e) {
    if (!container.contains(e.target)) closePopover();
  }

  function renderList() {
    const matches = getMatches();
    highlightIdx = Math.max(0, Math.min(highlightIdx, matches.length - 1));
    countLabel.textContent = `${matches.length} of ${outlets.length} outlets`;
    listEl.replaceChildren();
    if (!matches.length) {
      listEl.append(el('div', { class: 'outlet-empty' }, `No outlets match "${query}".`));
      return;
    }
    matches.forEach((name, idx) => {
      const active = name === current;
      const option = el(
        'button',
        {
          type: 'button',
          role: 'option',
          'aria-selected': String(active),
          class: `outlet-option${active ? ' is-active' : ''}${idx === highlightIdx ? ' is-highlighted' : ''}`,
          onclick: () => {
            closePopover();
            if (name !== current) onSelect(name);
          },
        },
        el(
          'div',
          { class: 'min-w-0' },
          el('div', { class: 'outlet-option-name' }, formatOutletShort(name)),
          el('div', { class: 'outlet-option-raw' }, name),
        ),
        active ? el('span', { class: 'outlet-option-tag' }, 'Active') : null,
      );
      listEl.append(option);
    });
  }

  function openPopover() {
    if (single) return;
    open = true;
    query = '';
    searchInput.value = '';
    highlightIdx = 0;
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    renderList();
    searchInput.focus();
    document.addEventListener('pointerdown', handleOutsideClick);
  }

  trigger.addEventListener('click', () => {
    if (open) closePopover();
    else openPopover();
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    highlightIdx = 0;
    renderList();
  });

  searchInput.addEventListener('keydown', e => {
    const matches = getMatches();
    if (e.key === 'Escape') {
      e.preventDefault();
      closePopover();
      trigger.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (matches.length) {
        highlightIdx = (highlightIdx + 1) % matches.length;
        renderList();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (matches.length) {
        highlightIdx = (highlightIdx - 1 + matches.length) % matches.length;
        renderList();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (matches[highlightIdx]) {
        const chosen = matches[highlightIdx];
        closePopover();
        if (chosen !== current) onSelect(chosen);
      }
    }
  });

  if (!compact) {
    container.append(
      el('div', { class: 'outlet-picker-label' }, el('span', {}, 'Active outlet'), el('span', { class: 'tabular' }, String(outlets.length))),
    );
  }
  container.append(trigger, popover);
}

/**
 * Filterable product list with search, category filter chips, optional uncounted-only toggle.
 */
export function createProductList(items, rowMaker, { allowUncountedToggle = false, forceUncounted = false } = {}) {
  const wrap = el('div');
  const region = el('div');
  const categories = [...new Set(items.map(it => it.category || 'Unclassified'))].sort();

  const search = el('input', {
    type: 'search',
    class: 'search-input',
    placeholder: 'Search item name or SKU code…',
    value: store.filterQuery,
    'aria-label': 'Find an item',
  });

  const filterBar = el('div', { class: 'filter-bar' }, search);
  let uncountedBtn = null;

  function updateUncountedLabel() {
    if (!uncountedBtn) return;
    const counts = currentTake()?.counts || {};
    const left = items.filter(it => !isCounted(it.id, counts)).length;
    uncountedBtn.textContent = `Uncounted only (${left})`;
    uncountedBtn.setAttribute('aria-pressed', String(store.filterUncounted));
    uncountedBtn.className = `btn ${store.filterUncounted ? 'btn-primary' : 'btn-secondary'}`;
  }

  if (allowUncountedToggle && !forceUncounted) {
    uncountedBtn = el('button', {
      type: 'button',
      onclick: () => {
        store.filterUncounted = !store.filterUncounted;
        store.filterLimit = 25;
        updateUncountedLabel();
        draw();
      },
    });
    updateUncountedLabel();
    filterBar.append(uncountedBtn);
  }

  const chipStrip = el('div', { class: 'chip-strip', role: 'group', 'aria-label': 'Filter by category' });
  function renderChips() {
    chipStrip.replaceChildren();
    for (const cat of ['', ...categories]) {
      const chip = el(
        'button',
        {
          type: 'button',
          class: 'chip',
          'aria-pressed': String(store.filterGroup === cat),
          onclick: () => {
            store.filterGroup = cat;
            store.filterLimit = 25;
            renderChips();
            draw();
          },
        },
        cat || 'All categories',
      );
      chipStrip.append(chip);
    }
  }
  renderChips();

  search.addEventListener('input', () => {
    store.filterQuery = search.value;
    store.filterLimit = 25;
    draw();
  });

  function draw() {
    const term = store.filterQuery.trim().toLowerCase();
    const counts = currentTake()?.counts || {};
    const hideCounted = forceUncounted || store.filterUncounted;
    const matches = items.filter(item => {
      const cat = item.category || 'Unclassified';
      if (store.filterGroup && cat !== store.filterGroup) return false;
      if (hideCounted && isCounted(item.id, counts)) return false;
      if (term && !(item.name + ' ' + item.id + ' ' + (item.spec || '')).toLowerCase().includes(term)) return false;
      return true;
    });

    const sheet = el('div', { class: 'card' });
    for (const item of matches.slice(0, store.filterLimit)) {
      sheet.append(rowMaker(item, updateUncountedLabel));
    }
    if (!matches.length) {
      sheet.append(
        el(
          'div',
          { class: 'empty-state' },
          hideCounted ? 'All matching items have been counted.' : 'No items match your current filter.',
        ),
      );
    }

    const metaLine = el(
      'div',
      { class: 'text-xs muted tabular mb-sm' },
      `${matches.length} ${matches.length === 1 ? 'item' : 'items'}`,
    );
    region.replaceChildren(metaLine, sheet);
    if (matches.length > store.filterLimit) {
      region.append(
        el(
          'div',
          { class: 'mt-md text-center' },
          btn(
            `Show more (${matches.length - store.filterLimit} remaining)`,
            () => {
              store.filterLimit += 35;
              draw();
            },
            'btn-secondary',
          ),
        ),
      );
    }
  }

  draw();
  wrap.append(filterBar, chipStrip, region);
  return wrap;
}
