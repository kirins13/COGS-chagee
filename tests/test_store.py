"""TDD tests for Store migrations, period summaries, audit logs, and auth security."""
from __future__ import annotations

import json
import sqlite3
import time

from store import Store


def test_legacy_sqlite_migration_adds_summaries_and_audit_logs(tmp_path):
    """Upgrading an existing stock.sqlite3 must preserve all data and create new tables."""
    private_dir = tmp_path / "private"
    private_dir.mkdir()
    db_file = private_dir / "stock.sqlite3"
    conn = sqlite3.connect(db_file)
    conn.executescript(
        """
        CREATE TABLE owner (id INTEGER PRIMARY KEY, salt TEXT NOT NULL, digest TEXT NOT NULL);
        CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, digest TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin','staff','supervisor','area_manager')),
            outlet TEXT, active INTEGER NOT NULL DEFAULT 1,
            must_change_password INTEGER NOT NULL, created_at BIGINT NOT NULL,
            CHECK((role='admin' AND outlet IS NULL) OR (role<>'admin' AND outlet IS NOT NULL))
        );
        CREATE TABLE user_outlets (user_id BIGINT NOT NULL, outlet TEXT NOT NULL, PRIMARY KEY(user_id, outlet));
        CREATE TABLE sessions (token TEXT PRIMARY KEY, expires BIGINT NOT NULL, user_id INTEGER);
        CREATE TABLE periods (outlet TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(outlet, month));
        CREATE TABLE revisions (outlet TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, at_time BIGINT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(outlet, month, version));
        CREATE TABLE aliases (name TEXT PRIMARY KEY, sku TEXT NOT NULL, updated BIGINT NOT NULL);
        INSERT INTO periods VALUES ('CHAGEE MY BOND SQUARE', '2026-10', 3, '{"outlet":"CHAGEE MY BOND SQUARE","month":"2026-10","sales":90000,"locked":true}');
        INSERT INTO aliases VALUES ('jasmine tea', 'TEA-001', 1700000000);
        """
    )
    conn.commit()
    conn.close()

    st = Store(private_dir)
    rec = st.read("CHAGEE MY BOND SQUARE", "2026-10")
    assert rec["version"] == 3
    assert rec["state"]["sales"] == 90000
    assert st.aliases() == {"jasmine tea": "TEA-001"}

    # New audit_logs & period_summaries tables must exist and be usable
    st.log_audit(None, "admin", "CHAGEE MY BOND SQUARE", "2026-10", "period.save", "Saved test")
    logs = st.list_audit("CHAGEE MY BOND SQUARE", "2026-10")
    assert len(logs) == 1
    assert logs[0]["action"] == "period.save"
    assert logs[0]["username"] == "admin"


def test_period_summaries_save_and_query(store: Store):
    summary = {
        "actualSales": 148200.0,
        "targetSales": 150000.0,
        "totalUsage": 40600.0,
        "totalWastage": 2100.0,
        "closingValue": 35850.0,
        "cogsPercent": 27.3954,
        "wastagePercent": 1.417,
        "countedItems": 14,
        "totalItems": 16,
        "locked": False,
        "categoryClosing": {"Tea": 11900.0, "Dairy": 5940.0},
    }
    store.save_summary("CHAGEE MY BOND SQUARE", "2026-11", summary)
    store.save_summary("CHAGEE MY PAVILION KL", "2026-11", {**summary, "cogsPercent": 25.8, "locked": True})

    rows = store.list_summaries(["CHAGEE MY BOND SQUARE", "CHAGEE MY PAVILION KL"], month="2026-11")
    assert len(rows) == 2
    by_outlet = {r["outlet"]: r for r in rows}
    assert by_outlet["CHAGEE MY BOND SQUARE"]["cogsPercent"] == 27.3954
    assert by_outlet["CHAGEE MY PAVILION KL"]["locked"] is True

    trend = store.outlet_trend("CHAGEE MY BOND SQUARE", limit=6)
    assert len(trend) == 1
    assert trend[0]["month"] == "2026-11"


def test_change_password_rotates_active_session_token(store: Store):
    store.setup("initial-admin-password-123")
    old_token = store.login("admin", "initial-admin-password-123")
    assert old_token
    caller = store.caller(old_token)
    new_token = store.change_password(caller["id"], "initial-admin-password-123", "brand-new-secure-password-456", old_token)
    assert isinstance(new_token, str) and new_token != old_token
    assert store.caller(old_token) is None
    assert store.caller(new_token)["username"] == "admin"
