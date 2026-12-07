"""Start the private Outlet Stock application with python server.py."""
import argparse
import calendar
import collections
from datetime import date
import ipaddress
import json
import logging
import os
import re
import ssl
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import engine
import ocr
from store import Conflict, Store

ROOT = Path(__file__).resolve().parent
MAX_BODY = 2_000_000
LOG = logging.getLogger("outletstock")
MONTH_RE = re.compile(r"20[0-9]{2}-(0[1-9]|1[0-2])")

# Explicit static file allowlist — prevents path traversal and enforces MIME types.
STATIC_ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/static/style.css": ("style.css", "text/css; charset=utf-8"),
    "/static/js/main.js": ("js/main.js", "text/javascript; charset=utf-8"),
    "/static/js/api.js": ("js/api.js", "text/javascript; charset=utf-8"),
    "/static/js/state.js": ("js/state.js", "text/javascript; charset=utf-8"),
    "/static/js/components.js": ("js/components.js", "text/javascript; charset=utf-8"),
    "/static/js/views/cogs.js": ("js/views/cogs.js", "text/javascript; charset=utf-8"),
    "/static/js/views/counts.js": ("js/views/counts.js", "text/javascript; charset=utf-8"),
    "/static/js/views/movements.js": ("js/views/movements.js", "text/javascript; charset=utf-8"),
    "/static/js/views/usage.js": ("js/views/usage.js", "text/javascript; charset=utf-8"),
    "/static/js/views/export.js": ("js/views/export.js", "text/javascript; charset=utf-8"),
    "/static/js/views/users.js": ("js/views/users.js", "text/javascript; charset=utf-8"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/static/outlet-icon.png": ("outlet-icon.png", "image/png"),
}


def config():
    path = ROOT / ".env"
    if path.is_file():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            if line.strip() and not line.lstrip().startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))
    template = Path(os.environ.get("TEMPLATE_PATH") or ROOT / "private/template.xlsx")
    if not template.is_file():
        raise SystemExit("Place the original workbook in private/template.xlsx or set TEMPLATE_PATH in .env.")
    return template


def previous_month(month):
    year, num = map(int, month.split("-"))
    if num == 1:
        return f"{year - 1:04d}-12"
    return f"{year:04d}-{num - 1:02d}"


def safe_filename(name):
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "", str(name)).strip()
    return cleaned or "export"


def build_summary(rep, state):
    totals = rep["totals"]
    cat_closing = {c["category"]: round(float(c["closing"] or 0.0), 2) for c in rep["categories"]}
    return {
        "actualSales": rep.get("actualNetSales"),
        "targetSales": rep.get("targetNetSales"),
        "totalUsage": round(float(totals.get("usage") or 0.0), 2),
        "totalWastage": round(float(totals.get("wastage") or 0.0), 2),
        "closingValue": round(float(totals.get("closing") or 0.0), 2),
        "cogsPercent": round(float(rep["cogsPercent"]), 4) if rep.get("cogsPercent") is not None else None,
        "wastagePercent": round(float(rep["wastagePercent"]), 4) if rep.get("wastagePercent") is not None else None,
        "countedItems": int(rep.get("counted") or 0),
        "totalItems": int(rep.get("totalItems") or 0),
        "locked": bool(state.get("locked")),
        "categoryClosing": cat_closing,
    }


def sync_stock_takes(state, catalog, *, migrate=False):
    month = state["month"]
    takes = state.get("stockTakes", [])
    if not isinstance(takes, list):
        raise ValueError("Stock takes must be a list.")
    if migrate and not takes and state.get("counts"):
        year, number = map(int, month.split("-"))
        end = calendar.monthrange(year, number)[1]
        takes = [{"id": "legacy-" + month, "date": f"{month}-{end}", "monthEnd": True, "counts": state["counts"]}]
    allowed = {item["id"]: {f["key"] for f in item["fields"]} for item in catalog["items"]}
    seen = set()
    closing = None
    for take in takes:
        engine.mapping(take, "Stock take")
        key = take.get("id")
        if not isinstance(key, str) or not key or len(key) > 128 or key in seen:
            raise ValueError("Each stock take needs a unique ID.")
        seen.add(key)
        day = take.get("date")
        if not isinstance(day, str) or not re.fullmatch(month + r"-\d{2}", day):
            raise ValueError("Stock take date must be in the selected month.")
        date.fromisoformat(day)
        counts = engine.mapping(take.get("counts"), "Stock take counts")
        for sku, entry in counts.items():
            if sku not in allowed or engine.mapping(entry, "Count").keys() - allowed[sku]:
                raise ValueError("Unknown item or unsupported count unit in stock take.")
            for qty in entry.values():
                if qty is not None:
                    engine.number(qty, "Quantity")
        if type(take.get("monthEnd")) is not bool:
            raise ValueError("Month End must be true or false.")
        if take["monthEnd"]:
            if closing is not None:
                raise ValueError("Choose only one Month End stock take.")
            closing = counts
    state["stockTakes"] = takes
    state["counts"] = closing if closing is not None else {}


def protected_fields(state):
    # The workspace supplies empty collections when opening an older or new period.
    values = dict(
        counts={},
        stockTakes=[],
        opening={},
        transfersIn={},
        transfersOut={},
        rawWaste=[],
        completedWaste=[],
    )
    values.update(state)
    values.pop("purchases", None)
    return json.dumps(values, sort_keys=True)


class LoginRateLimiter:
    """Sliding-window rate limiter scoped per (client_ip, username) plus a broader per-IP cap."""

    def __init__(self, window_sec=120, per_account_limit=15, per_ip_limit=60):
        self.window_sec = window_sec
        self.per_account_limit = per_account_limit
        self.per_ip_limit = per_ip_limit
        self._by_account = collections.defaultdict(collections.deque)
        self._by_ip = collections.defaultdict(collections.deque)
        self._lock = threading.Lock()

    def allow(self, client_ip, username):
        now = time.monotonic()
        cutoff = now - self.window_sec
        acct_key = (str(client_ip), str(username or "").lower()[:64])
        with self._lock:
            ip_q = self._by_ip[str(client_ip)]
            while ip_q and ip_q[0] < cutoff:
                ip_q.popleft()
            acct_q = self._by_account[acct_key]
            while acct_q and acct_q[0] < cutoff:
                acct_q.popleft()
            if len(acct_q) >= self.per_account_limit or len(ip_q) >= self.per_ip_limit:
                return False
            acct_q.append(now)
            ip_q.append(now)
            return True


class App(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, template, store, origin=""):
        self.template = template
        self.store = store
        self.catalog = engine.catalog(template)
        self.origin = origin.rstrip("/")
        if self.origin and urlsplit(self.origin).scheme != "https":
            raise ValueError("Use an HTTPS APP_ORIGIN for remote access.")
        self.limiter = LoginRateLimiter()
        self.lock = threading.Lock()
        self._backfill_summaries()
        super().__init__(address, Handler)

    def _backfill_summaries(self):
        """Ensure legacy periods already in SQLite/PostgreSQL are indexed in period_summaries."""
        for outlet, month, state in self.store.all_periods():
            try:
                if not isinstance(state, dict):
                    continue
                normalized = {"outlet": outlet, "month": month, **state}
                sync_stock_takes(normalized, self.catalog, migrate=True)
                rep = engine.report(self.template, normalized)
                self.store.save_summary(outlet, month, build_summary(rep, normalized))
            except Exception:
                LOG.debug("Skipping summary backfill for %s %s", outlet, month)


class Handler(BaseHTTPRequestHandler):
    server_version = "OutletStock"

    def log_message(self, fmt, *args):
        # Keep merchant names, query strings and request data out of logs.
        pass

    def reply(self, status, body, content="application/json", headers=None):
        if content == "application/json":
            body = json.dumps(body, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
        )
        for key, val in (headers or {}).items():
            self.send_header(key, val)
        self.end_headers()
        self.wfile.write(body)

    def error(self, status, message):
        self.reply(status, {"error": message})

    def token(self):
        jar = SimpleCookie()
        jar.load(self.headers.get("Cookie", ""))
        return jar["outlet_session"].value if "outlet_session" in jar else ""

    def cookie(self, token, age):
        secure = "; Secure" if self.server.origin else ""
        return {"Set-Cookie": f"outlet_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{secure}"}

    def body(self, maximum=MAX_BODY):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Expected a JSON request.")
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size <= maximum:
            raise ValueError("Request is empty or too large.")
        data = json.loads(self.rfile.read(size), parse_constant=lambda _: None)
        if not isinstance(data, dict):
            raise ValueError("Expected an object.")
        return data

    def period(self, data):
        outlet, month = data.get("outlet"), data.get("month")
        if not isinstance(outlet, str) or outlet not in self.server.catalog["outlets"]:
            raise ValueError("Select an outlet from the workbook.")
        if self.user["role"] != "admin" and outlet not in self.user["outlets"]:
            raise PermissionError("This outlet is outside your workspace.")
        if outlet != engine.ACTIVE_OUTLET and not self.server.store.registered(outlet):
            raise PermissionError("Create or activate an outlet account before opening this workspace.")
        if not isinstance(month, str) or not MONTH_RE.fullmatch(month):
            raise ValueError("Select a valid reporting month.")
        return outlet, month

    def dispatch(self):
        app = self.server
        host = self.headers.get("Host", "")
        local_hosts = {f"127.0.0.1:{app.server_port}", f"localhost:{app.server_port}"}
        if host not in local_hosts and not (app.origin and host == urlsplit(app.origin).netloc):
            return self.error(403, "Unrecognized host.")
        local_setup = (
            host in local_hosts
            and ipaddress.ip_address(self.client_address[0]).is_loopback
            and not self.headers.get("X-Forwarded-For")
        )
        path = urlsplit(self.path)
        action = (self.command, path.path)
        if self.command != "GET":
            origin = self.headers.get("Origin")
            if origin and origin != (app.origin if host not in local_hosts else "http://" + host):
                return self.error(403, "Request origin does not match.")

        if self.command == "GET" and path.path in STATIC_ASSETS:
            rel_name, mime = STATIC_ASSETS[path.path]
            file = (ROOT / "static" / rel_name).resolve()
            static_root = (ROOT / "static").resolve()
            if static_root in file.parents and file.is_file():
                return self.reply(200, file.read_bytes(), mime)

        token = self.token()
        self.user = app.store.caller(token) if token else None
        if action == ("GET", "/api/session"):
            return self.reply(
                200,
                {
                    "authenticated": bool(self.user),
                    "setupRequired": not app.store.initialized(),
                    "canSetup": local_setup,
                    **(self.user or {}),
                },
            )
        if action in (("POST", "/api/setup"), ("POST", "/api/login")):
            data = self.body()
            password = data.get("password")
            username = data.get("username")
            if path.path.endswith("setup"):
                if not local_setup:
                    return self.error(403, "Set up the owner account on the server computer first.")
                app.store.setup(password)
                username = "admin"
            else:
                if not app.limiter.allow(self.client_address[0], username):
                    return self.error(429, "Too many sign-in attempts. Try again in two minutes.")
            session = app.store.login(username, password)
            if not session:
                return self.error(401, "Incorrect username or password.")
            return self.reply(200, {"authenticated": True}, headers=self.cookie(session, 43200))
        if not self.user:
            return self.error(401, "Sign in to continue.")
        if action == ("POST", "/api/logout"):
            app.store.logout(token)
            return self.reply(200, {"authenticated": False}, headers=self.cookie("", 0))
        if action == ("POST", "/api/change-password"):
            data = self.body()
            new_token = app.store.change_password(
                self.user["id"],
                data.get("currentPassword"),
                data.get("newPassword"),
                token,
            )
            app.store.log_audit(self.user["id"], self.user["username"], self.user.get("outlet"), None, "account.password", "Password changed")
            return self.reply(200, {"changed": True}, headers=self.cookie(new_token, 43200))
        if self.user["mustChangePassword"]:
            return self.error(403, "Change your temporary password to continue.")

        if path.path == "/api/users" or path.path.startswith("/api/users/"):
            if self.user["role"] != "admin":
                return self.error(403, "Administrator access required.")
            if action == ("GET", "/api/users"):
                return self.reply(200, {"users": app.store.users()})
            if action == ("POST", "/api/users"):
                data = self.body()
                outlets = data.get("outlets", [data.get("outlet")])
                if (
                    not isinstance(outlets, list)
                    or any(o not in app.catalog["outlets"] for o in outlets)
                    or len(set(outlets)) != len(outlets)
                ):
                    raise ValueError("Choose an outlet from the catalog.")
                role = data.get("role", "supervisor")
                temporary = app.store.create_user(data.get("username"), outlets, role)
                app.store.log_audit(
                    self.user["id"],
                    self.user["username"],
                    outlets[0] if outlets else None,
                    None,
                    "user.create",
                    f"Created {role} account {data.get('username')} ({len(outlets)} outlet(s))",
                )
                return self.reply(201, {"temporaryPassword": temporary})
            match = re.fullmatch(r"/api/users/(\d{1,18})(?:/(reset-password|set-active))?", path.path)
            if match:
                operation = match[2]
                target_id = int(match[1])
                if self.command == "DELETE" and operation is None:
                    res = app.store.manage_user(target_id, "delete")
                    app.store.log_audit(self.user["id"], self.user["username"], None, None, "user.delete", f"Deleted user {res.get('username', target_id)}")
                    return self.reply(200, res)
                if self.command == "POST" and operation:
                    active_val = self.body().get("active")
                    res = app.store.manage_user(target_id, operation, active_val)
                    app.store.log_audit(
                        self.user["id"],
                        self.user["username"],
                        None,
                        None,
                        f"user.{operation}",
                        f"Updated {res.get('username', target_id)}" + (f" active={active_val}" if operation == "set-active" else ""),
                    )
                    return self.reply(200, res)
            return self.error(404, "Unknown account action.")

        if action == ("GET", "/api/catalog"):
            outlets = app.catalog["outlets"] if self.user["role"] == "admin" else self.user["outlets"]
            return self.reply(
                200,
                {
                    **app.catalog,
                    "outlets": outlets,
                    "defaultOutlet": self.user["outlet"] or engine.ACTIVE_OUTLET,
                },
            )

        if action == ("GET", "/api/overview"):
            if self.user["role"] == "staff":
                raise PermissionError("Staff accounts cannot view multi-outlet analytics.")
            query = {k: v[0] for k, v in parse_qs(path.query).items()}
            month = query.get("month", "")
            if not isinstance(month, str) or not MONTH_RE.fullmatch(month):
                raise ValueError("Select a valid reporting month.")
            allowed_outlets = app.catalog["outlets"] if self.user["role"] == "admin" else self.user["outlets"]
            summaries = app.store.list_summaries(allowed_outlets, month)
            selected_outlet = query.get("outlet")
            trend = []
            if selected_outlet:
                if selected_outlet not in allowed_outlets:
                    raise PermissionError("This outlet is outside your workspace.")
                trend = app.store.outlet_trend(selected_outlet, limit=6)
            return self.reply(
                200,
                {
                    "month": month,
                    "canCompare": self.user["role"] in ("admin", "area_manager"),
                    "outlets": summaries,
                    "trend": trend,
                },
            )

        if action == ("GET", "/api/audit"):
            if self.user["role"] == "staff":
                raise PermissionError("Staff accounts cannot access audit logs.")
            query = {k: v[0] for k, v in parse_qs(path.query).items()}
            outlet, month = self.period(query)
            return self.reply(200, {"logs": app.store.list_audit(outlet, month, limit=60)})

        if action == ("POST", "/api/carry-forward"):
            if self.user["role"] == "staff":
                raise PermissionError("Staff accounts cannot modify opening balances.")
            data = self.body()
            outlet, month = self.period(data)
            prev_month = previous_month(month)
            prev_rec = app.store.read(outlet, prev_month)
            if prev_rec["version"] == 0:
                return self.error(404, f"No saved period found for {prev_month} at this outlet.")
            prev_state = prev_rec["state"]
            sync_stock_takes(prev_state, app.catalog, migrate=True)
            rep = engine.report(app.template, prev_state)
            opening = {c["category"]: round(float(c["closing"] or 0.0), 2) for c in rep["categories"]}
            total = round(sum(opening.values()), 2)
            app.store.log_audit(
                self.user["id"],
                self.user["username"],
                outlet,
                month,
                "period.carry_forward",
                f"Loaded {prev_month} EOM closing balances (RM {total:,.2f})",
            )
            return self.reply(
                200,
                {
                    "sourceMonth": prev_month,
                    "sourceLocked": bool(prev_state.get("locked")),
                    "opening": opening,
                    "total": total,
                },
            )

        if action == ("POST", "/api/report"):
            state = self.body().get("state", {})
            if not isinstance(state, dict):
                raise ValueError("Invalid report data.")
            self.period(state)
            sync_stock_takes(state, app.catalog, migrate="stockTakes" not in state)
            return self.reply(200, engine.report(app.template, state))

        if action == ("POST", "/api/ocr-do"):
            data = self.body(maximum=4 * ((ocr.MAX_PDF_BYTES + 2) // 3) + 1024)
            image = data.get("image")
            month = data.get("month")
            if not isinstance(month, str) or not MONTH_RE.fullmatch(month):
                raise ValueError("Select a valid reporting month.")
            api_key = os.environ.get("GEMINI_API_KEY", "").strip()
            if not api_key:
                return self.error(
                    503,
                    "Photo scanning is off. Add a free Gemini API key as GEMINI_API_KEY on the server and restart it.",
                )
            return self.reply(200, ocr.read_delivery_order(image, api_key, app.catalog["items"], app.store.aliases()))

        if action == ("POST", "/api/aliases"):
            data = self.body()
            entries = data.get("aliases")
            if not isinstance(entries, list) or len(entries) > 500:
                raise ValueError("Send up to 500 learned names at a time.")
            known = {item["id"] for item in app.catalog["items"]}
            pairs = []
            for entry in entries:
                if not isinstance(entry, dict):
                    raise ValueError("Each learned name needs a printed name and a workbook item.")
                name = ocr.normalize_name(entry.get("name"))
                sku = entry.get("sku")
                if not name or sku not in known:
                    raise ValueError("Each learned name needs a printed name and a workbook item.")
                pairs.append((name, sku))
            app.store.learn_aliases(pairs)
            return self.reply(200, {"saved": len(pairs)})

        if path.path in ("/api/state", "/api/export"):
            outlet, month = self.period({k: v[0] for k, v in parse_qs(path.query).items()})
            if action == ("PUT", "/api/state"):
                data = self.body()
                state, version = data.get("state"), data.get("version")
                if (
                    type(version) is not int
                    or version < 0
                    or not isinstance(state, dict)
                    or self.period(state) != (outlet, month)
                ):
                    raise ValueError("Invalid record or version.")
                previous = app.store.read(outlet, month)
                if previous["version"] != version:
                    raise Conflict("Another device saved changes. Reload this period.")
                prior = previous["state"]
                had_takes = bool(prior.get("stockTakes"))
                sync_stock_takes(prior, app.catalog, migrate=True)
                if self.user["role"] == "staff":
                    if protected_fields(prior) != protected_fields(state):
                        raise PermissionError("Staff may change delivery orders only.")
                    state = {**prior, "purchases": state.get("purchases", [])}
                if had_takes and "stockTakes" not in state:
                    raise Conflict("Reload the app before editing dated stock takes.")
                sync_stock_takes(state, app.catalog, migrate="stockTakes" not in state)
                locked = state.get("locked", False)
                if type(locked) is not bool:
                    raise ValueError("Invalid period status.")
                if prior.get("locked"):
                    omit = {"locked", "correctionReason"}
                    if (
                        locked
                        or not str(state.get("correctionReason") or "").strip()
                        or {k: v for k, v in prior.items() if k not in omit}
                        != {k: v for k, v in state.items() if k not in omit}
                    ):
                        raise Conflict("Reopen the period with a reason before editing a confirmed count.")
                if locked and not prior.get("locked"):
                    if not any(t["monthEnd"] for t in state["stockTakes"]):
                        raise ValueError("Choose a Month End stock take before confirming.")
                    counts = state.get("counts", {})
                    for item in app.catalog["items"]:
                        entry = counts.get(item["id"], {})
                        if not any(entry.get(field["key"]) not in (None, "") for field in item["fields"]):
                            raise ValueError("Count every item, including zero stock, before confirming.")
                rep = engine.report(app.template, state)
                new_version = app.store.save(outlet, month, version, state)
                app.store.save_summary(outlet, month, build_summary(rep, state))
                if locked and not prior.get("locked"):
                    audit_action, audit_detail = "period.lock", f"Confirmed and locked period (v{new_version})"
                elif not locked and prior.get("locked"):
                    reason = str(state.get("correctionReason") or "").strip()[:200]
                    audit_action, audit_detail = "period.reopen", f"Reopened period: {reason}"
                elif self.user["role"] == "staff":
                    audit_action, audit_detail = "period.purchases", f"Updated delivery orders ({len(state.get('purchases', []))} DOs)"
                else:
                    audit_action, audit_detail = (
                        "period.save",
                        f"Saved v{new_version} ({rep['counted']}/{rep['totalItems']} counted, {len(state.get('purchases', []))} DOs)",
                    )
                app.store.log_audit(self.user["id"], self.user["username"], outlet, month, audit_action, audit_detail)
                return self.reply(200, {"state": state, "version": new_version})

            record = app.store.read(outlet, month)
            sync_stock_takes(record["state"], app.catalog, migrate=True)
            if action == ("GET", "/api/state"):
                return self.reply(200, record)
            if action == ("GET", "/api/export"):
                if self.user["role"] == "staff":
                    raise PermissionError("Staff cannot export workbooks.")
                query = parse_qs(path.query, keep_blank_values=True)
                kind = query.get("kind", ["full"])
                if kind == ["count"]:
                    selected = query.get("take", [])
                    take = next((t for t in record["state"]["stockTakes"] if selected == [t["id"]]), None)
                    if take is None:
                        raise ValueError("Choose a stock count from this outlet and month.")
                    blob = engine.export_stock_count(app.catalog, outlet, take)
                    filename = safe_filename("Stock count - " + take["date"])
                elif kind == ["full"]:
                    blob = engine.export(app.template, record["state"])
                    filename = safe_filename("Operations COGS - " + month)
                else:
                    raise ValueError("Choose a valid export type.")
                app.store.log_audit(self.user["id"], self.user["username"], outlet, month, "period.export", f"Exported {filename}.xlsx")
                return self.reply(
                    200,
                    blob,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    {"Content-Disposition": f'attachment; filename="{filename}.xlsx"'},
                )
        self.error(404, "Page not found.")

    def handle_app(self):
        try:
            self.dispatch()
        except Conflict as exc:
            self.error(409, str(exc))
        except PermissionError as exc:
            self.error(403, str(exc))
        except (ValueError, TypeError, KeyError, ArithmeticError) as exc:
            self.error(400, str(exc)[:240])
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            LOG.exception("Request failed")
            self.error(500, "Request failed. Check the server log.")

    do_GET = do_POST = do_PUT = do_DELETE = handle_app


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--listen", default="127.0.0.1")
    parser.add_argument("--tls-cert", type=Path)
    parser.add_argument("--tls-key", type=Path)
    args = parser.parse_args()
    template = config()
    store = Store(ROOT / "private", os.environ.get("DATABASE_URL", ""))
    origin = os.environ.get("APP_ORIGIN", "")
    if args.listen != "127.0.0.1" and not (args.tls_cert and args.tls_key and origin and store.initialized()):
        raise SystemExit("Set up the owner on localhost, then configure APP_ORIGIN and a trusted TLS certificate for network access.")
    server = App((args.listen, args.port), template, store, origin)
    if args.tls_cert and args.tls_key:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(args.tls_cert, args.tls_key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
    print(f"Outlet Stock is running on {origin or f'http://127.0.0.1:{args.port}'}", flush=True)
    server.serve_forever()
