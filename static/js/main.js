/** Application bootstrap, authentication, persistent rail + mobile shell, and view routing. */
import { api } from './api.js';
import { store, flush, loadPeriod, downloadDraft, resetFilters } from './state.js';
import {
  byId,
  el,
  btn,
  svgIcon,
  ROLE_LABELS,
  formatOutletShort,
  formatMonthLabel,
  mountOutletPicker,
} from './components.js';
import { renderCogs } from './views/cogs.js';
import { renderCounts } from './views/counts.js';
import { renderMovements } from './views/movements.js';
import { renderUsage } from './views/usage.js';
import { renderExport } from './views/export.js';
import { renderUsers } from './views/users.js';

let authMode = 'login';

const NAV_DEFS = [
  { id: 'cogs', label: 'COGS Dashboard', short: 'COGS', icon: 'M3 13h4v8H3v-8zm7-6h4v14h-4V7zm7-4h4v18h-4V3z' },
  { id: 'counts', label: 'Stock Count', short: 'Count', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4' },
  { id: 'movements', label: 'Movements & DO', short: 'Moves', icon: 'M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4' },
  { id: 'usage', label: 'Stock Usage', short: 'Usage', icon: 'M13 7h8m0 0v8m0-8l-8 8-4-4-6 6' },
  { id: 'export', label: 'Export & Audit', short: 'Export', icon: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4', hideForStaff: true },
  { id: 'users', label: 'Users & Access', short: 'Users', icon: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197', adminOnly: true },
];

function visibleNavItems() {
  const role = store.account?.role;
  return NAV_DEFS.filter(item => {
    if (item.adminOnly && role !== 'admin') return false;
    if (item.hideForStaff && role === 'staff') return false;
    return true;
  });
}

function showNotice(text) {
  const box = byId('notice');
  if (!text) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.textContent = text;
  box.hidden = false;
}

function showStatus(text, tone = 'ok') {
  const statusEl = byId('save-status');
  const dot = byId('save-dot');
  if (statusEl) statusEl.textContent = text;
  if (dot) {
    dot.className = 'status-dot' + (tone === 'dirty' ? ' is-dirty' : tone === 'error' ? ' is-error' : '');
  }
  const mobSub = byId('mobile-period-sub');
  if (mobSub && store.state) {
    mobSub.textContent = `${formatMonthLabel(store.state.month)} · ${store.state.locked ? 'Locked' : text}`;
  }
}

function showRecovery(err) {
  const box = byId('recovery');
  if (!err) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const actions = el('div', { class: 'row-actions' });
  if (store.conflicted) {
    actions.append(
      btn('Download local draft', () => downloadDraft(), 'btn-secondary btn-sm'),
      btn('Reload latest copy', () => location.reload(), 'btn-primary btn-sm'),
    );
  } else {
    actions.append(btn('Retry saving', () => flush().catch(() => {}), 'btn-primary btn-sm'));
  }
  box.replaceChildren(el('span', {}, err.message), actions);
  box.hidden = false;
}

function syncHeaderAndPickers() {
  if (!store.state || !store.catalog) return;
  const outlet = store.state.outlet;
  const month = store.state.month;

  byId('ribbon-outlet').textContent = outlet;
  byId('ribbon-month').textContent = formatMonthLabel(month);
  const badge = byId('ribbon-status-badge');
  badge.textContent = store.state.locked ? 'Locked' : 'Open period';
  badge.className = `badge ${store.state.locked ? 'badge-locked' : 'badge-open'}`;

  byId('mobile-outlet-title').textContent = formatOutletShort(outlet);
  byId('mobile-period-sub').textContent = `${formatMonthLabel(month)} · ${store.state.locked ? 'Locked' : 'Saved'}`;
  byId('month-desktop').value = month;
  byId('month-mobile').value = month;

  const onOutletPick = async nextOutlet => {
    const ok = await loadPeriod(nextOutlet, store.state.month);
    if (ok) syncHeaderAndPickers();
  };

  mountOutletPicker(byId('rail-outlet-mount'), {
    outlets: store.catalog.outlets,
    current: outlet,
    onSelect: onOutletPick,
    compact: false,
  });

  mountOutletPicker(byId('mobile-outlet-mount'), {
    outlets: store.catalog.outlets,
    current: outlet,
    onSelect: onOutletPick,
    compact: true,
  });
}

function renderNav() {
  const items = visibleNavItems();
  if (!items.some(it => it.id === store.tab)) {
    store.tab = items[0].id;
  }

  const railNav = byId('rail-nav');
  railNav.replaceChildren(
    ...items.map(it =>
      el(
        'button',
        {
          type: 'button',
          class: 'rail-nav-btn',
          'aria-current': store.tab === it.id ? 'page' : null,
          onclick: () => switchTab(it.id),
        },
        svgIcon(it.icon),
        el('span', {}, it.label),
      ),
    ),
  );

  // Mobile bottom bar holds up to 5 primary thumb-zone tabs (remaining views available in Mobile Sheet)
  const mobilePrimary = items.slice(0, 5);
  const bottomNav = byId('mobile-bottom-nav');
  bottomNav.replaceChildren(
    ...mobilePrimary.map(it =>
      el(
        'button',
        {
          type: 'button',
          class: 'bottom-nav-btn',
          'aria-current': store.tab === it.id ? 'page' : null,
          onclick: () => switchTab(it.id),
        },
        svgIcon(it.icon),
        el('span', {}, it.short),
      ),
    ),
  );

  byId('mobile-users-btn').hidden = store.account.role !== 'admin';
  byId('mobile-export-btn').hidden = store.account.role === 'staff';
}

function switchTab(nextTab) {
  if (!store.state) return;
  store.tab = nextTab;
  store.review = false;
  resetFilters();
  renderAll();
}

function renderAll() {
  store.reportToken++;
  syncHeaderAndPickers();
  renderNav();
  const screen = byId('screen');
  if (store.tab === 'cogs') renderCogs(screen);
  else if (store.tab === 'counts') renderCounts(screen);
  else if (store.tab === 'movements') renderMovements(screen);
  else if (store.tab === 'usage') renderUsage(screen);
  else if (store.tab === 'export' && store.account.role !== 'staff') renderExport(screen);
  else if (store.tab === 'users' && store.account.role === 'admin') renderUsers(screen);
}

function showScreen(id) {
  for (const s of ['boot-screen', 'login', 'password-screen', 'workspace']) {
    byId(s).hidden = s !== id;
  }
}

function showLogin(mode, remoteSetup = false) {
  authMode = mode;
  showScreen('login');
  const form = byId('login-form');
  const username = form.elements.username;
  const password = form.elements.password;
  const submit = byId('login-submit');
  username.readOnly = mode === 'setup';
  if (mode === 'setup') {
    username.value = 'admin';
    byId('login-title').textContent = 'Set up Outlet Stock';
    byId('login-desc').textContent = 'Create the owner administrator password (12 to 256 characters).';
    submit.textContent = 'Create owner account';
    password.minLength = 12;
    password.autocomplete = 'new-password';
  } else {
    byId('login-title').textContent = 'Sign in to Outlet Stock';
    byId('login-desc').textContent = remoteSetup
      ? 'Complete initial owner setup on the server computer before signing in here.'
      : 'Enter your outlet credentials to count stock, scan DOs, and review COGS.';
    submit.textContent = 'Sign in';
    password.minLength = 1;
    password.autocomplete = 'current-password';
  }
  submit.disabled = remoteSetup;
  password.disabled = remoteSetup;
}

function showPasswordScreen() {
  showScreen('password-screen');
  byId('password-notice').hidden = true;
  byId('cancel-password').hidden = !!store.account?.mustChangePassword;
  byId('password-form').reset();
  byId('password-form').elements.current.focus();
}

async function startWorkspace() {
  store.catalog = await api('/api/catalog');
  if (!store.catalog.outlets?.length) {
    throw new Error('The workbook contains no selectable outlets.');
  }
  byId('rail-username').textContent = store.account.username;
  byId('rail-role').textContent = ROLE_LABELS[store.account.role] || store.account.role;
  byId('mobile-username').textContent = store.account.username;
  byId('mobile-role').textContent = ROLE_LABELS[store.account.role] || store.account.role;

  // Staff lands directly on Movements (DO entry); others land on COGS Dashboard
  store.tab = store.account.role === 'staff' ? 'movements' : 'cogs';
  const initialMonth = store.catalog.month || new Date().toISOString().slice(0, 7);
  showScreen('workspace');
  await loadPeriod(store.catalog.defaultOutlet, initialMonth);
}

async function openAccount() {
  store.account = await api('/api/session');
  if (!store.account.authenticated) {
    return showLogin(
      store.account.setupRequired && store.account.canSetup ? 'setup' : 'login',
      store.account.setupRequired && !store.account.canSetup,
    );
  }
  if (store.account.mustChangePassword) {
    return showPasswordScreen();
  }
  await startWorkspace();
}

async function doLogout() {
  try {
    await flush();
    await api('/api/logout', 'POST', {});
    location.reload();
  } catch (err) {
    showNotice(err.message);
  }
}

async function openChangePassword() {
  const sheet = byId('mobile-sheet');
  if (sheet.open) sheet.close();
  try {
    await flush();
    showNotice('');
    showPasswordScreen();
  } catch (err) {
    showNotice(err.message);
  }
}

function bindGlobalEvents() {
  store.listeners.onStatus = showStatus;
  store.listeners.onNotice = showNotice;
  store.listeners.onRecovery = showRecovery;
  store.listeners.onRender = renderAll;

  window.addEventListener('beforeunload', event => {
    if (store.revision !== store.stored) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && store.state) flush().catch(() => {});
  });

  byId('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = byId('login-submit');
    const notice = byId('login-notice');
    submit.disabled = true;
    notice.hidden = true;
    try {
      await api('/api/' + authMode, 'POST', {
        username: form.elements.username.value,
        password: form.elements.password.value,
      });
      form.reset();
      await openAccount();
    } catch (err) {
      notice.textContent = err.message;
      notice.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  byId('password-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    const notice = byId('password-notice');
    submit.disabled = true;
    notice.hidden = true;
    try {
      await api('/api/change-password', 'POST', {
        currentPassword: form.elements.current.value,
        newPassword: form.elements.newPassword.value,
      });
      form.reset();
      location.reload();
    } catch (err) {
      notice.textContent = err.message;
      notice.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  byId('cancel-password').addEventListener('click', () => {
    byId('password-form').reset();
    showScreen('workspace');
  });
  byId('password-logout').addEventListener('click', doLogout);

  // Month switchers (Desktop + Mobile Sheet)
  const onMonthChange = async nextMonth => {
    store.wasteDay = 1;
    const sheet = byId('mobile-sheet');
    if (sheet.open) sheet.close();
    const ok = await loadPeriod(store.state.outlet, nextMonth);
    if (!ok) {
      byId('month-desktop').value = store.state.month;
      byId('month-mobile').value = store.state.month;
    }
  };
  byId('month-desktop').addEventListener('change', e => onMonthChange(e.target.value));
  byId('month-mobile').addEventListener('change', e => onMonthChange(e.target.value));

  // Rail & Mobile Sheet Account Controls (ALL roles can change password!)
  byId('rail-change-pw').addEventListener('click', openChangePassword);
  byId('mobile-change-pw').addEventListener('click', openChangePassword);
  byId('rail-logout').addEventListener('click', doLogout);
  byId('mobile-logout').addEventListener('click', doLogout);

  const sheet = byId('mobile-sheet');
  byId('mobile-more-btn').addEventListener('click', () => sheet.showModal());
  byId('mobile-sheet-close').addEventListener('click', () => sheet.close());
  byId('mobile-users-btn').addEventListener('click', () => {
    sheet.close();
    switchTab('users');
  });
  byId('mobile-export-btn').addEventListener('click', () => {
    sheet.close();
    switchTab('export');
  });
}

bindGlobalEvents();
openAccount().catch(err => {
  byId('boot').textContent = 'Unable to open workspace.';
  const errBox = byId('boot-error');
  errBox.textContent = err.message;
  errBox.hidden = false;
});
