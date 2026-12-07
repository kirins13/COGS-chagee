"""Synthetic 9-sheet Operations COGS workbook fixture matching private/template.xlsx."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from openpyxl import Workbook

import engine

OUTLETS = [
    "CHAGEE MY BOND SQUARE",
    "CHAGEE MY PAVILION KL",
    "CHAGEE MY SUNWAY PYRAMID",
    "CHAGEE MY MID VALLEY MEGAMALL",
    "CHAGEE MY ONE UTAMA",
    "CHAGEE MY TRX EXCHANGE",
    "CHAGEE MY IOI CITY MALL",
    "CHAGEE MY GURNEY PLAZA",
    "CHAGEE MY QUEENSBAY MALL",
    "CHAGEE MY MID VALLEY SOUTHKEY",
    "CHAGEE MY IMAGO SHOPPING MALL",
    "CHAGEE MY SURIA KLCC",
]

# (sku, name, spec, unit, price, do_price, group_key, eom_formula, do_row)
CATALOG_ITEMS = [
    ("DRY-001", "Fresh Pasteurized Milk 1L", "1L x 12 btl / ctn", "btl", 7.40, 7.40, "Dairy Products", "=G{r}*12+H{r}+I{r}/1000", 6),
    ("DRY-002", "Signature Light Creamer Base", "1L x 12 btl / ctn", "btl", 11.80, 11.80, "Dairy Products", "=G{r}*12+H{r}+I{r}/1000", 7),
    ("FRT-001", "Fresh Calamansi Puree Pouch", "1kg x 10 pkt / ctn", "pkt", 22.00, 22.00, "Fruit", "=G{r}*10+H{r}+I{r}/1000", 30),
    ("FRT-002", "White Peach Pulp Concentrate", "1kg x 10 pkt / ctn", "pkt", 26.50, 26.50, "Fruit", "=G{r}*10+H{r}+I{r}/1000", 31),
    ("PKG-001", "CHAGEE Signature Tall Cup 500ml", "50 pcs x 20 pack / ctn", "pack", 14.20, 14.20, "Packaging", "=G{r}*20+H{r}+I{r}/50", 60),
    ("PKG-002", "CHAGEE Embossed Cup Lid 90mm", "50 pcs x 20 pack / ctn", "pack", 6.80, 6.80, "Packaging", "=G{r}*20+H{r}+I{r}/50", 61),
    ("BAG-001", "Thermal Double Cup Carrier Bag", "100 pcs x 10 pack / ctn", "pack", 18.50, 18.50, "Packaging Bag", "=G{r}*10+H{r}+I{r}/100", 90),
    ("BAG-002", "Single Cup Signature Paper Bag", "100 pcs x 10 pack / ctn", "pack", 12.00, 12.00, "Packaging Bag", "=G{r}*10+H{r}+I{r}/100", 91),
    ("SYR-001", "White Peach Oolong Syrup", "1.2kg x 12 btl / ctn", "btl", 19.60, 19.60, "Jam/ Syrup", "=G{r}*12+H{r}+I{r}/1200", 138),
    ("SYR-002", "Golden Cane Sugar Syrup", "2.5kg x 6 btl / ctn", "btl", 15.40, 15.40, "Jam/ Syrup", "=G{r}*6+H{r}+I{r}/2500", 139),
    ("LSE-001", "Roasted Pine Nut Topping", "500g x 10 pkt / ctn", "pkt", 29.00, 29.00, "Loose Ingredients", "=G{r}*10+H{r}+I{r}/500", 147),
    ("LSE-002", "Osmanthus Jelly Powder", "1kg x 10 pkt / ctn", "pkt", 18.00, 18.00, "Loose Ingredients", "=G{r}*10+H{r}+I{r}/1000", 148),
    ("TEA-001", "BO-YA Jasmine Green Tea Leaves", "500g x 20 pkt / ctn", "pkt", 34.50, 34.50, "Tea", "=G{r}*20+H{r}+I{r}/500", 152),
    ("TEA-002", "Da Hong Pao Oolong Tea Base", "500g x 20 pkt / ctn", "pkt", 42.00, 42.00, "Tea", "=G{r}*20+H{r}+I{r}/500", 153),
    ("ANP-001", "CHAGEE Ceramic Tumbler Gift Box", "12 set / ctn", "set", 45.00, 45.00, "A&P", "=G{r}*12+H{r}", 206),
    ("ANP-002", "Signature Tea Coaster Pack", "20 pack / ctn", "pack", 8.50, 8.50, "A&P", "=G{r}*20+H{r}", 221),
]

RAW_WASTE_ITEMS = [
    ("Dairy Products", "RW-1", "Fresh Pasteurized Milk (spoilage)", 7.40, "btl"),
    ("Fruit", "RW-2", "Fresh Calamansi Puree (expired)", 22.00, "pkt"),
    ("Jam/ Syrup", "RW-3", "White Peach Oolong Syrup (spilled)", 19.60, "btl"),
    ("Loose Ingredients", "RW-4", "Osmanthus Jelly Batch", 18.00, "pkt"),
    ("Tea", "RW-5", "Brewed Jasmine Green Tea Base", 3.50, "L"),
]

COMPLETED_WASTE_ITEMS = [
    (3, "Tea Base", "Brewed Jasmine Base (unlinked)", 2.10, "L"),
    (27, "Fresh Milk Tea", "BO-YA Jasmine Green Milk Tea (R)", 4.80, "cup"),
    (28, "Fresh Milk Tea", "Da Hong Pao Milk Tea (L)", 5.60, "cup"),
    (29, "Fruit Tea", "White Peach Oolong Tea (L)", 5.10, "cup"),
]


def build_synthetic_template(target: Path) -> Path:
    """Create a valid 9-sheet Operations COGS workbook compatible with engine.py."""
    wb = Workbook()
    first_sheet = wb.active
    first_sheet.title = engine.SHEETS[0]
    for title in engine.SHEETS[1:]:
        wb.create_sheet(title=title)

    # 1. list sheet
    ws_list = wb["list"]
    ws_list["B4"] = "Outlet Name"
    for idx, outlet in enumerate(OUTLETS, start=5):
        ws_list[f"B{idx}"] = outlet

    # 2. COGS sheet
    ws_cogs = wb["COGS"]
    ws_cogs["A2"] = "Outlet"
    ws_cogs["A3"] = "Month"
    ws_cogs["B5"] = "=G20/B6"
    ws_cogs["B8"] = "=B6-B7"
    ws_cogs["C8"] = "=B6/B7"
    ws_cogs["B22"] = "=G20/30"
    ws_cogs["B23"] = "=F20/B22"
    for idx, cat_name in enumerate(engine.CATEGORY.values()):
        row = 11 + idx
        do_sum_row = 244 + (9 if idx == 7 else idx)
        eom_sum_row = 235 + (9 if idx == 7 else idx)
        ws_cogs[f"A{row}"] = cat_name
        ws_cogs[f"C{row}"] = f"='Purchase (DO)'!C{do_sum_row}"
        ws_cogs[f"D{row}"] = f"='Transfer In'!C{eom_sum_row}"
        ws_cogs[f"E{row}"] = f"='Transfer Out'!C{eom_sum_row}"
        ws_cogs[f"F{row}"] = f"='EOM Inventory'!C{eom_sum_row}"
        ws_cogs[f"G{row}"] = f"=B{row}+C{row}+D{row}-E{row}-F{row}"
        ws_cogs[f"H{row}"] = f"=G{row}/$B$6"
        if idx not in (3, 7):
            ws_cogs[f"I{row}"] = f"=0"
        if idx != 7:
            ws_cogs[f"J{row}"] = f"=I{row}/$B$6"
    ws_cogs["I19"] = "='Wastage (Completed Waste)'!AP189"
    ws_cogs["J19"] = "=I19/$B$6"
    for col in "BCDEFGI":
        ws_cogs[f"{col}20"] = f"=SUM({col}11:{col}18)"
    ws_cogs["H20"] = "=G20/$B$6"
    ws_cogs["J20"] = "=I20/$B$6"

    # 3. Purchase (DO) sheet
    ws_do = wb[engine.DO]
    ws_do.merge_cells("G3:P3")
    ws_do["G3"] = "Delivery Orders"
    ws_do["A4"] = "Item"
    ws_do["H4"] = "SO No"
    ws_do["H5"] = "Date"
    # Header template rows at 136 & 137 copied by layout_purchase_sheet
    ws_do["G136"] = "SO No"
    ws_do["G137"] = "Date"
    for col_i in range(8, 17):
        ws_do.cell(row=136, column=col_i, value="")
        ws_do.cell(row=137, column=col_i, value="")
    for sku, name, spec, unit, _price, do_price, group, _formula, do_row in CATALOG_ITEMS:
        ws_do[f"A{do_row}"] = sku
        ws_do[f"B{do_row}"] = name
        ws_do[f"C{do_row}"] = spec
        ws_do[f"D{do_row}"] = unit
        ws_do[f"E{do_row}"] = do_price
        ws_do[f"F{do_row}"] = group
        ws_do[f"Q{do_row}"] = f"=SUM(H{do_row}:P{do_row})*E{do_row}"
    for idx, group_key in enumerate(engine.CATEGORY.keys()):
        r = 244 + (9 if idx == 7 else idx)
        ws_do[f"B{r}"] = group_key
        ws_do[f"C{r}"] = f"=SUMIF($F$5:$F$240,B{r},$Q$5:$Q$240)"
    ws_do["B251"] = "Total (excl. A&P)"
    ws_do["C251"] = "=SUM(C244:C250)"
    ws_do["A254"] = "End"

    # 4. EOM Inventory, Transfer In, Transfer Out
    for sheet_name in (engine.EOM, "Transfer In", "Transfer Out"):
        ws = wb[sheet_name]
        ws["A4"] = "SKU"
        for idx, (sku, name, spec, unit, price, _do_price, group, formula, _do_row) in enumerate(CATALOG_ITEMS, start=5):
            ws[f"A{idx}"] = sku
            ws[f"B{idx}"] = name
            ws[f"C{idx}"] = spec
            ws[f"D{idx}"] = unit
            ws[f"E{idx}"] = price
            ws[f"F{idx}"] = group
            ws[f"J{idx}"] = formula.format(r=idx)
            ws[f"K{idx}"] = f"=J{idx}*E{idx}"

    # 5. Wastage (Raw Mat)
    ws_raw = wb[engine.RAW]
    for idx, (group, code, name, price, unit) in enumerate(RAW_WASTE_ITEMS, start=3):
        ws_raw[f"A{idx}"] = group
        ws_raw[f"B{idx}"] = code
        ws_raw[f"C{idx}"] = name
        ws_raw[f"D{idx}"] = price
        ws_raw[f"E{idx}"] = unit

    # 6. Wastage (Completed Waste)
    ws_fin = wb[engine.FINISHED]
    for row_num, group, name, price, unit in COMPLETED_WASTE_ITEMS:
        ws_fin[f"A{row_num}"] = group
        ws_fin[f"B{row_num}"] = name
        ws_fin[f"C{row_num}"] = price
        ws_fin[f"D{row_num}"] = unit

    raw_bytes = io.BytesIO()
    wb.save(raw_bytes)
    wb.close()

    # Patch xl/styles.xml (ensure >= 132 cellXfs and <numFmts>) and xl/worksheets/sheet3.xml (<cols>)
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    ET.register_namespace("", ns)
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw_bytes.getvalue()), "r") as zin, zipfile.ZipFile(out, "w") as zout:
        for info in zin.infolist():
            data = zin.read(info)
            if info.filename == "xl/styles.xml":
                root = ET.fromstring(data)
                num_fmts = root.find(f"{{{ns}}}numFmts")
                if num_fmts is None:
                    num_fmts = ET.Element(f"{{{ns}}}numFmts", count="1")
                    ET.SubElement(num_fmts, f"{{{ns}}}numFmt", numFmtId="164", formatCode="dd/mm/yyyy")
                    root.insert(0, num_fmts)
                xfs = root.find(f"{{{ns}}}cellXfs")
                while len(xfs) <= 132:
                    ET.SubElement(xfs, f"{{{ns}}}xf", numFmtId="0", fontId="0", fillId="0", borderId="0", xfId="0")
                xfs.set("count", str(len(xfs)))
                data = ET.tostring(root, encoding="UTF-8", xml_declaration=True)
            elif info.filename == "xl/worksheets/sheet3.xml":
                root = ET.fromstring(data)
                if root.find(f"{{{ns}}}cols") is None:
                    cols = ET.Element(f"{{{ns}}}cols")
                    ET.SubElement(cols, f"{{{ns}}}col", min="1", max="17", width="14")
                    sheet_data = root.find(f"{{{ns}}}sheetData")
                    idx = list(root).index(sheet_data)
                    root.insert(idx, cols)
                data = ET.tostring(root, encoding="UTF-8", xml_declaration=True)
            zout.writestr(info, data)

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(out.getvalue())
    return target
