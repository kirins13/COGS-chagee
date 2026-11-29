"""Read a delivery-order photo with the Gemini API and match its lines to the workbook catalog.

No new dependencies: the call uses the standard library only. The API key stays
on the server (GEMINI_API_KEY) and is never sent to the browser.
"""
import base64
import difflib
import json
import re
import urllib.error
import urllib.request

MODEL = "gemini-3-flash-preview"
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent" % MODEL
MAX_IMAGE_BYTES = 1_500_000
MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}
DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")

PROMPT = (
    "Read this delivery order photo. Return only the delivery details as JSON: "
    "the supplier name, the delivery order or DO number, the delivery date as YYYY-MM-DD, "
    "and every delivered item line with its name exactly as printed, quantity as a number, "
    "unit as printed, unit price as a number, and line amount as a number. "
    "Use null for any value that is not visible. "
    "Do not include headers, totals, tax, discounts, or signature lines as items."
)

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "supplier": {"type": "STRING"},
        "doNumber": {"type": "STRING"},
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
    match = re.fullmatch(r"data:(image/jpeg|image/png|image/webp);base64,([A-Za-z0-9+/=]+)", data_url or "")
    if not match:
        raise ValueError("Send the photo as a JPEG, PNG or WebP image.")
    mime, payload = match.groups()
    try:
        raw = base64.b64decode(payload, validate=True)
    except ValueError:
        raise ValueError("The photo could not be read. Try taking it again.")
    if not raw or len(raw) > MAX_IMAGE_BYTES:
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
    request = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:500]
        if exc.code == 400:
            raise ValueError("The Gemini API key was rejected. Check GEMINI_API_KEY on the server.")
        if exc.code == 429:
            raise ValueError("The free Gemini limit was reached. Try again later.")
        if exc.code in (401, 403):
            raise ValueError("The Gemini API key is not allowed to use this model. Check GEMINI_API_KEY on the server.")
        raise ValueError("Gemini could not read the photo (%s). %s" % (exc.code, detail))
    except (urllib.error.URLError, TimeoutError):
        raise ValueError("Could not reach Gemini. Check the server connection and try again.")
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
    return {
        "supplier": _text(parsed.get("supplier"), 128),
        "doNumber": _text(parsed.get("doNumber"), 128),
        "date": date if date and DATE_PATTERN.match(date) else None,
        "lines": lines,
    }
