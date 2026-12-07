"""Shared pytest fixtures for Outlet Stock tests."""
from __future__ import annotations

import threading
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.fixtures import build_synthetic_template  # noqa: E402
import server  # noqa: E402
from store import Store  # noqa: E402


@pytest.fixture(scope="session")
def template_path(tmp_path_factory: pytest.TempPathFactory) -> Path:
    base = tmp_path_factory.mktemp("workbook")
    return build_synthetic_template(base / "template.xlsx")


@pytest.fixture()
def store(tmp_path: Path) -> Store:
    return Store(tmp_path / "private")


@pytest.fixture()
def running_server(template_path: Path, tmp_path: Path):
    st = Store(tmp_path / "private")
    app = server.App(("127.0.0.1", 0), template_path, st)
    thread = threading.Thread(target=app.serve_forever, daemon=True)
    thread.start()
    try:
        yield {
            "url": f"http://127.0.0.1:{app.server_port}",
            "port": app.server_port,
            "store": st,
            "app": app,
            "template": template_path,
        }
    finally:
        app.shutdown()
        app.server_close()
