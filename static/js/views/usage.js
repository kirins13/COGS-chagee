/** Stock Usage Variance View across dated stock takes plus deliveries received in between. */
import { store, isCounted } from '../state.js';
import { el, money, num, createProductList } from '../components.js';

export function renderUsage(screen) {
  const head = el(
    'div',
    { class: 'page-head' },
    el('div', {}, el('h1', {}, 'Stock Usage'), el('p', {}, 'Automatic usage variance between dated stock takes plus deliveries received in between.')),
  );

  const takes = [...(store.state.stockTakes || [])].sort((a, b) => a.date.localeCompare(b.date));
  if (!takes.length) {
    screen.replaceChildren(head, el('div', { class: 'card empty-state' }, 'Start a dated stock take in Stock Count to review usage variance.'));
    return;
  }

  const items = store.catalog.items.filter(item => takes.some(take => isCounted(item.id, take.counts)));
  if (!items.length) {
    screen.replaceChildren(head, el('div', { class: 'card empty-state' }, 'Count at least one item in Stock Count to see usage calculations here.'));
    return;
  }

  const list = createProductList(items, item => {
    const row = el(
      'div',
      { class: 'item-row stack-sm' },
      el(
        'div',
        { class: 'item-name-line' },
        el('span', { class: 'item-name' }, item.name),
        el('span', { class: 'badge badge-neutral tabular' }, item.id),
        el('span', { class: 'text-xs muted' }, item.unit),
      ),
    );

    let prev = null;
    for (const take of takes) {
      if (!isCounted(item.id, take.counts)) continue;
      const entry = take.counts[item.id];
      const qty = item.fields.reduce((sum, f) => sum + (entry[f.key] ?? 0) * f.factor, 0);
      row.append(
        el(
          'div',
          { class: 'kv-row' },
          el('dt', {}, `${take.date}${take.monthEnd ? ' (Month End)' : ''}`),
          el('dd', { class: 'tabular' }, `${num(qty)} ${item.unit} · ${money(qty * item.price)}`),
        ),
      );
      if (prev) {
        const received = (store.state.purchases || [])
          .filter(d => d.date > prev.date && d.date <= take.date)
          .reduce((sum, d) => sum + (d.items?.[item.id] ?? 0), 0);
        const usage = prev.qty + received - qty;
        row.append(
          el(
            'div',
            { class: 'usage-formula tabular text-xs' },
            `${prev.date} → ${take.date}: ${num(prev.qty)} prev + ${num(received)} received − ${num(qty)} current = `,
            el('strong', {}, `${num(usage)} ${item.unit} (${money(usage * item.price)})`),
          ),
        );
      }
      prev = { date: take.date, qty };
    }
    return row;
  });

  screen.replaceChildren(head, list);
}
