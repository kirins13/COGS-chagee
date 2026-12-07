"""Versioned, transactional outlet records, indexed summaries, audit trail, and authentication."""
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


class Conflict(ValueError):
    pass


class Store:
    def __init__(self, directory, database_url=""):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.url = database_url
        with self.connect() as db:
            if self.url:
                db("SELECT pg_advisory_xact_lock(72640321)")
            else:
                db("BEGIN IMMEDIATE")
            identity = "BIGSERIAL PRIMARY KEY" if self.url else "INTEGER PRIMARY KEY AUTOINCREMENT"
            schema = (
                "CREATE TABLE IF NOT EXISTS users ("
                f"id {identity}, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, digest TEXT NOT NULL, "
                "role TEXT NOT NULL CHECK(role IN ('admin','staff','supervisor','area_manager')), outlet TEXT, "
                "active INTEGER NOT NULL DEFAULT 1, must_change_password INTEGER NOT NULL, "
                "created_at BIGINT NOT NULL, CHECK((role='admin' AND outlet IS NULL) OR (role<>'admin' AND outlet IS NOT NULL)))"
            )
            db(schema)
            if self.url:
                migrated = db("SELECT to_regclass('user_outlets')").fetchone()[0]
                if not migrated:
                    db("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check, DROP CONSTRAINT IF EXISTS users_check")
                    db("UPDATE users SET role='supervisor' WHERE role='outlet'")
                    db("ALTER TABLE users ADD CHECK(role IN ('admin','staff','supervisor','area_manager')), ADD CHECK((role='admin') = (outlet IS NULL))")
            elif "'supervisor'" not in db("SELECT sql FROM sqlite_master WHERE name='users'").fetchone()[0]:
                db(schema.replace("IF NOT EXISTS users", "users_new"))
                db(
                    "INSERT INTO users_new SELECT id,username,salt,digest,"
                    "CASE role WHEN 'outlet' THEN 'supervisor' ELSE role END,"
                    "outlet,active,must_change_password,created_at FROM users"
                )
                db("DROP TABLE users")
                db("ALTER TABLE users_new RENAME TO users")
            db(
                "CREATE TABLE IF NOT EXISTS user_outlets ("
                "user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, "
                "outlet TEXT NOT NULL, PRIMARY KEY(user_id,outlet))"
            )
            db(
                "INSERT INTO user_outlets SELECT id,outlet FROM users "
                "WHERE outlet IS NOT NULL ON CONFLICT DO NOTHING"
            )
            db("CREATE UNIQUE INDEX IF NOT EXISTS single_admin ON users(role) WHERE role='admin'")
            audit_schema = (
                "CREATE TABLE IF NOT EXISTS audit_logs ("
                f"id {identity}, at_time BIGINT NOT NULL, "
                "user_id BIGINT REFERENCES users(id) ON DELETE SET NULL, "
                "username TEXT NOT NULL, outlet TEXT, month TEXT, "
                "action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')"
            )
            for statement in (
                "CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY, salt TEXT NOT NULL, digest TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires BIGINT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS periods (outlet TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(outlet,month))",
                "CREATE TABLE IF NOT EXISTS revisions (outlet TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, at_time BIGINT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(outlet,month,version))",
                "CREATE TABLE IF NOT EXISTS aliases (name TEXT PRIMARY KEY, sku TEXT NOT NULL, updated BIGINT NOT NULL)",
                (
                    "CREATE TABLE IF NOT EXISTS period_summaries ("
                    "outlet TEXT NOT NULL, month TEXT NOT NULL, "
                    "actual_sales DOUBLE PRECISION, target_sales DOUBLE PRECISION, "
                    "total_usage DOUBLE PRECISION NOT NULL DEFAULT 0, "
                    "total_wastage DOUBLE PRECISION NOT NULL DEFAULT 0, "
                    "closing_value DOUBLE PRECISION NOT NULL DEFAULT 0, "
                    "cogs_percent DOUBLE PRECISION, wastage_percent DOUBLE PRECISION, "
                    "counted_items INTEGER NOT NULL DEFAULT 0, total_items INTEGER NOT NULL DEFAULT 0, "
                    "locked INTEGER NOT NULL DEFAULT 0, category_closing TEXT NOT NULL DEFAULT '{}', "
                    "updated_at BIGINT NOT NULL, PRIMARY KEY(outlet,month))"
                ),
                audit_schema,
                "CREATE INDEX IF NOT EXISTS idx_audit_outlet_month ON audit_logs(outlet, month, at_time DESC)",
                "CREATE INDEX IF NOT EXISTS idx_summaries_month ON period_summaries(month)",
            ):
                db(statement)
            columns = (
                db("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='sessions'").fetchall()
                if self.url
                else [(r[1],) for r in db("PRAGMA table_info(sessions)").fetchall()]
            )
            if ("user_id",) not in columns:
                db("ALTER TABLE sessions ADD COLUMN user_id INTEGER REFERENCES users(id)")
            db("DELETE FROM sessions WHERE user_id IS NULL")
            db(
                "INSERT INTO users(username,salt,digest,role,outlet,must_change_password,created_at) "
                "SELECT 'admin',salt,digest,'admin',NULL,0,? FROM owner "
                "WHERE id=1 AND NOT EXISTS(SELECT 1 FROM users WHERE role='admin')",
                (int(time.time()),),
            )

    @contextmanager
    def connect(self):
        if self.url:
            import psycopg
            conn = psycopg.connect(self.url)
        else:
            conn = sqlite3.connect(self.directory / "stock.sqlite3", timeout=10)
        try:
            with conn:
                def execute(sql, args=()):
                    return conn.execute(sql.replace("?", "%s") if self.url else sql, args)
                yield execute
        finally:
            conn.close()

    def initialized(self):
        with self.connect() as db:
            return bool(db("SELECT id FROM users WHERE role='admin'").fetchone())

    def aliases(self):
        """Saved printed-name -> workbook item mappings, learned from corrections."""
        with self.connect() as db:
            return {row[0]: row[1] for row in db("SELECT name,sku FROM aliases").fetchall()}

    def learn_aliases(self, pairs):
        with self.connect() as db:
            now = int(time.time())
            for name, sku in pairs:
                db(
                    "INSERT INTO aliases VALUES (?,?,?) "
                    "ON CONFLICT(name) DO UPDATE SET sku=excluded.sku,updated=excluded.updated",
                    (name, sku, now),
                )

    def setup(self, password):
        if not isinstance(password, str) or not 12 <= len(password) <= 256:
            raise ValueError("Use a password of 12 to 256 characters.")
        salt = secrets.token_bytes(16)
        digest = self.derive(password, salt)
        with self.connect() as db:
            if not db("INSERT INTO owner VALUES (1,?,?) ON CONFLICT(id) DO NOTHING", (salt.hex(), digest)).rowcount:
                raise Conflict("An owner already exists.")
            db(
                "INSERT INTO users(username,salt,digest,role,must_change_password,created_at) "
                "VALUES ('admin',?,?,'admin',0,?)",
                (salt.hex(), digest, int(time.time())),
            )

    @staticmethod
    def derive(password, salt):
        return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600000).hex()

    def login(self, username, password):
        if not isinstance(username, str) or not isinstance(password, str) or len(password) > 256:
            return None
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.connect() as db:
            sql = "SELECT id,salt,digest FROM users WHERE username=? AND active=1"
            user = db(sql + (" FOR UPDATE" if self.url else ""), (username.lower(),)).fetchone()
            digest = self.derive(password, bytes.fromhex(user[1]) if user else bytes(16))
            if not user or not hmac.compare_digest(user[2], digest):
                return None
            db("DELETE FROM sessions WHERE expires<=?", (now,))
            inserted = db(
                "INSERT INTO sessions(token,expires,user_id) "
                "SELECT ?,?,id FROM users WHERE id=? AND active=1 AND digest=?",
                (self.key(token), now + 43200, user[0], digest),
            )
            if not inserted.rowcount:
                return None
        return token

    @staticmethod
    def key(token):
        return hashlib.sha256(token.encode()).hexdigest()

    def caller(self, token):
        with self.connect() as db:
            row = db(
                "SELECT u.id,u.username,u.role,u.outlet,u.must_change_password "
                "FROM sessions s JOIN users u ON u.id=s.user_id "
                "WHERE s.token=? AND s.expires>? AND u.active=1",
                (self.key(token), int(time.time())),
            ).fetchone()
            if not row:
                return None
            outlets = self.assigned(db, row[0], row[3])
        return dict(
            outlets=outlets,
            id=row[0],
            username=row[1],
            role=row[2],
            outlet=row[3],
            mustChangePassword=bool(row[4]),
        )

    @staticmethod
    def assigned(db, user_id, primary):
        return [
            r[0]
            for r in db(
                "SELECT outlet FROM user_outlets WHERE user_id=? "
                "ORDER BY CASE WHEN outlet=? THEN 0 ELSE 1 END,outlet",
                (user_id, primary),
            ).fetchall()
        ]

    def registered(self, outlet):
        with self.connect() as db:
            return bool(
                db(
                    "SELECT 1 FROM user_outlets a JOIN users u ON u.id=a.user_id "
                    "WHERE a.outlet=? AND u.active=1",
                    (outlet,),
                ).fetchone()
            )

    def users(self):
        with self.connect() as db:
            rows = db(
                "SELECT id,username,role,outlet,active,must_change_password,created_at "
                "FROM users ORDER BY username"
            ).fetchall()
            return [
                dict(
                    outlets=self.assigned(db, r[0], r[3]),
                    id=r[0],
                    username=r[1],
                    role=r[2],
                    outlet=r[3],
                    active=bool(r[4]),
                    mustChangePassword=bool(r[5]),
                    created_at=r[6],
                )
                for r in rows
            ]

    def new_credentials(self):
        temporary = secrets.token_urlsafe(18)
        salt = secrets.token_bytes(16)
        return temporary, salt.hex(), self.derive(temporary, salt)

    def create_user(self, username, outlets, role="supervisor"):
        if isinstance(outlets, str):
            outlets = [outlets]
        if role not in ("staff", "supervisor", "area_manager") or not outlets or (role != "area_manager" and len(outlets) != 1):
            raise ValueError("Choose the required outlets for this role.")
        if not isinstance(username, str) or not re.fullmatch(r"[A-Za-z0-9._-]{3,64}", username):
            raise ValueError("Use 3–64 letters, numbers, dots, underscores or dashes for the username.")
        temporary, salt, digest = self.new_credentials()
        with self.connect() as db:
            created = db(
                "INSERT INTO users(username,salt,digest,role,outlet,must_change_password,created_at) "
                "VALUES (?,?,?,?,?,1,?) ON CONFLICT(username) DO NOTHING RETURNING id",
                (username.lower(), salt, digest, role, outlets[0], int(time.time())),
            ).fetchone()
            if not created:
                raise Conflict("This username is already in use.")
            for outlet in outlets:
                db("INSERT INTO user_outlets VALUES (?,?)", (created[0], outlet))
        return temporary

    def manage_user(self, user_id, action, active=None):
        with self.connect() as db:
            sql = "SELECT role, username FROM users WHERE id=?"
            row = db(sql + (" FOR UPDATE" if self.url else ""), (user_id,)).fetchone()
            if not row:
                raise ValueError("User not found.")
            if row[0] == "admin":
                raise PermissionError("Use Change password to manage the administrator's own credentials.")
            target_username = row[1]
            if action == "set-active":
                if type(active) is not bool:
                    raise ValueError("Choose an active status.")
                db("UPDATE users SET active=? WHERE id=?", (int(active), user_id))
                if active:
                    return {"username": target_username}
            db("DELETE FROM sessions WHERE user_id=?", (user_id,))
            if action == "delete":
                db("UPDATE audit_logs SET user_id=NULL WHERE user_id=?", (user_id,))
                db("DELETE FROM user_outlets WHERE user_id=?", (user_id,))
                db("DELETE FROM users WHERE id=?", (user_id,))
            if action == "reset-password":
                temporary, salt, digest = self.new_credentials()
                db(
                    "UPDATE users SET salt=?,digest=?,must_change_password=1 WHERE id=?",
                    (salt, digest, user_id),
                )
                return {"temporaryPassword": temporary, "username": target_username}
        return {"username": target_username}

    def change_password(self, user_id, current, new, token):
        if not isinstance(new, str) or not 12 <= len(new) <= 256 or current == new:
            raise ValueError("Choose a different password of 12 to 256 characters.")
        new_token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.connect() as db:
            row = db("SELECT salt,digest FROM users WHERE id=? AND active=1", (user_id,)).fetchone()
            if (
                not row
                or not isinstance(current, str)
                or len(current) > 256
                or not hmac.compare_digest(row[1], self.derive(current, bytes.fromhex(row[0])))
            ):
                raise PermissionError("Incorrect current password.")
            salt = secrets.token_bytes(16)
            if not db(
                "UPDATE users SET salt=?,digest=?,must_change_password=0 WHERE id=? AND digest=? AND active=1",
                (salt.hex(), self.derive(new, salt), user_id, row[1]),
            ).rowcount:
                raise Conflict("Credentials changed. Sign in again.")
            db("DELETE FROM sessions WHERE user_id=?", (user_id,))
            db(
                "INSERT INTO sessions(token,expires,user_id) VALUES (?,?,?)",
                (self.key(new_token), now + 43200, user_id),
            )
        return new_token

    def logout(self, token):
        with self.connect() as db:
            db("DELETE FROM sessions WHERE token=?", (self.key(token),))

    def read(self, outlet, month):
        with self.connect() as db:
            row = db("SELECT version,payload FROM periods WHERE outlet=? AND month=?", (outlet, month)).fetchone()
        return {"version": row[0], "state": json.loads(row[1])} if row else {"version": 0, "state": {"outlet": outlet, "month": month}}

    def all_periods(self):
        with self.connect() as db:
            rows = db("SELECT outlet, month, payload FROM periods").fetchall()
        return [(r[0], r[1], json.loads(r[2])) for r in rows]

    def save(self, outlet, month, version, state):
        payload = json.dumps(state, allow_nan=False, separators=(",", ":"))
        with self.connect() as db:
            if version == 0:
                changed = db(
                    "INSERT INTO periods VALUES (?,?,1,?) ON CONFLICT(outlet,month) DO NOTHING",
                    (outlet, month, payload),
                )
            else:
                changed = db(
                    "UPDATE periods SET version=version+1,payload=? WHERE outlet=? AND month=? AND version=?",
                    (payload, outlet, month, version),
                )
            if changed.rowcount != 1:
                raise Conflict("Another device saved changes. Reload this period before editing again.")
            db("INSERT INTO revisions VALUES (?,?,?,?,?)", (outlet, month, version + 1, int(time.time()), payload))
        return version + 1

    def save_summary(self, outlet, month, summary):
        now = int(time.time())
        cat_json = json.dumps(summary.get("categoryClosing") or {}, allow_nan=False, separators=(",", ":"))
        with self.connect() as db:
            db(
                "INSERT INTO period_summaries("
                "outlet,month,actual_sales,target_sales,total_usage,total_wastage,closing_value,"
                "cogs_percent,wastage_percent,counted_items,total_items,locked,category_closing,updated_at"
                ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT(outlet,month) DO UPDATE SET "
                "actual_sales=excluded.actual_sales,target_sales=excluded.target_sales,"
                "total_usage=excluded.total_usage,total_wastage=excluded.total_wastage,"
                "closing_value=excluded.closing_value,cogs_percent=excluded.cogs_percent,"
                "wastage_percent=excluded.wastage_percent,counted_items=excluded.counted_items,"
                "total_items=excluded.total_items,locked=excluded.locked,"
                "category_closing=excluded.category_closing,updated_at=excluded.updated_at",
                (
                    outlet,
                    month,
                    summary.get("actualSales"),
                    summary.get("targetSales"),
                    float(summary.get("totalUsage") or 0.0),
                    float(summary.get("totalWastage") or 0.0),
                    float(summary.get("closingValue") or 0.0),
                    summary.get("cogsPercent"),
                    summary.get("wastagePercent"),
                    int(summary.get("countedItems") or 0),
                    int(summary.get("totalItems") or 0),
                    int(bool(summary.get("locked"))),
                    cat_json,
                    now,
                ),
            )

    @staticmethod
    def _summary_row(r):
        return {
            "outlet": r[0],
            "month": r[1],
            "actualSales": r[2],
            "targetSales": r[3],
            "totalUsage": r[4],
            "totalWastage": r[5],
            "closingValue": r[6],
            "cogsPercent": r[7],
            "wastagePercent": r[8],
            "countedItems": r[9],
            "totalItems": r[10],
            "locked": bool(r[11]),
            "categoryClosing": json.loads(r[12] or "{}"),
            "updatedAt": r[13],
        }

    def list_summaries(self, outlets, month):
        allowed = set(outlets)
        if not allowed:
            return []
        with self.connect() as db:
            rows = db(
                "SELECT outlet,month,actual_sales,target_sales,total_usage,total_wastage,closing_value,"
                "cogs_percent,wastage_percent,counted_items,total_items,locked,category_closing,updated_at "
                "FROM period_summaries WHERE month=? ORDER BY outlet",
                (month,),
            ).fetchall()
        return [self._summary_row(r) for r in rows if r[0] in allowed]

    def outlet_trend(self, outlet, limit=6):
        cap = max(1, min(int(limit), 24))
        with self.connect() as db:
            rows = db(
                "SELECT outlet,month,actual_sales,target_sales,total_usage,total_wastage,closing_value,"
                "cogs_percent,wastage_percent,counted_items,total_items,locked,category_closing,updated_at "
                "FROM period_summaries WHERE outlet=? ORDER BY month DESC LIMIT ?",
                (outlet, cap),
            ).fetchall()
        return [self._summary_row(r) for r in reversed(rows)]

    def log_audit(self, user_id, username, outlet, month, action, detail=""):
        with self.connect() as db:
            db(
                "INSERT INTO audit_logs(at_time,user_id,username,outlet,month,action,detail) VALUES (?,?,?,?,?,?,?)",
                (int(time.time()), user_id, str(username)[:64], outlet, month, str(action)[:64], str(detail)[:500]),
            )

    def list_audit(self, outlet, month=None, limit=60):
        cap = max(1, min(int(limit), 200))
        with self.connect() as db:
            if month:
                rows = db(
                    "SELECT id,at_time,username,outlet,month,action,detail "
                    "FROM audit_logs WHERE outlet=? AND month=? ORDER BY at_time DESC, id DESC LIMIT ?",
                    (outlet, month, cap),
                ).fetchall()
            else:
                rows = db(
                    "SELECT id,at_time,username,outlet,month,action,detail "
                    "FROM audit_logs WHERE outlet=? ORDER BY at_time DESC, id DESC LIMIT ?",
                    (outlet, cap),
                ).fetchall()
        return [
            {
                "id": r[0],
                "atTime": r[1],
                "username": r[2],
                "outlet": r[3],
                "month": r[4],
                "action": r[5],
                "detail": r[6],
            }
            for r in rows
        ]
