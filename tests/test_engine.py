"""Tests for the Excel catalog, COGS calculator, and XML-patching exporter."""
from __future__ import annotations

import io
from openpyxl import load_workbook

import engine


def test_catalog_loads_synthetic_workbook(template_path):
    cat = engine.catalog(template_path)
    assert len(cat["items"]) == 16
    assert "CHAGEE MY BOND SQUARE" in cat["outlets"]
    assert len(cat["outlets"]) == 12
    assert len(cat["rawWaste"]) == 5
    assert any(not x["unavailable"] for x in cat["completedWaste"])


def test_calculate_and_export_roundtrip(template_path):
    state = {
        "outlet": "CHAGEE MY BOND SQUARE",
        "month": "2026-11",
        "sales": 100000.0,
        "target": 110000.0,
        "opening": {"Tea": 5000.0, "Dairy": 3000.0},
        "counts": {"TEA-001": {"carton": 2, "pack": 5, "loose": 250}},
        "purchases": [
            {"date": "2026-11-10", "soNumber": "100-SO-2611-0001", "items": {"TEA-001": 10, "DRY-001": 24}}
        ],
        "rawWaste": [{"day": 12, "item": "3", "qty": 2}],
        "completedWaste": [{"day": 14, "item": "27", "qty": 3}],
    }
    rep = engine.report(template_path, state)
    assert rep["totals"]["opening"] == 8000.0
    assert rep["totals"]["purchases"] > 0
    assert rep["cogsPercent"] is not None

    blob = engine.export(template_path, state)
    wb = load_workbook(io.BytesIO(blob), data_only=False)
    assert wb.sheetnames == engine.SHEETS
    assert wb["COGS"]["B2"].value == "CHAGEE MY BOND SQUARE"
    wb.close()
