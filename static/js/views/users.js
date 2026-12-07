/** Admin Users & Access Management View with Searchable Outlet Assignment Picker. */
import { api } from '../api.js';
import { store } from '../state.js';
import {
  el,
  btn,
  ROLE_LABELS,
  formatOutletShort,
  openModal,
} from '../components.js';

export function renderUsers(screen) {
  let outletSearch = '';
  let roleValue = 'supervisor';
  const selectedOutlets = new Set(store.catalog.outlets.length ? [store.catalog.outlets[0]] : []);

  const head = el(
    'div',
    { class: 'page-head' },
    el('div', {}, el('h1', {}, 'Users & Access'), el('p', {}, 'Create outlet accounts, assign multi-outlet Area Managers, and manage temporary credentials.')),
  );

  const statusBox = el('div', { class: 'alert alert-success', role: 'status', hidden: true });
  const secretInput = el('input', { type: 'text', readonly: true, autocomplete: 'off' });
  const secretCard = el(
    'div',
    { class: 'temp-secret-box mb-md', hidden: true },
    el('div', { class: 'strong text-sm' }, 'Temporary password — share privately with the account holder'),
    el(
      'div',
      { class: 'filter-bar' },
      secretInput,
      btn(
        'Copy',
        async () => {
          try {
            await navigator.clipboard.writeText(secretInput.value);
            showStatus('Temporary password copied to clipboard.');
          } catch {
            secretInput.select();
          }
        },
        'btn-primary btn-sm',
      ),
      btn('Dismiss', () => hideSecret(), 'btn-secondary btn-sm'),
    ),
  );

  function showStatus(msg, isError = false) {
    statusBox.textContent = msg;
    statusBox.className = isError ? 'alert alert-danger' : 'alert alert-success';
    statusBox.hidden = !msg;
  }

  function revealSecret(result) {
    if (!result?.temporaryPassword) return;
    secretInput.value = result.temporaryPassword;
    secretCard.hidden = false;
  }

  function hideSecret() {
    secretCard.hidden = true;
    secretInput.value = '';
  }

  // Create Account Form (Left Column)
  const usernameInput = el('input', {
    name: 'username',
    type: 'text',
    required: true,
    minlength: '3',
    maxlength: '64',
    placeholder: 'e.g. ain.supervisor',
    autocomplete: 'off',
  });

  const roleSelect = el(
    'select',
    { name: 'role' },
    el('option', { value: 'staff' }, 'Staff (Delivery orders only)'),
    el('option', { value: 'supervisor', selected: true }, 'Supervisor (Single outlet full access)'),
    el('option', { value: 'area_manager' }, 'Area Manager (Multi-outlet access)'),
  );

  const outletCountLabel = el('span', { class: 'text-xs muted tabular' });
  const outletSearchInput = el('input', {
    type: 'search',
    class: 'outlet-search-input',
    placeholder: `Search ${store.catalog.outlets.length} outlets…`,
    autocomplete: 'off',
    'aria-label': 'Filter outlets for assignment',
  });
  const outletBox = el('div', { class: 'user-outlet-box' });

  function renderOutletChecks() {
    const multiple = roleValue === 'area_manager';
    if (!multiple && selectedOutlets.size > 1) {
      const first = [...selectedOutlets][0];
      selectedOutlets.clear();
      if (first) selectedOutlets.add(first);
    }
    outletCountLabel.textContent = multiple
      ? `${selectedOutlets.size} selected of ${store.catalog.outlets.length}`
      : selectedOutlets.size
        ? formatOutletShort([...selectedOutlets][0])
        : 'Choose 1 outlet';

    const term = outletSearch.trim().toLowerCase();
    const matches = store.catalog.outlets.filter(
      name => !term || name.toLowerCase().includes(term) || formatOutletShort(name).toLowerCase().includes(term),
    );
    outletBox.replaceChildren();
    if (!matches.length) {
      outletBox.append(el('div', { class: 'outlet-empty' }, `No outlets match "${outletSearch}".`));
      return;
    }
    for (const name of matches) {
      const input = el('input', {
        type: multiple ? 'checkbox' : 'radio',
        name: 'assignedOutletPick',
        value: name,
      });
      input.checked = selectedOutlets.has(name);
      input.onchange = () => {
        if (multiple) {
          if (input.checked) selectedOutlets.add(name);
          else selectedOutlets.delete(name);
        } else {
          selectedOutlets.clear();
          selectedOutlets.add(name);
        }
        renderOutletChecks();
      };
      outletBox.append(
        el(
          'label',
          { class: 'check-row' },
          input,
          el('span', { class: 'min-w-0' }, el('span', { class: 'strong' }, formatOutletShort(name)), el('span', { class: 'text-xs muted' }, ` (${name})`)),
        ),
      );
    }
  }

  roleSelect.addEventListener('change', () => {
    roleValue = roleSelect.value;
    renderOutletChecks();
  });
  outletSearchInput.addEventListener('input', () => {
    outletSearch = outletSearchInput.value;
    renderOutletChecks();
  });
  renderOutletChecks();

  const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary btn-full' }, 'Create outlet account');
  const createForm = el(
    'form',
    { class: 'card-pad stack-md' },
    el('label', { class: 'field' }, el('span', {}, 'Username'), usernameInput),
    el('label', { class: 'field' }, el('span', {}, 'Role'), roleSelect),
    el(
      'div',
      { class: 'stack-sm' },
      el('div', { class: 'item-top' }, el('span', { class: 'text-xs strong muted' }, 'Assigned outlet(s)'), outletCountLabel),
      outletSearchInput,
      outletBox,
    ),
    submitBtn,
  );

  createForm.addEventListener('submit', async e => {
    e.preventDefault();
    const outlets = [...selectedOutlets];
    if (!outlets.length) {
      showStatus('Select at least one outlet to assign.', true);
      return;
    }
    submitBtn.disabled = true;
    try {
      hideSecret();
      const result = await api('/api/users', 'POST', {
        username: usernameInput.value.trim(),
        role: roleSelect.value,
        outlets,
      });
      showStatus('Account created. Share the temporary password privately before leaving this page.');
      revealSecret(result);
      usernameInput.value = '';
      await refreshList();
    } catch (err) {
      showStatus(err.message, true);
    } finally {
      submitBtn.disabled = false;
    }
  });

  const createCard = el(
    'section',
    { class: 'card col-5' },
    el('div', { class: 'card-head' }, el('h2', {}, 'Create Account')),
    createForm,
  );

  // Accounts Ledger (Right Column)
  const listWrap = el('div', {}, el('div', { class: 'empty-state' }, 'Loading accounts…'));
  const listCount = el('span', { class: 'text-xs muted tabular' });
  const listCard = el(
    'section',
    { class: 'card col-7' },
    el('div', { class: 'card-head' }, el('h2', {}, 'Outlet Accounts'), listCount),
    listWrap,
  );

  async function refreshList() {
    try {
      const { users } = await api('/api/users');
      if (!listWrap.isConnected) return;
      listCount.textContent = `${users.length} accounts`;
      listWrap.replaceChildren();
      for (const user of users) {
        const row = el('div', { class: 'item-row stack-sm' });
        const outletsText = user.role === 'admin' ? 'All workbook outlets' : user.outlets.map(formatOutletShort).join(', ');
        const header = el(
          'div',
          { class: 'item-top' },
          el(
            'div',
            { class: 'min-w-0' },
            el(
              'div',
              { class: 'item-name-line' },
              el('span', { class: 'item-name' }, user.username),
              el('span', { class: 'badge badge-open' }, ROLE_LABELS[user.role] || user.role),
              !user.active ? el('span', { class: 'badge badge-danger' }, 'Inactive') : null,
              user.mustChangePassword ? el('span', { class: 'badge badge-warn' }, 'Temp password') : null,
            ),
            el('div', { class: 'item-meta' }, outletsText),
          ),
          user.role === 'admin' ? el('span', { class: 'text-xs muted' }, 'Owner') : null,
        );
        row.append(header);

        if (user.role !== 'admin') {
          const perform = async (op, title, message, confirmText, danger, body) => {
            const ok = await openModal({ title, message, confirmText, danger });
            if (!ok) return;
            try {
              hideSecret();
              const res = await api(`/api/users/${user.id}${op ? '/' + op : ''}`, op ? 'POST' : 'DELETE', body);
              showStatus(`Updated account ${user.username}.`);
              revealSecret(res);
              await refreshList();
            } catch (err) {
              showStatus(err.message, true);
            }
          };

          row.append(
            el(
              'div',
              { class: 'row-actions' },
              btn(
                'Reset password',
                () =>
                  perform(
                    'reset-password',
                    `Reset password for ${user.username}?`,
                    'This generates a new temporary password and signs out all active sessions for this user.',
                    'Reset password',
                    false,
                    {},
                  ),
                'btn-secondary btn-sm',
              ),
              btn(
                user.active ? 'Deactivate' : 'Activate',
                () =>
                  perform(
                    'set-active',
                    `${user.active ? 'Deactivate' : 'Activate'} ${user.username}?`,
                    user.active
                      ? 'Deactivating revokes active sessions immediately and prevents sign-in.'
                      : 'Activating restores workspace sign-in access for this account.',
                    user.active ? 'Deactivate' : 'Activate',
                    user.active,
                    { active: !user.active },
                  ),
                'btn-secondary btn-sm',
              ),
              btn(
                'Delete',
                () =>
                  perform(
                    '',
                    `Delete account ${user.username}?`,
                    'This permanently removes the account and revokes its sessions. Saved outlet periods and audit history are preserved.',
                    'Delete account',
                    true,
                    undefined,
                  ),
                'btn-danger-outline btn-sm',
              ),
            ),
          );
        }
        listWrap.append(row);
      }
    } catch (err) {
      showStatus(err.message, true);
    }
  }

  screen.replaceChildren(head, statusBox, secretCard, el('div', { class: 'grid-12' }, createCard, listCard));
  refreshList();
}
