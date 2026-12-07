# Outlet Stock — CHAGEE Operations & COGS Ledger

A private, mobile-ready web workspace for outlet stock counting, delivery orders (DO), inter-outlet transfers, daily wastage, and monthly **COGS** reporting — synchronized 1:1 with the 9-sheet Operations COGS Excel master workbook.

Designed with a dual-ergonomics layout: a **thumb-friendly mobile interface** for store-room stock counts and DO photo scanning, and a **full-width operational ledger** on tablet and desktop for COGS analysis, multi-outlet comparison, and Excel exports.

---

## Key Features

- **Monthly COGS Ledger & Analytics**
  - Live accounting equation (`Opening B/F + Purchases + Transfer In − Transfer Out − Closing EOM = Total Usage`), COGS % vs. benchmark, wastage %, average daily usage, and stock holding days.
  - **One-click Carry Forward (B/F):** Populates current-month Opening balances from the previous month's EOM closing totals.
  - **Multi-Outlet Comparison & Trends:** Administrators and Area Managers can compare sales, COGS %, wastage %, count completion, and lock status across assigned outlets alongside a 6-month COGS % trend chart.
- **Fast Store-Room Stock Count**
  - Dated stock takes with Month-End selection, sticky completion progress bar, category filter chips, **Uncounted only** toggle, and 1-tap **Mark 0 on hand** buttons.
  - Optimistic locking prevents overwriting concurrent edits across devices, with local draft download recovery on conflicts.
  - Locking a confirmed period requires counting every SKU; reopening requires a logged correction reason.
- **Delivery Orders & Gemini OCR**
  - Visible 5-tab Movements bar (**Purchases (DO)**, **Transfer In**, **Transfer Out**, **Raw Waste**, **Completed Waste**) and a monthly DO summary register table (up to 20 DOs per month).
  - **Scan DO Photo / Upload DO PDF:** Extracts supplier, SO number, date, and item lines using the Gemini API (PDF up to 5 MB), highlights unit-price mismatches against workbook prices, and learns printed-name aliases automatically from user corrections.
- **Searchable Outlet Selector**
  - Instant combobox with keyboard navigation (`Arrow`, `Enter`, `Esc`) in both the Desktop navigation rail and Mobile top header, plus searchable outlet assignment in **Users & Access**.
- **Lossless 9-Sheet Excel Export**
  - Patches only worksheet cells and formula caches inside a copy of `private/template.xlsx` so Excel formulas, comments, formatting, and print layouts remain intact. Also supports exporting a standalone dated Stock Count `.xlsx`.
- **Immutable Period Audit Trail & RBAC**
  - Tracks period saves, confirms/locks, reopens with reason, carry-forward loads, Excel exports, password changes, and account actions.

---

## Roles & Permissions

| Role | Scope | Capabilities |
| :--- | :--- | :--- |
| **Administrator (`admin`)** | All workbook outlets | Full operational access, multi-outlet overview, user & credential management, Excel exports, and audit logs. |
| **Area Manager (`area_manager`)** | Assigned outlets (multi-outlet) | Full operational access, multi-outlet comparison across assigned stores, Excel exports, and audit logs. |
| **Supervisor (`supervisor`)** | Single assigned outlet | Full stock count, movements, wastage, COGS reporting, carry-forward B/F, Excel exports, and audit logs for their store. |
| **Staff (`staff`)** | Single assigned outlet | Delivery order entry and DO photo/PDF scanning only. |

- All authenticated roles can change their own password at any time (active session tokens are rotated and other sessions are revoked).
- Newly created accounts and password resets issue a one-time temporary password that must be replaced on first sign-in.

---

## Quick Start

### 1. Supply the master workbook
Place your copy of the 9-sheet Operations COGS master workbook at:

```text
private/template.xlsx
```

*(Alternatively, set `TEMPLATE_PATH` in `.env` to its absolute path. Keep `private/template.xlsx`, databases, exports, and TLS keys outside Git.)*

### 2. Launch locally

**Windows (one-click):**
Double-click **`Start Outlet Stock.cmd`** and keep its window open while using the app.

**Command line (Python 3.11+):**

```sh
python -m venv .venv
# Activate the virtual environment, then install dependencies:
python -m pip install -r requirements.txt
python server.py
```

Open [http://127.0.0.1:8765](http://127.0.0.1:8765) in your browser. The first local visit sets up the `admin` owner password (12–256 characters). `CHAGEE MY BOND SQUARE` is enabled immediately for the administrator; use **Users & Access** to create accounts for additional outlets.

---

## Configuration (`.env`)

Copy `.env.example` to `.env` (gitignored) and configure only what you need. The app runs fully offline without any external API key.

| Variable | Required | Description |
| :--- | :--- | :--- |
| `TEMPLATE_PATH` | Optional | Absolute path to the 9-sheet master workbook. Defaults to `private/template.xlsx`. |
| `DATABASE_URL` | Optional | PostgreSQL connection string for server deployments. Leave empty to use local SQLite (`private/stock.sqlite3`). |
| `GEMINI_API_KEY` | Optional | Free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) to enable **Scan DO photo / Upload DO PDF**. Stays strictly on the server. |
| `APP_ORIGIN` | Remote HTTPS only | Public HTTPS origin (e.g., `https://stock.example.com`) when serving behind an HTTPS reverse proxy or over LAN TLS. |

---

## Scanning Delivery Orders (Gemini OCR)

1. Create a free API key at https://aistudio.google.com/apikey (no billing required).
2. Add `GEMINI_API_KEY=<your-key>` to `.env` and restart the server.
3. In **Movements & DO → Purchases (DO)**, click **Scan DO photo** (JPEG/PNG/WebP) or **Upload DO PDF** (up to 5 MB).
4. Review every line before saving — verify quantities, check any **Price differs** badges, and correct mismatched workbook items so the app remembers the supplier alias for future scans.

Photos and PDFs are sent to Google only during extraction; the API key is never exposed to the browser.

---

## Database, Migrations & Backups

- **SQLite (default):** Stores accounts, sessions, versioned periods, revision history, learned OCR aliases, indexed `period_summaries`, and `audit_logs` in `private/stock.sqlite3`. Stop the server before backing up the `private/` folder.
- **PostgreSQL:** Set `DATABASE_URL` in `.env` before launch and back up with standard PostgreSQL tools (`pg_dump`).
- **Upgrading:** Existing SQLite or PostgreSQL databases migrate automatically on startup, preserving all prior periods, accounts, and aliases while backfilling `period_summaries` and enabling `audit_logs`.

---

## Accessing from Phones (HTTPS)

Complete initial owner setup on the host computer (`127.0.0.1`) first.

- **Behind an HTTPS reverse proxy:** Set `APP_ORIGIN` in `.env` to the public HTTPS origin, configure the proxy to preserve the external `Host` header, and restart the app.
- **Direct access on trusted Wi-Fi (TLS):** Use a hostname or LAN IP covered by a TLS certificate trusted by your phones, set `APP_ORIGIN` to that HTTPS origin (including port), and start with:

```sh
python server.py --listen 192.168.1.10 --port 8765 --tls-cert private/server.crt --tls-key private/server.key
```

The default launch binds strictly to `127.0.0.1`.

---

## Project Structure

```text
├── server.py               # ThreadingHTTPServer API, auth/RBAC, rate limiting, strict CSP
├── store.py                # Dual SQLite/PostgreSQL storage, migrations, summaries, audit logs
├── engine.py               # 9-sheet Excel catalog parser, COGS calculator, XML-patching exporter
├── ocr.py                  # Gemini delivery-order photo/PDF OCR & alias matcher
├── static/
│   ├── index.html          # Semantic SPA shell & accessible modals
│   ├── style.css           # CHAGEE Operations design tokens & responsive desktop/mobile layout
│   ├── manifest.webmanifest
│   └── js/
│       ├── main.js         # Bootstrap, auth screens, persistent rail & mobile shell
│       ├── api.js          # Fetch client, download helper, client-side photo resizing
│       ├── state.js        # Workspace state, optimistic locking, conflict draft recovery
│       ├── components.js   # Pure-DOM primitives, searchable outlet combobox, modals
│       └── views/          # cogs.js, counts.js, movements.js, usage.js, export.js, users.js
├── tests/                  # Pytest suite with synthetic 9-sheet workbook fixture
└── .github/workflows/
    └── security.yml        # Automated Semgrep + gitleaks CI security scans
```

---

## Security & Testing

### Security Controls
- **Password & Session Security:** PBKDF2-HMAC-SHA256 (`600,000` iterations), SHA-256 hashed tokens, `HttpOnly; SameSite=Strict` cookies (`Secure` under HTTPS), session rotation on password change, and per-`(IP, username)` + per-IP sliding-window login rate limiting.
- **Strict Browser Hardening:** `Content-Security-Policy` enforces `default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'`, explicit static asset allowlisting, and pure-DOM rendering (zero `innerHTML` on dynamic data).
- **Automated Scanning:** Every push and pull request runs **Semgrep** (`p/default`) and **gitleaks** (working tree + full Git history) via `.github/workflows/security.yml`.

### Running Tests Locally
The test suite uses a synthetic 9-sheet workbook fixture (`tests/fixtures.py`), so it runs cleanly without exposing your confidential `private/template.xlsx`:

```sh
python -m pip install -r requirements.txt pytest
python -m pytest -v
```
