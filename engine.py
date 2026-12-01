"""Mobile stock entry mappings for the Operations COGS workbook.

The exporter patches only worksheet cells and recalculation settings inside a
copy of the original ZIP. Excel comments, print settings and other parts survive.
"""
import ast
import calendar
import io
import math
import operator
import os
import re
import zipfile
from collections import defaultdict
from copy import deepcopy
from datetime import date
from functools import lru_cache
from pathlib import Path

from lxml import etree as ET
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter, column_index_from_string
from openpyxl.utils.datetime import to_excel

EOM = "EOM Inventory"
ACTIVE_OUTLET = "CHAGEE MY BOND SQUARE"
DO = "Purchase (DO)"
RAW = "Wastage (Raw Mat)"
FINISHED = "Wastage (Completed Waste)"
CATEGORY = {
    "Dairy Products": "Dairy", "Fruit": "Fruit", "Packaging": "Packaging",
    "Packaging Bag": "Packaging Bag", "Jam/ Syrup": "Sugar/Syrup",
    "Loose Ingredients": "Loose Ingredients", "Tea": "Tea", "A&P": "A&P (Merchandise)"
}
INPUTS = {"carton": "G", "pack": "H", "loose": "I"}
SHEETS = ["list", "COGS", DO, "Transfer In", "Transfer Out", "Stock Variance", EOM, RAW, FINISHED]
XML = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


def arithmetic(node, values):
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        return node.value
    if isinstance(node, ast.Name) and node.id in values:
        return values[node.id]
    if isinstance(node, ast.BinOp) and type(node.op) in OPS:
        return OPS[type(node.op)](arithmetic(node.left, values), arithmetic(node.right, values))
    raise ValueError("Unsupported conversion in this workbook.")


def fields(formula, spec, unit):
    expr = ast.parse(re.sub(r"([GHI])[0-9]+", r"\1", formula[1:]), mode="eval").body
    spec_lower = (spec or "").lower()
    loose_unit = unit
    if re.search(r"\d\s*(kg|g|gm)\b", spec_lower):
        loose_unit = "g"
    elif re.search(r"\d\s*(ml|l)\b", spec_lower):
        loose_unit = "ml"
    else:
        match = re.search(r"\d\s*(pcs|pc|set|rolls?|pkt|pack|box|bag)", spec_lower)
        if match:
            loose_unit = match.group(1)
    pack = next((s for s in ("bottle","btl","box","bag","pack","pkt") if "/" + s in spec_lower), "pack")
    if unit not in ("ctn","pcs","set","roll"):
        pack = unit
    labels = {"carton": "Cartons", "pack": "Full units (" + pack + ")", "loose": "Loose (" + str(loose_unit) + ")"}
    result = []
    for key, col in INPUTS.items():
        factor = arithmetic(expr, {v: int(v == col) for v in INPUTS.values()})
        if factor:
            result.append({"key":key, "factor":factor, "label":labels[key]})
    return result


def catalog(template):
    path = os.path.abspath(template)
    stat = os.stat(path)
    return _catalog(path, stat.st_size, stat.st_mtime_ns)


@lru_cache(maxsize=3)
def _catalog(path, size, modified):
    workbook = load_workbook(path, read_only=True)
    cached = load_workbook(path, read_only=True, data_only=True)
    try:
        if workbook.sheetnames != SHEETS:
            raise ValueError("Choose the Operations COGS workbook with its original nine worksheets.")
        purchase = {str(r[0]): (n,r[4]) for n,r in enumerate(cached[DO].iter_rows(min_row=6,max_row=240,
                    max_col=6, values_only=True),6) if r[0] is not None and r[0] != "Item"}
        items = []
        source = workbook[EOM].iter_rows(min_row=5,max_row=230,max_col=11,values_only=True)
        prices = cached[EOM].iter_rows(min_row=5,max_row=230,min_col=5,max_col=5,values_only=True)
        for n,(r,p) in enumerate(zip(source,prices),5):
            sku,name,spec,unit,_,group = r[:6]
            doc_row, doc_price = purchase[str(sku)]
            items.append(dict(id=str(sku),name=name.strip(),spec=spec or "",unit=unit,category=CATEGORY[group],
                              price=p[0],purchasePrice=doc_price,fields=fields(r[9],spec,unit),row=n,doRow=doc_row))
        listed = cached["list"].iter_rows(min_row=5,min_col=2,max_col=2,values_only=True)
        outlets=list(dict.fromkeys(name for (name,) in listed if name))
        if ACTIVE_OUTLET not in outlets:
            raise ValueError("The template is missing " + ACTIVE_OUTLET)
        result = dict(items=items, categories=list(CATEGORY.values()), outlets=outlets)
        for key,sheet,last in (("rawWaste",RAW,71),("completedWaste",FINISHED,189)):
            entries=[]
            for n,row in enumerate(cached[sheet].iter_rows(min_row=3,max_row=last,max_col=5,values_only=True),3):
                raw = sheet == RAW
                group,name,price,unit = (row[0],row[2],row[3],row[4]) if raw else row[:4]
                reason = None
                if price is None:
                    reason = "No unit cost in the template."
                if not raw and n <= 26:
                    reason = "The template's tea-base subtotal is not linked to the COGS report."
                entries.append(dict(id=str(n),name=name,category=group,unit=unit,price=price,unavailable=reason,row=n))
            result[key]=entries
        return result
    finally:
        workbook.close()
        cached.close()


def number(value, label):
    if type(value) not in (int,float) or not math.isfinite(value) or value < 0 or value > 1e12:
        raise ValueError(label + " must be a finite, non-negative number up to 1 trillion.")
    return value


def mapping(value, label):
    if not isinstance(value, dict):
        raise ValueError(label + " must be an object.")
    return value


def records(value, label, limit):
    if not isinstance(value,list) or len(value)>limit:
        raise ValueError(f"{label} allows up to {limit} entries.")
    return value


def text_value(value, label, maximum):
    if not isinstance(value,str) or len(value)>maximum or any(ord(c)<32 for c in value):
        raise ValueError(label+" contains unsupported text.")
    return value


def calculate(template,state):
    meta=catalog(template)
    mapping(state,"Session")
    month=state.get("month","2026-11")
    if not isinstance(month,str) or not re.fullmatch(r"\d{4}-\d{2}",month):
        raise ValueError("Choose a valid month.")
    first=date.fromisoformat(month+"-01")
    if first.year<1901 or first.year>9998:
        raise ValueError("Choose a supported year.")
    days=calendar.monthrange(first.year,first.month)[1]
    end=first.replace(day=days)
    outlet=state.get("outlet","")
    if outlet and outlet not in meta["outlets"]:
        raise ValueError("Choose an outlet from the workbook.")
    edits=defaultdict(dict)
    caches=defaultdict(dict)
    sales=state.get("sales")
    target=state.get("target")
    for key,val in (("B6",sales),("B7",target),("B25",state.get("expiredPackaging"))):
        if val is not None:
            edits["COGS"][key]=number(val,"Sales, target or expired packaging")
    edits["COGS"].update(B2=outlet or None,B3=first)
    for sheet in (DO,"Transfer In","Transfer Out",EOM):
        edits[sheet]["E2"]=outlet or None
    for sheet in ("Transfer In","Transfer Out",EOM):
        edits[sheet]["I2"]=end
    inventory={i["id"]:i for i in meta["items"]}
    metrics=("opening","purchases","transferIn","transferOut","closing","usage","wastage")
    lines={c:dict.fromkeys(metrics,0) for c in meta["categories"]}
    for c,v in mapping(state.get("opening",{}),"Opening balances").items():
        if c not in lines:
            raise ValueError("Unknown opening balance category.")
        lines[c]["opening"]=number(v,"Opening value")
        edits["COGS"]["B"+str(11+meta["categories"].index(c))]=v
    counted=0
    for key,sheet,metric in (("counts",EOM,"closing"),("transfersIn","Transfer In","transferIn"),("transfersOut","Transfer Out","transferOut")):
        for sku,entry in mapping(state.get(key,{}),key).items():
            if sku not in inventory:
                raise ValueError("Unknown stock item.")
            item=inventory[sku]
            entry=mapping(entry,"Count")
            allowed={f["key"]:f["factor"] for f in item["fields"]}
            if entry.keys()-allowed.keys():
                raise ValueError("Unsupported count unit for "+item["name"])
            converted=0
            present=False
            for field,v in entry.items():
                if v is None:
                    continue
                val=number(v,"Quantity")
                present=True
                edits[sheet][INPUTS[field]+str(item["row"])]=val
                converted+=val*allowed[field]
            if key=="counts" and present:
                counted+=1
            cost=converted*item["price"]
            lines[item["category"]][metric]+=cost
            caches[sheet]["J"+str(item["row"])]=converted
            caches[sheet]["K"+str(item["row"])]=cost
    doc_values=defaultdict(float)
    category_starts={}
    for item in inventory.values():
        category=item["category"]
        category_starts[category]=min(category_starts.get(category,item["doRow"]),item["doRow"])
    next_column=defaultdict(lambda: 8)
    documents=records(state.get("purchases",[]),"Monthly purchase documents",20)
    dated_orders=[]
    for doc in documents:
        mapping(doc,"Purchase")
        date_text=doc.get("date")
        if not isinstance(date_text,str) or not re.fullmatch(month+r"-\d{2}",date_text):
            raise ValueError("Delivery date must be in the selected month.")
        received=date.fromisoformat(date_text)
        ref=text_value(doc.get("reference","") or "","Document reference",128)
        so_number=text_value(doc.get("soNumber",ref),"SO number",128).strip()
        dated_orders.append((received,so_number,mapping(doc.get("items",{}),"Delivery quantities")))
    for received,so_number,items in sorted(dated_orders,key=lambda order:order[0]):
        entered_categories=set()
        for sku,v in items.items():
            if sku not in inventory:
                raise ValueError("Unknown purchase item.")
            item=inventory[sku]
            category=item["category"]
            qty=number(v,"Received quantity")
            entered_categories.add(category)
            cost=qty*item["purchasePrice"]
            lines[category]["purchases"]+=cost
            col=get_column_letter(next_column[category])
            edits[DO][col+str(purchase_row(item["doRow"]))]=qty
            doc_values[purchase_row(item["doRow"])]+=cost
        for category in entered_categories:
            start=purchase_row(category_starts[category])
            col=get_column_letter(next_column[category])
            edits[DO][col+str(start-2)]=so_number or None
            edits[DO][col+str(start-1)]=received
            next_column[category]+=1
    caches[DO].update({"R"+str(n):v for n,v in doc_values.items()})
    complete_waste=0
    for key,sheet in (("rawWaste",RAW),("completedWaste",FINISHED)):
        items={i["id"]:i for i in meta[key]}
        daily=defaultdict(float)
        for entry in records(state.get(key,[]),key,10000):
            mapping(entry,"Wastage")
            item=items.get(str(entry.get("item")))
            if not item or item["unavailable"]:
                raise ValueError(item["unavailable"] if item else "Unknown wastage item.")
            day=entry.get("day")
            if type(day)!=int or not 1<=day<=days:
                raise ValueError("Wastage date must be within the month.")
            daily[item["row"],day]+=number(entry.get("qty"),"Wastage quantity")
        weeks=defaultdict(float)
        monthly=defaultdict(float)
        start=6 if key=="rawWaste" else 5
        for (row,day),qty in daily.items():
            week=(day-1)//7
            edits[sheet][get_column_letter(start+day-1+week)+str(row)]=qty
            weeks[row,week]+=qty
            monthly[row]+=qty
        for (row,week),qty in weeks.items():
            caches[sheet][get_column_letter(start+min(7*(week+1),31)+week)+str(row)]=qty
        for row,qty in monthly.items():
            item=items[str(row)]
            amount=item["price"]*qty
            if sheet==RAW:
                lines[CATEGORY[item["category"]]]["wastage"]+=amount
                caches[sheet]["AP"+str(row)]=qty
                caches[sheet]["AQ"+str(row)]=amount
            else:
                complete_waste+=amount
                caches[sheet]["AO"+str(row)]=amount
    for n,c in ((13,"Dairy"),(28,"Fruit"),(37,"Sugar/Syrup"),(46,"Loose Ingredients"),(71,"Tea")):
        caches[RAW]["AR"+str(n)]=lines[c]["wastage"]
    caches[FINISHED]["AP189"]=complete_waste
    lines["Packaging"]["wastage"]=state.get("expiredPackaging") or 0
    for index,(category,line) in enumerate(lines.items()):
        line["usage"]=line["opening"]+line["purchases"]+line["transferIn"]-line["transferOut"]-line["closing"]
        n=str(11+index)
        for metric,col in (("purchases","C"),("transferIn","D"),("transferOut","E"),("closing","F"),("usage","G")):
            caches["COGS"][col+n]=line[metric]
        if index not in (3,7):
            caches["COGS"]["I"+n]=line["wastage"]
        caches["COGS"]["H"+n]=line["usage"]/sales if sales else None
        if index!=7:
            caches["COGS"]["J"+n]=line["wastage"]/sales if sales else None
        for sheet,metric,base in ((DO,"purchases",244),(EOM,"closing",235),("Transfer In","transferIn",235),("Transfer Out","transferOut",235)):
            sr=base+(9 if index==7 else index)
            caches[sheet]["C"+str(purchase_row(sr) if sheet==DO else sr)]=line[metric]
    for sheet,metric,n in ((DO,"purchases",251),(EOM,"closing",242),("Transfer In","transferIn",242),("Transfer Out","transferOut",242)):
        caches[sheet]["C"+str(purchase_row(n) if sheet==DO else n)]=sum(l[metric] for k,l in lines.items() if k!="A&P (Merchandise)")
    totals={metric:sum(l[metric] for l in lines.values()) for metric in metrics}
    totals["wastage"]+=complete_waste
    daily_usage=totals["usage"]/days
    stock_days=totals["closing"]/daily_usage if daily_usage else None
    cogs=totals["usage"]/sales if sales else None
    waste=totals["wastage"]/sales if sales else None
    main=caches["COGS"]
    for metric,col in zip(metrics,"BCDEFGI"):
        main[col+"20"]=totals[metric]
    main.update(B5=cogs,B8=(sales or 0)-(target or 0),C8=(sales or 0)/target if target else None,
                H20=cogs,I19=complete_waste,J19=complete_waste/sales if sales else None,
                J20=waste,B22=daily_usage,B23=stock_days)
    return (dict(categories=[dict(category=c,**l) for c,l in lines.items()],totals=totals,
                 cogsPercent=cogs*100 if cogs is not None else None,wastagePercent=waste*100 if waste is not None else None,
                 actualNetSales=sales,targetNetSales=target,averageDailyUsage=daily_usage,stockHoldingDays=stock_days,
                 counted=counted,totalItems=len(inventory),completedWaste=complete_waste),
            edits,caches,days)


def report(template,state):
    return calculate(template,state)[0]


# These four category blocks follow Jam/Syrup without their own headers in the template.
EXTRA_PURCHASE_HEADERS = (147, 152, 206, 221)


def purchase_row(row):
    return row + 2 * sum(start <= row for start in EXTRA_PURCHASE_HEADERS)


def purchase_ref(ref):
    col, row = re.fullmatch(r"([A-Z]+)([0-9]+)", ref).groups()
    return ("R" if col == "Q" else col) + str(purchase_row(int(row)))


def layout_purchase_sheet(data):
    root = ET.fromstring(data)
    sheet = root.find(XML+"sheetData")
    header = [deepcopy(sheet.find(f"{XML}row[@r='{n}']")) for n in (136,137)]
    original_rows = list(sheet)
    def position(row, dest):
        row.set("r",str(dest))
        row.attrib.pop("spans",None)
        for cell in list(row.findall(XML+"c")):
            col = re.match(r"[A-Z]+",cell.get("r"))[0]
            if col == "P":
                # Copy the final DO slot's formatting for the tenth document.
                slot = ET.Element(XML+"c",r="Q"+str(dest),s=cell.get("s","0"))
                row.insert(row.index(cell)+1,slot)
            cell.set("r",("R" if col=="Q" else col)+str(dest))
    for row in original_rows:
        n = int(row.get("r"))
        dest = purchase_row(n)
        if n in EXTRA_PURCHASE_HEADERS:
            for offset, source in enumerate(header):
                copy = deepcopy(source)
                position(copy,dest-2+offset)
                sheet.insert(sheet.index(row),copy)
        position(row,dest)
        for cell in row.findall(XML+"c"):
            formula = cell.find(XML+"f")
            if formula is None:
                continue
            formula.attrib.clear()
            if cell.get("r").startswith("R"):
                formula.text = f"SUM(H{dest}:Q{dest})*E{dest}"
            elif n==251:
                formula.text = f"SUM(C{purchase_row(244)}:C{purchase_row(250)})"
            else:
                end = purchase_row(240)
                formula.text = f"SUMIF($F$5:$F${end},B{dest},$R$5:$R${end})"
    for col in root.find(XML+"cols"):
        for key in ("min","max"):
            value=int(col.get(key))
            if 16 <= value < 16384:
                col.set(key,str(value+1))
    root.find(XML+"dimension").set("ref",f"A2:R{purchase_row(254)}")
    root.find(".//"+XML+"mergeCell").set("ref","G3:Q3")
    return ET.tostring(root,encoding="UTF-8")


def purchase_date_style(data):
    root=ET.fromstring(data)
    formats=root.find(XML+"numFmts")
    number_id=max([163]+[int(f.get("numFmtId")) for f in formats])+1
    ET.SubElement(formats,XML+"numFmt",numFmtId=str(number_id),formatCode="dd/mm/yyyy")
    formats.set("count",str(len(formats)))
    styles=root.find(XML+"cellXfs")
    style=deepcopy(styles[131])  # Date header in H5 of the source template.
    style.set("numFmtId",str(number_id))
    style.set("applyNumberFormat","1")
    index=len(styles)
    styles.append(style)
    styles.set("count",str(len(styles)))
    return ET.tostring(root,encoding="UTF-8"),str(index)


def patch_sheet(data, values, caches, daily_divisor=None, date_style=None):
    root=ET.fromstring(data)
    sheet_data=root.find(XML+"sheetData")
    rows={int(row.get("r")):row for row in sheet_data}
    def cell_at(ref):
        letters, digits=re.fullmatch(r"([A-Z]+)(\d+)",ref).groups()
        n=int(digits)
        row=rows.get(n)
        if row is None:
            row=ET.Element(XML+"row",r=digits)
            sheet_data.insert(sum(x<n for x in rows),row)
            rows[n]=row
        cell=row.find(f"{XML}c[@r='{ref}']")
        if cell is None:
            cell=ET.Element(XML+"c",r=ref)
            col=column_index_from_string(letters)
            idx=sum(column_index_from_string(re.match(r"[A-Z]+",c.get("r")).group())<col for c in row if c.tag==XML+"c")
            row.insert(idx,cell)
        return cell
    for ref,value in values.items():
        cell=cell_at(ref)
        if cell.find(XML+"f") is not None:
            raise ValueError("Input overlaps a formula at "+ref)
        for child in list(cell):
            cell.remove(child)
        cell.attrib.pop("t",None)
        if isinstance(value,date):
            if date_style is not None:
                cell.set("s",date_style)
            # ISO dates stay human-readable even in template slots formatted General.
            cell.set("t","d")
            ET.SubElement(cell,XML+"v").text=value.isoformat()+"T00:00:00"
        elif isinstance(value,str):
            cell.set("t","inlineStr")
            ET.SubElement(ET.SubElement(cell,XML+"is"),XML+"t").text=value
        elif value is not None:
            ET.SubElement(cell,XML+"v").text=str(value)
    for ref,value in caches.items():
        cell=cell_at(ref)
        formula=cell.find(XML+"f")
        if formula is None:
            continue
        cached=cell.find(XML+"v")
        if cached is None:
            cached=ET.SubElement(cell,XML+"v")
        if value is None:
            cell.set("t","e")
            cached.text="#DIV/0!"
        else:
            cell.attrib.pop("t",None)
            cached.text=format(value,".16g")
    if daily_divisor and daily_divisor!=30:
        cell_at("B22").find(XML+"f").text=f"G20/{daily_divisor}"
    return ET.tostring(root,encoding="UTF-8",xml_declaration=True,standalone=True)


def export_stock_count(catalog, outlet, take):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Stock count"
    sheet.append(["Outlet", outlet])
    sheet.append(["Stock take date", date.fromisoformat(take["date"])])
    sheet["B2"].number_format = "dd/mm/yyyy"
    sheet.append(["Month end", "Yes" if take["monthEnd"] else "No"])
    sheet.append([])
    sheet.append(["Item code", "Item", "Category", "Specification", "Cartons", "Full units",
                  "Full unit label", "Loose quantity", "Loose unit label", "Total quantity", "Unit"])
    for item in catalog["items"]:
        counts = take["counts"].get(item["id"], {})
        labels = {f["key"]: f["label"] for f in item["fields"]}
        quantities = [counts[f["key"]] * f["factor"] for f in item["fields"]
                      if counts.get(f["key"]) is not None]
        sheet.append([item["id"], item["name"], item["category"], item["spec"],
                      counts.get("carton"), counts.get("pack"), labels.get("pack"),
                      counts.get("loose"), labels.get("loose"), sum(quantities) if quantities else None,
                      item["unit"]])
    for cell in sheet[5]:
        cell.fill = PatternFill("solid", fgColor="104832")
        cell.font = Font(bold=True, color="FFFFFF")
    for col, width in enumerate((18,44,24,32,12,14,22,18,22,18,12),1):
        sheet.column_dimensions[get_column_letter(col)].width = width
    sheet.freeze_panes = "C6"
    sheet.auto_filter.ref = f"A5:K{sheet.max_row}"
    result = io.BytesIO()
    workbook.save(result)
    return result.getvalue()


def export(template,state):
    state = {"outlet": ACTIVE_OUTLET, **state}
    _,values,caches,days=calculate(template,state)
    output=io.BytesIO()
    with zipfile.ZipFile(template) as original, zipfile.ZipFile(output,"w") as result:
        styles,date_style=purchase_date_style(original.read("xl/styles.xml"))
        for info in original.infolist():
            data=original.read(info)
            match=re.fullmatch(r"xl/worksheets/sheet([1-9]).xml",info.filename)
            if match:
                sheet=SHEETS[int(match.group(1))-1]
                if sheet==DO:
                    data=layout_purchase_sheet(data)
                elif sheet=="COGS":
                    root=ET.fromstring(data)
                    for formula in root.iter(XML+"f"):
                        if formula.text and formula.text.startswith("'Purchase (DO)'!C"):
                            ref=formula.text.split("!")[1]
                            formula.text="'Purchase (DO)'!"+purchase_ref(ref)
                    data=ET.tostring(root,encoding="UTF-8")
                if sheet=="list":
                    listing=ET.fromstring(data)
                    for cell in listing.iter(XML+"c"):
                        address=cell.get("r","")
                        if re.fullmatch(r"B\d+",address) and int(address[1:])>=5:
                            values[sheet][address]=None
                    values[sheet]["B5"]=state["outlet"]
                if values[sheet] or caches[sheet]:
                    data=patch_sheet(data,values[sheet],caches[sheet],days if sheet=="COGS" else None,
                                     date_style if sheet==DO else None)
            elif info.filename=="xl/workbook.xml":
                root=ET.fromstring(data)
                for name in root.iter(XML+"definedName"):
                    if name.text and name.text.startswith("'Purchase (DO)'!"):
                        name.text=name.text.replace("$Q$240","$R$"+str(purchase_row(240)))
                calc=root.find(XML+"calcPr")
                calc.set("fullCalcOnLoad","1")
                calc.set("calcMode","auto")
                data=ET.tostring(root,encoding="UTF-8",xml_declaration=True,standalone=True)
            elif info.filename=="xl/styles.xml":
                data=styles
            elif info.filename=="xl/calcChain.xml":
                root=ET.fromstring(data)
                sheet_id=None
                for cell in root:
                    sheet_id=cell.get("i",sheet_id)
                    if sheet_id=="12":
                        cell.set("r",purchase_ref(cell.get("r")))
                data=ET.tostring(root,encoding="UTF-8")
            result.writestr(info,data)
    return output.getvalue()
