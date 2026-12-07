/** COGS Executive Dashboard, Multi-Outlet Comparison, Trend Chart, and Carry-Forward B/F. */
import { api } from '../api.js';
import { store, setKey, touch, stockProgress, loadPeriod } from '../state.js';
import {
  el,
  svgEl,
  btn,
  byId,
  money,
  num,
  percent,
  quantityInput,
  kvRow,
  formatOutletShort,
  formatMonthLabel,
  openModal,
} from '../components.js';

let reportTimer = null;

function buildTrendSvg(points) {
  const valid = points.filter(p => p.cogsPercent != null);
  if (!valid.length) {
    return el('div', { class: 'empty-state' }, 'Save at least one month with Actual Net Sales to display the COGS % trend.');
  }
  const w = 360;
  const h = 132;
  const padX = 36;
  const padY = 26;
  const vals = valid.map(p => p.cogsPercent);
  const minV = Math.max(0, Math.min(...vals, 25) - 2);
  const maxV = Math.max(...vals, 30) + 2;
  const span = Math.max(maxV - minV, 1);
  const xAt = i => (valid.length === 1 ? w / 2 : padX + (i / (valid.length - 1)) * (w - padX * 2));
  const yAt = v => h - padY - ((v - minV) / span) * (h - padY * 2);

  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'trend-svg', role: 'img', 'aria-label': 'Monthly COGS percentage trend' });
  const refY = yAt(28);
  if (refY >= 14 && refY <= h - 18) {
    svg.append(
      svgEl('line', { x1: 16, y1: refY.toFixed(1), x2: w - 16, y2: refY.toFixed(1), stroke: '#B57C24', 'stroke-dasharray': '4 3', 'stroke-width': '1' }),
      svgEl('text', { x: w - 18, y: (refY - 5).toFixed(1), 'text-anchor': 'end', 'font-size': '10', fill: '#B57C24', 'font-weight': '600' }, 'Ref 28.0%'),
    );
  }
  if (valid.length > 1) {
    const pts = valid.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.cogsPercent).toFixed(1)}`).join(' ');
    svg.append(svgEl('polyline', { fill: 'none', stroke: '#165C47', 'stroke-width': '2.5', points: pts }));
  }
  valid.forEach((p, i) => {
    const cx = xAt(i).toFixed(1);
    const cy = yAt(p.cogsPercent).toFixed(1);
    const shortM = formatMonthLabel(p.month).split(' ')[0];
    svg.append(
      svgEl('circle', { cx, cy, r: '4', fill: '#0D3B2E' }),
      svgEl('text', { x: cx, y: (Number(cy) - 9).toFixed(1), 'text-anchor': 'middle', 'font-size': '10.5', 'font-weight': '600', fill: '#111E1A' }, p.cogsPercent.toFixed(1) + '%'),
      svgEl('text', { x: cx, y: String(h - 6), 'text-anchor': 'middle', 'font-size': '10.5', fill: '#52665F' }, shortM),
    );
  });
  return svg;
}

function renderComparisonView(container, overview) {
  const rows = overview?.outlets || [];
  const card = el('div', { class: 'card' });
  card.append(
    el(
      'div',
      { class: 'card-head' },
      el('h2', {}, `Outlet Comparison — ${formatMonthLabel(store.state.month)}`),
      el('span', { class: 'text-xs muted' }, `${rows.length} outlet(s) with saved data`),
    ),
  );
  if (!rows.length) {
    card.append(el('div', { class: 'empty-state' }, 'No outlets have saved data for this reporting month yet.'));
    container.replaceChildren(card);
    return;
  }

  const tbody = el('tbody');
  for (const row of rows) {
    const pctDone = row.totalItems ? Math.round((row.countedItems / row.totalItems) * 100) : 0;
    const progressFill = el('div', { class: 'progress-fill' });
    progressFill.style.width = `${pctDone}%`;

    const cogsClass = row.cogsPercent != null && row.cogsPercent > 28 ? 'num-col tabular strong cogs-high' : 'num-col tabular strong cogs-ok';
    const tr = el(
      'tr',
      {
        class: `is-clickable${row.outlet === store.state.outlet ? ' is-selected' : ''}`,
        onclick: () => {
          store.cogsView = 'outlet';
          loadPeriod(row.outlet, store.state.month);
        },
      },
      el('td', { class: 'strong' }, formatOutletShort(row.outlet)),
      el('td', { class: 'num-col tabular' }, money(row.actualSales)),
      el('td', { class: cogsClass }, percent(row.cogsPercent)),
      el('td', { class: 'num-col tabular' }, percent(row.wastagePercent)),
      el(
        'td',
        {},
        el(
          'div',
          { class: 'mini-progress' },
          el('div', { class: 'progress-track mini-track' }, progressFill),
          el('span', { class: 'text-xs muted tabular' }, `${row.countedItems}/${row.totalItems}`),
        ),
      ),
      el(
        'td',
        { class: 'num-col' },
        el('span', { class: `badge ${row.locked ? 'badge-open' : 'badge-warn'}` }, row.locked ? 'Confirmed' : 'In progress'),
      ),
    );
    tbody.append(tr);
  }

  const table = el(
    'table',
    { class: 'ledger-table' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', {}, 'Outlet'),
        el('th', { class: 'num-col' }, 'Net Sales'),
        el('th', { class: 'num-col' }, 'COGS %'),
        el('th', { class: 'num-col' }, 'Wastage %'),
        el('th', {}, 'Count Progress'),
        el('th', { class: 'num-col' }, 'Status'),
      ),
    ),
    tbody,
  );
  card.append(el('div', { class: 'table-wrap' }, table));
  container.replaceChildren(card);
}

function renderOutletReport(reportBox, rep, overview) {
  const t = rep.totals;
  const { left } = stockProgress();
  const cogsVal = rep.cogsPercent;
  const statusPill =
    cogsVal == null
      ? el('span', { class: 'hero-pill hero-pill-warn' }, 'Enter Net Sales')
      : cogsVal > 28
        ? el('span', { class: 'hero-pill hero-pill-danger' }, 'Above 28% ref')
        : el('span', { class: 'hero-pill' }, 'On track');

  const targetPct =
    store.state.sales != null && store.state.target
      ? `${((store.state.sales / store.state.target) * 100).toFixed(1)}% of target`
      : 'No target entered';

  const hero = el(
    'section',
    { class: 'hero-ledger' },
    el(
      'div',
      { class: 'hero-top' },
      el(
        'div',
        {},
        el('div', { class: 'hero-kicker' }, store.state.locked ? 'Confirmed COGS' : 'Estimated COGS'),
        el('div', { class: 'hero-figure tabular' }, percent(cogsVal)),
        el(
          'div',
          { class: 'hero-meta' },
          statusPill,
          left ? el('span', {}, `${left} ${left === 1 ? 'item' : 'items'} left to count`) : el('span', {}, 'All catalog items counted'),
        ),
      ),
      el(
        'div',
        { class: 'hero-kpis' },
        el('div', {}, el('div', { class: 'hero-kpi-label' }, 'Actual Net Sales'), el('div', { class: 'hero-kpi-val tabular' }, money(rep.actualNetSales)), el('div', { class: 'hero-kpi-sub tabular' }, targetPct)),
        el('div', {}, el('div', { class: 'hero-kpi-label' }, 'Total Usage'), el('div', { class: 'hero-kpi-val tabular' }, money(t.usage)), el('div', { class: 'hero-kpi-sub tabular' }, `${money(rep.averageDailyUsage)} / day`)),
        el('div', {}, el('div', { class: 'hero-kpi-label' }, 'Total Wastage'), el('div', { class: 'hero-kpi-val tabular hero-kpi-warn' }, percent(rep.wastagePercent)), el('div', { class: 'hero-kpi-sub tabular' }, money(t.wastage))),
        el('div', {}, el('div', { class: 'hero-kpi-label' }, 'Stock Holding'), el('div', { class: 'hero-kpi-val tabular' }, rep.stockHoldingDays != null ? `${num(Number(rep.stockHoldingDays.toFixed(1)))} days` : '—'), el('div', { class: 'hero-kpi-sub tabular' }, `Closing ${money(t.closing)}`)),
      ),
    ),
    el(
      'div',
      { class: 'equation-strip' },
      el('div', { class: 'eq-box' }, el('div', { class: 'eq-label' }, 'Opening (B/F)'), el('div', { class: 'eq-val tabular' }, money(t.opening))),
      el('div', { class: 'eq-box' }, el('div', { class: 'eq-label' }, '+ Purchases (DO)'), el('div', { class: 'eq-val tabular' }, money(t.purchases))),
      el('div', { class: 'eq-box' }, el('div', { class: 'eq-label' }, '+ Transfer In'), el('div', { class: 'eq-val tabular' }, money(t.transferIn))),
      el('div', { class: 'eq-box' }, el('div', { class: 'eq-label' }, '− Transfer Out'), el('div', { class: 'eq-val tabular' }, money(t.transferOut))),
      el('div', { class: 'eq-box' }, el('div', { class: 'eq-label' }, '− Closing (EOM)'), el('div', { class: 'eq-val tabular' }, money(t.closing))),
      el('div', { class: 'eq-box eq-box-result' }, el('div', { class: 'eq-label' }, '= Total Usage'), el('div', { class: 'eq-val tabular' }, money(t.usage))),
    ),
  );

  // Category Breakdown Card (Bars + Expandable Ledger)
  const sortedCats = [...rep.categories].sort((a, b) => Math.abs(b.usage) - Math.abs(a.usage));
  const maxUsage = Math.max(1, ...sortedCats.map(c => Math.max(0, c.usage)));
  const bars = el('div', { class: 'cat-bar-list' });
  for (const c of sortedCats) {
    const widthPct = c.usage > 0 ? Math.max(3, Math.round((c.usage / maxUsage) * 100)) : 0;
    const fill = el('div', { class: 'cat-bar-fill' });
    fill.style.width = `${widthPct}%`;
    const shareText = rep.actualNetSales ? ` (${((c.usage / rep.actualNetSales) * 100).toFixed(1)}% sales)` : '';
    const wasteSpan = c.wastage > 0 ? el('span', { class: 'waste-inline' }, `  Waste ${money(c.wastage)}`) : null;
    bars.append(
      el(
        'div',
        {},
        el(
          'div',
          { class: 'cat-bar-head' },
          el('span', { class: 'strong' }, c.category),
          el('span', { class: 'tabular muted' }, el('strong', { class: 'ink-text' }, money(c.usage)), shareText, wasteSpan),
        ),
        el('div', { class: 'cat-bar-track' }, fill),
      ),
    );
  }

  const folds = rep.categories.map(c =>
    el(
      'details',
      { class: 'ledger-fold' },
      el('summary', {}, el('span', {}, c.category), el('span', { class: 'tabular muted text-xs' }, `Usage ${money(c.usage)}`)),
      el(
        'div',
        { class: 'fold-body' },
        el(
          'dl',
          {},
          kvRow('Opening stock (B/F)', money(c.opening)),
          kvRow('Purchases (DO)', money(c.purchases)),
          kvRow('Transfer In', money(c.transferIn)),
          kvRow('Transfer Out', money(c.transferOut)),
          kvRow('Closing stock (EOM)', money(c.closing)),
          kvRow('Total usage', money(c.usage)),
          kvRow('Wastage', money(c.wastage)),
        ),
      ),
    ),
  );

  const catCard = el(
    'div',
    { class: 'card col-7' },
    el('div', { class: 'card-head' }, el('h2', {}, 'Usage & Wastage by Category'), el('span', { class: 'text-xs muted' }, 'Sorted by RM spend')),
    el('div', { class: 'card-pad' }, bars),
    el('div', {}, ...folds),
  );

  // Right Column: Sales & Opening Inputs + Trend Card
  const salesInputs = el(
    'div',
    { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', {}, 'Sales, Target & Adjustments')),
    el(
      'div',
      { class: 'card-pad stack-md' },
      el(
        'div',
        { class: 'grid-2' },
        el(
          'label',
          { class: 'field' },
          el('span', {}, 'Actual Net Sales (RM)'),
          quantityInput('Actual Net Sales (RM)', store.state.sales, value => {
            setKey(store.state, 'sales', value);
            touch();
            scheduleReport(reportBox);
          }),
        ),
        el(
          'label',
          { class: 'field' },
          el('span', {}, 'Target Net Sales (RM)'),
          quantityInput('Target Net Sales (RM)', store.state.target, value => {
            setKey(store.state, 'target', value);
            touch();
            scheduleReport(reportBox);
          }),
        ),
      ),
      el(
        'label',
        { class: 'field' },
        el('span', {}, 'Expired Packaging Materials (RM)'),
        quantityInput('Expired packaging value (RM)', store.state.expiredPackaging, value => {
          setKey(store.state, 'expiredPackaging', value);
          touch();
          scheduleReport(reportBox);
        }),
      ),
      el(
        'details',
        { class: 'ledger-fold fold-bordered' },
        el('summary', {}, el('span', {}, 'Opening stock (B/F) by category'), el('span', { class: 'tabular muted text-xs' }, money(t.opening))),
        el(
          'div',
          { class: 'fold-body grid-2' },
          ...store.catalog.categories.map(category =>
            el(
              'label',
              { class: 'field' },
              el('span', {}, category),
              quantityInput(`${category} opening stock value`, store.state.opening[category], value => {
                setKey(store.state.opening, category, value);
                touch();
                scheduleReport(reportBox);
              }),
            ),
          ),
        ),
      ),
    ),
  );

  const trendCard = el(
    'div',
    { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', {}, 'COGS % Trend'), el('span', { class: 'text-xs muted' }, 'Up to 6 recent months')),
    el('div', { class: 'card-pad' }, buildTrendSvg(overview?.trend || [])),
  );

  const rightCol = el('div', { class: 'col-5 stack-lg' }, salesInputs, trendCard);

  reportBox.replaceChildren(hero, el('div', { class: 'grid-12' }, catCard, rightCol));
}

function scheduleReport(reportBox, delay = 250) {
  clearTimeout(reportTimer);
  const token = ++store.reportToken;
  reportTimer = setTimeout(async () => {
    if (store.tab !== 'cogs' || token !== store.reportToken) return;
    try {
      const canOverview = store.account.role !== 'staff';
      const [rep, overview] = await Promise.all([
        store.lastReport || api('/api/report', 'POST', { state: store.state }),
        canOverview
          ? store.lastOverview ||
            api('/api/overview?' + new URLSearchParams({ month: store.state.month, outlet: store.state.outlet })).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (token !== store.reportToken || !reportBox.isConnected) return;
      store.lastReport = rep;
      store.lastOverview = overview;
      if (store.cogsView === 'compare' && overview?.canCompare) {
        renderComparisonView(reportBox, overview);
      } else {
        store.cogsView = 'outlet';
        renderOutletReport(reportBox, rep, overview);
      }
    } catch (err) {
      if (token === store.reportToken && reportBox.isConnected) {
        reportBox.replaceChildren(
          el('div', { class: 'alert alert-danger' }, el('span', {}, err.message), btn('Retry report', () => scheduleReport(reportBox, 0), 'btn-secondary btn-sm')),
        );
      }
    }
  }, delay);
}

export function renderCogs(screen) {
  const canCompare = store.account.role === 'admin' || store.account.role === 'area_manager';
  const canEdit = store.account.role !== 'staff' && !store.state.locked;

  const actions = el('div', { class: 'page-actions' });
  if (canCompare) {
    const seg = el(
      'div',
      { class: 'segmented', role: 'group', 'aria-label': 'Dashboard scope' },
      el(
        'button',
        {
          type: 'button',
          'aria-pressed': String(store.cogsView === 'outlet'),
          onclick: () => {
            store.cogsView = 'outlet';
            renderCogs(screen);
          },
        },
        'This outlet',
      ),
      el(
        'button',
        {
          type: 'button',
          'aria-pressed': String(store.cogsView === 'compare'),
          onclick: () => {
            store.cogsView = 'compare';
            renderCogs(screen);
          },
        },
        'All outlets',
      ),
    );
    actions.append(seg);
  }

  if (canEdit) {
    actions.append(
      btn(
        'Carry forward previous EOM',
        async () => {
          try {
            const data = await api('/api/carry-forward', 'POST', {
              outlet: store.state.outlet,
              month: store.state.month,
            });
            const ok = await openModal({
              title: `Load ${formatMonthLabel(data.sourceMonth)} closing balances?`,
              message: `This will populate Opening (B/F) across 8 categories totaling ${money(data.total)}.${data.sourceLocked ? '' : ' Note: previous month is not locked yet.'}`,
              confirmText: 'Apply as Opening (B/F)',
            });
            if (!ok) return;
            store.state.opening = {};
            for (const [cat, val] of Object.entries(data.opening)) {
              if (val > 0) store.state.opening[cat] = val;
            }
            touch();
            store.listeners.onNotice(`Opening balances loaded from ${formatMonthLabel(data.sourceMonth)} (${money(data.total)}).`);
            renderCogs(screen);
          } catch (err) {
            store.listeners.onNotice(err.message);
          }
        },
        'btn-secondary',
      ),
    );
  }

  const head = el(
    'div',
    { class: 'page-head' },
    el('div', {}, el('h1', {}, 'Monthly COGS Ledger'), el('p', {}, 'Live cost of goods, category spend, and wastage synced to the workbook formulas.')),
    actions,
  );

  const reportBox = el('div', { id: 'report', 'aria-live': 'polite' }, el('div', { class: 'empty-state' }, 'Calculating COGS report…'));
  screen.replaceChildren(head, reportBox);
  scheduleReport(reportBox, 0);
}
