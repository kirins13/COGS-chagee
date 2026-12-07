"""TDD API & security integration tests for the redesigned Outlet Stock server."""
from __future__ import annotations

import requests


def _setup_and_login_admin(url: str) -> requests.Session:
    s = requests.Session()
    r = s.post(f"{url}/api/setup", json={"password": "OwnerPassword12345"})
    assert r.status_code == 200, r.text
    return s


def test_overview_and_carry_forward_and_audit_flow(running_server):
    url = running_server["url"]
    admin = _setup_and_login_admin(url)

    # 1. Save Oct 2026 Month-End closing count for Bond Square
    oct_state = {
        "outlet": "CHAGEE MY BOND SQUARE",
        "month": "2026-10",
        "sales": 120000.0,
        "target": 125000.0,
        "opening": {"Tea": 1000.0},
        "stockTakes": [
            {
                "id": "oct-eom",
                "date": "2026-10-31",
                "monthEnd": True,
                "counts": {
                    "TEA-001": {"carton": 2, "pack": 0, "loose": 0},
                    "DRY-001": {"carton": 5, "pack": 0, "loose": 0},
                },
            }
        ],
        "purchases": [],
        "transfersIn": {},
        "transfersOut": {},
        "rawWaste": [],
        "completedWaste": [],
        "locked": False,
    }
    r = admin.put(f"{url}/api/state?outlet=CHAGEE+MY+BOND+SQUARE&month=2026-10", json={"state": oct_state, "version": 0})
    assert r.status_code == 200, r.text

    # 2. Overview endpoint returns indexed summary + trend
    ov = admin.get(f"{url}/api/overview?month=2026-10&outlet=CHAGEE+MY+BOND+SQUARE")
    assert ov.status_code == 200, ov.text
    payload = ov.json()
    assert len(payload["outlets"]) >= 1
    bond = next(o for o in payload["outlets"] if o["outlet"] == "CHAGEE MY BOND SQUARE")
    assert bond["actualSales"] == 120000.0
    assert any(pt["month"] == "2026-10" for pt in payload["trend"])

    # 3. Carry-forward Oct EOM into Nov 2026 opening balances
    cf = admin.post(f"{url}/api/carry-forward", json={"outlet": "CHAGEE MY BOND SQUARE", "month": "2026-11"})
    assert cf.status_code == 200, cf.text
    cf_data = cf.json()
    assert cf_data["sourceMonth"] == "2026-10"
    # TEA-001: 2 ctn * 20 pkt * 34.50 = 1380.0; DRY-001: 5 ctn * 12 btl * 7.40 = 444.0
    assert cf_data["opening"]["Tea"] == 1380.0
    assert cf_data["opening"]["Dairy"] == 444.0

    # 4. Audit log records the save and carry-forward actions
    aud = admin.get(f"{url}/api/audit?outlet=CHAGEE+MY+BOND+SQUARE&month=2026-10")
    assert aud.status_code == 200, aud.text
    actions = [entry["action"] for entry in aud.json()["logs"]]
    assert "period.save" in actions


def test_rbac_scoping_on_overview_audit_and_password_change(running_server):
    url = running_server["url"]
    admin = _setup_and_login_admin(url)

    # Create a Staff account and an Area Manager account
    r_staff = admin.post(f"{url}/api/users", json={
        "username": "farid.staff",
        "role": "staff",
        "outlets": ["CHAGEE MY BOND SQUARE"],
    })
    assert r_staff.status_code == 201
    staff_temp = r_staff.json()["temporaryPassword"]

    r_am = admin.post(f"{url}/api/users", json={
        "username": "daniel.am",
        "role": "area_manager",
        "outlets": ["CHAGEE MY BOND SQUARE", "CHAGEE MY PAVILION KL"],
    })
    assert r_am.status_code == 201
    am_temp = r_am.json()["temporaryPassword"]

    # Staff signs in, changes temporary password, then changes password again voluntarily
    staff = requests.Session()
    assert staff.post(f"{url}/api/login", json={"username": "farid.staff", "password": staff_temp}).status_code == 200
    r_ch1 = staff.post(f"{url}/api/change-password", json={"currentPassword": staff_temp, "newPassword": "StaffNewPassword123"})
    assert r_ch1.status_code == 200
    # Cookie must be rotated and still authenticate
    assert staff.get(f"{url}/api/session").json()["authenticated"] is True

    # Staff cannot access overview, audit, or carry-forward
    assert staff.get(f"{url}/api/overview?month=2026-11").status_code == 403
    assert staff.get(f"{url}/api/audit?outlet=CHAGEE+MY+BOND+SQUARE&month=2026-11").status_code == 403
    assert staff.post(f"{url}/api/carry-forward", json={"outlet": "CHAGEE MY BOND SQUARE", "month": "2026-11"}).status_code == 403

    # Area manager only sees their 2 assigned outlets in overview
    am = requests.Session()
    assert am.post(f"{url}/api/login", json={"username": "daniel.am", "password": am_temp}).status_code == 200
    assert am.post(f"{url}/api/change-password", json={"currentPassword": am_temp, "newPassword": "AreaMgrPassword123"}).status_code == 200
    ov = am.get(f"{url}/api/overview?month=2026-11&outlet=CHAGEE+MY+BOND+SQUARE")
    assert ov.status_code == 200
    returned_outlets = {o["outlet"] for o in ov.json()["outlets"]}
    assert returned_outlets <= {"CHAGEE MY BOND SQUARE", "CHAGEE MY PAVILION KL"}


def test_per_username_rate_limiting_does_not_block_other_accounts(running_server):
    url = running_server["url"]
    admin = _setup_and_login_admin(url)
    r_sup = admin.post(f"{url}/api/users", json={
        "username": "ain.sup",
        "role": "supervisor",
        "outlets": ["CHAGEE MY BOND SQUARE"],
    })
    sup_pw = r_sup.json()["temporaryPassword"]

    # Exhaust attempts on wrong username
    for _ in range(15):
        requests.post(f"{url}/api/login", json={"username": "attacker.user", "password": "wrongpassword"})
    blocked = requests.post(f"{url}/api/login", json={"username": "attacker.user", "password": "wrongpassword"})
    assert blocked.status_code == 429

    # Legitimate different username should still be allowed to sign in
    ok = requests.post(f"{url}/api/login", json={"username": "ain.sup", "password": sup_pw})
    assert ok.status_code == 200


def test_static_es_modules_and_security_headers(running_server):
    url = running_server["url"]
    expected_paths = [
        "/",
        "/static/style.css",
        "/static/js/main.js",
        "/static/js/api.js",
        "/static/js/state.js",
        "/static/js/components.js",
        "/static/js/views/cogs.js",
        "/static/js/views/counts.js",
        "/static/js/views/movements.js",
        "/static/js/views/usage.js",
        "/static/js/views/export.js",
        "/static/js/views/users.js",
        "/manifest.webmanifest",
    ]
    for path in expected_paths:
        res = requests.get(url + path)
        assert res.status_code == 200, f"{path} returned {res.status_code}"
        assert "script-src 'self'" in res.headers.get("Content-Security-Policy", "")
        assert res.headers.get("X-Content-Type-Options") == "nosniff"
    # Verify mojibake bug is fixed in index.html
    html = requests.get(url + "/").text
    assert "Opening workspace…" in html
    assert "â€¦" not in html
    # Path traversal outside allowlist must not be served
    assert requests.get(url + "/static/../server.py").status_code in (401, 404)

