"""Read a delivery-order photo with the Gemini API and match its lines to the workbook catalog.

The API key stays
on the server (GEMINI_API_KEY) and is never sent to the browser.
"""
import base64
import difflib
import json
import re
import requests

MODEL = "gemini-3-flash-preview"
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent" % MODEL
MAX_IMAGE_BYTES = 1_500_000
MAX_PDF_BYTES = 5 * 1024 * 1024
MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}
DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")

PROMPT = (
    "Read all pages of this delivery order. Return only the delivery details as JSON: "
    "the supplier name, the SO / Purchase Order number, the delivery date as YYYY-MM-DD, "
    "and every delivered item line with its name exactly as printed, quantity as a number, "
    "unit as printed, unit price as a number, and line amount as a number. "
    "For soNumber, copy the value from the field labelled 'SO No', 'P/O No', 'Po No' "
    "or 'Purchase Order No', whichever the form uses. Do not use 'DO No' or 'D/O No', "
    "or the supplier's header 'No.' (for example SO-168067). If the SO / Purchase Order "
    "field is missing, blank or unreadable, leave soNumber null. "
    "Use null for any value that is not visible. "
    "Do not include headers, totals, tax, discounts, or signature lines as items."
)

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "supplier": {"type": "STRING"},
        "soNumber": {"type": "STRING", "nullable": True},
        "date": {"type": "STRING"},
        "lines": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "name": {"type": "STRING"},
                    "quantity": {"type": "NUMBER"},
                    "unit": {"type": "STRING"},
                    "unitPrice": {"type": "NUMBER"},
                    "amount": {"type": "NUMBER"},
                },
                "required": ["name", "quantity"],
            },
        },
    },
    "required": ["lines"],
}


def _number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if value >= 0 and value <= 1e12 else None
    if isinstance(value, str):
        cleaned = value.replace(",", "").strip()
        try:
            parsed = float(cleaned)
        except ValueError:
            return None
        return parsed if 0 <= parsed <= 1e12 else None
    return None


def _text(value, maximum=128):
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split())
    return cleaned[:maximum] if cleaned else None


def decode_image(data_url):
    if not isinstance(data_url,str):
        raise ValueError("Choose a delivery order photo or PDF.")
    match = re.fullmatch(r"data:(image/jpeg|image/png|image/webp|application/pdf);base64,([A-Za-z0-9+/=]+)", data_url)
    if not match:
        raise ValueError("Choose a PDF, JPEG, PNG or WebP file.")
    mime, payload = match.groups()
    try:
        raw = base64.b64decode(payload, validate=True)
    except ValueError:
        raise ValueError("The photo could not be read. Try taking it again.")
    if mime == "application/pdf":
        if len(raw) > MAX_PDF_BYTES or not raw.startswith(b"%PDF-"):
            raise ValueError("Choose a valid PDF up to 5 MB.")
    elif not raw or len(raw) > MAX_IMAGE_BYTES:
        raise ValueError("The photo is too large. Take it again closer to the page so the text is clear.")
    return mime, raw


def call_gemini(api_key, mime, raw):
    body = {
        "contents": [{
            "parts": [
                {"text": PROMPT},
                {"inline_data": {"mime_type": mime, "data": base64.b64encode(raw).decode()}},
            ]
        }],
        "generationConfig": {"responseMimeType": "application/json", "responseSchema": SCHEMA},
    }
    try:
        response = requests.post(ENDPOINT, json=body, headers={"x-goog-api-key": api_key},
                                 timeout=(10,60), allow_redirects=False)
        if response.status_code == 429:
            raise ValueError("The Gemini rate limit was reached. Try again later.")
        if response.status_code in (401,403):
            raise ValueError("The scan service could not authenticate. Check the server API key.")
        if response.status_code != 200:
            raise ValueError(f"Gemini could not process this delivery order (HTTP {response.status_code}).")
        payload = response.json()
    except requests.RequestException:
        raise ValueError("Could not reach Gemini. Try again later.")
    try:
        text = payload["candidates"][0]["content"]["parts"][0]["text"]
        return json.loads(text)
    except (KeyError, IndexError, TypeError, ValueError):
        raise ValueError("Gemini returned an unreadable answer. Try a clearer photo.")


def normalize_name(text):
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def match_item(name, items, aliases=None):
    """Best workbook item for a printed DO line name, or (None, 0, False).

    A saved alias from an earlier correction always wins over a fresh guess.
    """
    target = normalize_name(name)
    if not target:
        return None, 0, False
    if aliases and target in aliases:
        return aliases[target], 1.0, True
    best, best_score = None, 0
    for item in items:
        for candidate in (normalize_name(item.get("name")), normalize_name(item.get("name") + " " + item.get("spec", ""))):
            if not candidate:
                continue
            score = difflib.SequenceMatcher(None, target, candidate).ratio()
            if score > best_score:
                best, best_score = item["id"], score
    return (best, round(best_score, 2), False) if best_score >= 0.5 else (None, round(best_score, 2), False)


def read_delivery_order(data_url, api_key, items, aliases=None):
    mime, raw = decode_image(data_url)
    parsed = call_gemini(api_key, mime, raw)
    if not isinstance(parsed, dict):
        raise ValueError("Gemini returned an unreadable answer. Try a clearer photo.")
    lines = []
    for entry in parsed.get("lines") or []:
        if not isinstance(entry, dict):
            continue
        name = _text(entry.get("name"), 128)
        quantity = _number(entry.get("quantity"))
        if not name or quantity is None:
            continue
        sku, score, learned = match_item(name, items, aliases)
        lines.append({
            "name": name,
            "quantity": quantity,
            "unit": _text(entry.get("unit"), 32),
            "unitPrice": _number(entry.get("unitPrice")),
            "amount": _number(entry.get("amount")),
            "sku": sku,
            "matchScore": score,
            "learned": learned,
        })
    date = _text(parsed.get("date"), 10)
    raw_so = parsed.get("soNumber")
    so_number = raw_so.strip() if isinstance(raw_so, str) else ""
    if re.fullmatch(r"\d{4}-\d{4}", so_number):
        so_number = "100-SO-" + so_number
    return {
        "supplier": _text(parsed.get("supplier"), 128),
        "soNumber": so_number or None,
        "date": date if date and DATE_PATTERN.match(date) else None,
        "lines": lines,
    }
