"""Versioned, transactional outlet records and owner authentication."""
import hashlib
import hmac
import json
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
            for statement in (
                "CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY, salt TEXT NOT NULL, digest TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires BIGINT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS periods (outlet TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(outlet,month))",
                "CREATE TABLE IF NOT EXISTS revisions (outlet TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, at_time BIGINT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(outlet,month,version))",
                "CREATE TABLE IF NOT EXISTS aliases (name TEXT PRIMARY KEY, sku TEXT NOT NULL, updated BIGINT NOT NULL)",
            ):
                db(statement)

    @contextmanager
    def connect(self):
        if self.url:
            import psycopg
            conn = psycopg.connect(self.url)
        else:
            conn = sqlite3.connect(self.directory / 'stock.sqlite3', timeout=10)
        try:
            with conn:
                def execute(sql, args=()):
                    return conn.execute(sql.replace('?', '%s') if self.url else sql, args)
                yield execute
        finally:
            conn.close()

    def initialized(self):
        with self.connect() as db:
            return bool(db("SELECT id FROM owner WHERE id=1").fetchone())

    def aliases(self):
        """Saved printed-name -> workbook item mappings, learned from corrections."""
        with self.connect() as db:
            return {row[0]: row[1] for row in db("SELECT name,sku FROM aliases").fetchall()}

    def learn_aliases(self, pairs):
        with self.connect() as db:
            now = int(time.time())
            for name, sku in pairs:
                db("INSERT INTO aliases VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET sku=excluded.sku,updated=excluded.updated", (name, sku, now))

    def setup(self, password):
        if not isinstance(password, str) or not 12 <= len(password) <= 256:
            raise ValueError("Use a password of 12 to 256 characters.")
        salt = secrets.token_bytes(16)
        digest = self.derive(password, salt)
        with self.connect() as db:
            if not db("INSERT INTO owner VALUES (1,?,?) ON CONFLICT(id) DO NOTHING", (salt.hex(),digest)).rowcount:
                raise Conflict("An owner already exists.")

    @staticmethod
    def derive(password, salt):
        return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600000).hex()

    def login(self, password):
        with self.connect() as db:
            user = db("SELECT salt,digest FROM owner WHERE id=1").fetchone()
        return bool(user and isinstance(password,str) and len(password)<=256 and
                    hmac.compare_digest(user[1], self.derive(password, bytes.fromhex(user[0]))))

    def session(self):
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.connect() as db:
            db("DELETE FROM sessions WHERE expires<=?", (now,))
            db("INSERT INTO sessions VALUES (?,?)", (self.key(token), now+43200))
        return token

    @staticmethod
    def key(token):
        return hashlib.sha256(token.encode()).hexdigest()

    def authenticated(self, token):
        with self.connect() as db:
            return bool(db("SELECT 1 FROM sessions WHERE token=? AND expires>?", (self.key(token),int(time.time()))).fetchone())

    def logout(self, token):
        with self.connect() as db:
            db("DELETE FROM sessions WHERE token=?", (self.key(token),))

    def read(self, outlet, month):
        with self.connect() as db:
            row = db("SELECT version,payload FROM periods WHERE outlet=? AND month=?", (outlet,month)).fetchone()
        return {"version":row[0], "state":json.loads(row[1])} if row else {"version":0,"state":{"outlet":outlet,"month":month}}

    def save(self, outlet, month, version, state):
        payload = json.dumps(state, allow_nan=False, separators=(',',':'))
        with self.connect() as db:
            if version == 0:
                changed = db("INSERT INTO periods VALUES (?,?,1,?) ON CONFLICT(outlet,month) DO NOTHING",(outlet,month,payload))
            else:
                changed = db("UPDATE periods SET version=version+1,payload=? WHERE outlet=? AND month=? AND version=?", (payload,outlet,month,version))
            if changed.rowcount != 1:
                raise Conflict("Another device saved changes. Reload this period before editing again.")
            db("INSERT INTO revisions VALUES (?,?,?,?,?)", (outlet,month,version+1,int(time.time()),payload))
        return version+1
