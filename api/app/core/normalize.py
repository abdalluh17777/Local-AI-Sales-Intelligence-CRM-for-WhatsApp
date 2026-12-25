"""Deterministic normalisation helpers, ported from the old CRM's ``crm/utils.py`` and extended.

* Arabic text: NFKC, case-fold, Arabic-Indic digits -> Western, tatweel and diacritics removed,
  alef variants (أ إ آ ٱ) -> ا, alef maqsura ى -> ي. Ta marbuta ة is kept (stored keys, dedupe, imports);
  only the search normalisation (``normalize_search``, used by ``fts_text`` / ``fts_query``) folds ة -> ه.
* Saudi phones -> E.164 (``+966...``) and a channel class (mobile, unified920, landline, tollfree, other).
* E-mail and URL validation.
* FTS helpers: index text (with the Arabic definite article also indexed stripped) and MATCH queries.
"""

from __future__ import annotations

import math
import re
import unicodedata
from datetime import date, datetime, timedelta
from datetime import time as datetime_time
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

_ARABIC_DIACRITICS = re.compile(r"[ؐ-ًؚ-ٰٟۖ-ۭ]")
_ARABIC_ALEF_TRANSLATION = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي"})
_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
_COMPANY_PUNCTUATION = re.compile(r"[^\w\s]+", flags=re.UNICODE)
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
_EXPLICIT_SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_PHONE_SPLIT_RE = re.compile(r"(?:\r?\n|[,;/|،؛]+|\s+(?:او|أو|or)\s+)")
_PHONE_CANDIDATE_RE = re.compile(r"\+?\d(?:[\d\s().\-]*\d)?")

PHONE_KINDS = ("mobile", "unified920", "landline", "tollfree", "other")


# --------------------------------------------------------------------------------------------------------
# Generic text
# --------------------------------------------------------------------------------------------------------
def is_blank(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, float):
        return math.isnan(value)
    try:
        unequal = value != value
        if isinstance(unequal, bool) and unequal:
            return True
    except (TypeError, ValueError):
        pass
    return False


def normalize_digits(value: Any) -> str:
    """Translate Arabic-Indic and Persian digits to Western digits."""

    if value is None:
        return ""
    return str(value).translate(_ARABIC_DIGITS)


def normalize_text(value: Any) -> str:
    """NFKC-normalise, case-fold and collapse whitespace without losing words."""

    if is_blank(value):
        return ""
    text = unicodedata.normalize("NFKC", str(value)).translate(_ARABIC_DIGITS)
    return " ".join(text.strip().casefold().split())


def normalize_arabic(value: Any) -> str:
    """Normalise Arabic spelling variants for matching (never for display)."""

    text = normalize_text(value).replace("ـ", "")
    text = _ARABIC_DIACRITICS.sub("", text)
    return text.translate(_ARABIC_ALEF_TRANSLATION)


def normalize_company_name(value: Any) -> str:
    """Normalise superficial Arabic/English differences for exact matching.

    Legal/company words are deliberately retained; this is not fuzzy matching.
    """

    text = normalize_arabic(value)
    text = _COMPANY_PUNCTUATION.sub(" ", text).replace("_", " ")
    return " ".join(text.split())


def normalize_person_name(value: Any) -> str:
    return normalize_company_name(value)


def normalize_header(value: Any) -> str:
    """Return a separator-insensitive header key (used by the import mapper)."""

    return re.sub(r"[\W_]+", "", normalize_arabic(value), flags=re.UNICODE)


# --------------------------------------------------------------------------------------------------------
# Phones
# --------------------------------------------------------------------------------------------------------
def _coerce_number(value: Any) -> Any:
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def split_multi_phone(value: Any) -> list[str]:
    """Split a cell that may hold several phone numbers into distinct raw candidates.

    ``"+966556660755 / 920000511"`` -> ``["+966556660755", "920000511"]``. Separators: ``/ , ; |``, Arabic
    comma/semicolon, new lines and the words او/أو/or. Two numbers separated only by spaces are split when the
    whole run is too long to be one number and every part normalises on its own.
    """

    if is_blank(value):
        return []
    text = normalize_digits(_coerce_number(value))
    result: list[str] = []
    seen: set[str] = set()
    for chunk in _PHONE_SPLIT_RE.split(text):
        for match in _PHONE_CANDIDATE_RE.finditer(chunk.strip()):
            candidate = match.group(0).strip()
            parts = [candidate]
            digits = re.sub(r"\D", "", candidate)
            if len(digits) > 14 and normalize_phone(candidate) is None:
                pieces = [p for p in re.split(r"\s+", candidate) if p]
                if len(pieces) > 1 and all(normalize_phone(p) for p in pieces):
                    parts = pieces
            for part in parts:
                key = re.sub(r"\D", "", part)
                if len(key) < 7 or key in seen:
                    continue
                seen.add(key)
                result.append(part)
    return result


def _national_saudi(digits: str) -> str | None:
    """Return the national significant number (no leading 0) when ``digits`` is a Saudi number."""

    if digits.startswith("00"):
        digits = digits[2:]
    if digits.startswith("966"):
        rest = digits[3:]
        if rest.startswith("0"):
            rest = rest[1:]
    elif digits.startswith("0"):
        rest = digits[1:]
    else:
        rest = digits
    if re.fullmatch(r"5\d{8}", rest):
        return rest
    if re.fullmatch(r"920\d{6}", rest):
        return rest
    if re.fullmatch(r"800\d{7}", rest):
        return rest
    if re.fullmatch(r"1[1-7]\d{7}", rest):
        return rest
    return None


def normalize_saudi_phone(raw: Any) -> str | None:
    """Normalise one Saudi number to E.164 (``+966...``) or return None.

    Accepts ``05xxxxxxxx``, ``5xxxxxxxx``, ``+9665...``, ``009665...``, ``9665...`` (also with a stray 0 after
    the country code), spaces, dashes, brackets and Arabic-Indic digits. ``920xxxxxx`` (unified), ``800...``
    (toll free) and ``011/012/013/014/016/017...`` landlines also normalise.
    """

    if is_blank(raw):
        return None
    raw = _coerce_number(raw)
    text = normalize_digits(raw).strip()
    if re.search(r"[A-Za-z؀-ۿ]", text.replace("+", "")):
        candidates = split_multi_phone(text)
        if len(candidates) != 1:
            return None
        text = candidates[0]
    digits = re.sub(r"\D", "", text)
    if not digits:
        return None
    national = _national_saudi(digits)
    return f"+966{national}" if national else None


def normalize_phone(raw: Any) -> str | None:
    """Saudi numbers first; otherwise an explicit international number (``+`` or ``00``) with 8-15 digits."""

    saudi = normalize_saudi_phone(raw)
    if saudi:
        return saudi
    if is_blank(raw):
        return None
    text = normalize_digits(_coerce_number(raw)).strip()
    digits = re.sub(r"\D", "", text)
    if text.startswith("+") or digits.startswith("00"):
        if digits.startswith("00"):
            digits = digits[2:]
        if 8 <= len(digits) <= 15 and not digits.startswith("0"):
            return "+" + digits
    return None


def classify_phone(e164: str | None) -> str:
    """Classify an E.164 number: mobile | unified920 | landline | tollfree | other."""

    if not e164:
        return "other"
    if re.fullmatch(r"\+9665\d{8}", e164):
        return "mobile"
    if re.fullmatch(r"\+966920\d{6}", e164):
        return "unified920"
    if re.fullmatch(r"\+966800\d{7}", e164):
        return "tollfree"
    if re.fullmatch(r"\+9661\d{8}", e164):
        return "landline"
    return "other"


def phone_search_forms(e164: str | None) -> list[str]:
    """Digit-only forms indexed for search: ``966550004040``, ``0550004040``, ``550004040``."""

    if not e164:
        return []
    digits = e164.lstrip("+")
    forms = [digits]
    if digits.startswith("966"):
        national = digits[3:]
        forms += ["0" + national, national]
    return forms


def whatsapp_url(value: Any) -> str | None:
    number = normalize_phone(value)
    return f"https://wa.me/{number.lstrip('+')}" if number else None


def phone_url(value: Any) -> str | None:
    number = normalize_phone(value)
    return f"tel:{number}" if number else None


# --------------------------------------------------------------------------------------------------------
# E-mail and URLs
# --------------------------------------------------------------------------------------------------------
def normalize_email(value: Any) -> str:
    return normalize_text(value)


def is_valid_email(value: Any) -> bool:
    return bool(_EMAIL_RE.fullmatch(normalize_email(value)))


def email_url(value: Any) -> str | None:
    email = normalize_email(value)
    if not is_valid_email(email):
        return None
    return "mailto:" + quote(email, safe="@+._-")


def normalize_url(value: Any) -> str | None:
    """Return a safe http(s) URL or ``None`` for unsafe/malformed input (``javascript:``, credentials...)."""

    if is_blank(value):
        return None
    raw = str(value).strip()
    if any(ord(char) < 32 for char in raw) or "\\" in raw:
        return None
    if raw.startswith("//"):
        raw = "https:" + raw
    elif "://" not in raw:
        scheme_match = _EXPLICIT_SCHEME_RE.match(raw)
        if scheme_match and "." not in scheme_match.group(0):
            return None
        raw = "https://" + raw
    try:
        parsed = urlsplit(raw)
        _ = parsed.port  # force invalid ports to raise ValueError
    except (TypeError, ValueError):
        return None
    if parsed.scheme.casefold() not in {"http", "https"} or not parsed.hostname:
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if any(char.isspace() for char in parsed.netloc):
        return None
    return urlunsplit((parsed.scheme.casefold(), parsed.netloc, parsed.path, parsed.query, parsed.fragment))


def normalize_url_domain(value: Any) -> str:
    url = normalize_url(value)
    if not url:
        return ""
    try:
        hostname = urlsplit(url).hostname or ""
        hostname = hostname.rstrip(".").casefold()
        if hostname.startswith("www."):
            hostname = hostname[4:]
        return hostname.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return ""


# --------------------------------------------------------------------------------------------------------
# Dates (Excel import)
# --------------------------------------------------------------------------------------------------------
_ARABIC_MONTHS = {
    "يناير": 1,
    "فبراير": 2,
    "مارس": 3,
    "ابريل": 4,
    "أبريل": 4,
    "مايو": 5,
    "يونيو": 6,
    "يوليو": 7,
    "اغسطس": 8,
    "أغسطس": 8,
    "سبتمبر": 9,
    "اكتوبر": 10,
    "أكتوبر": 10,
    "نوفمبر": 11,
    "ديسمبر": 12,
}
_DATE_FORMATS = (
    "%d/%m/%Y %H:%M:%S",
    "%d/%m/%Y %H:%M",
    "%Y/%m/%d %H:%M:%S",
    "%Y/%m/%d %H:%M",
    "%d-%m-%Y %H:%M:%S",
    "%d-%m-%Y %H:%M",
    "%d/%m/%Y",
    "%d-%m-%Y",
    "%Y/%m/%d",
    "%Y-%m-%d",
    "%m/%d/%Y",
    "%d %b %Y",
    "%d %B %Y",
    "%b %d, %Y",
    "%B %d, %Y",
)


def parse_excel_datetime(value: Any) -> datetime | None:
    """Parse Excel serials, Python dates, ISO strings and common local formats (no timezone conversion)."""

    if is_blank(value) or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime.combine(value, datetime_time.min)
    if isinstance(value, (int, float)):
        number = float(value)
        if not math.isfinite(number) or number < 1 or number > 2_958_465:
            return None
        try:  # Excel's 1900 date system includes its historic leap-year quirk
            return datetime(1899, 12, 30) + timedelta(days=number)
        except OverflowError:
            return None
    text = " ".join(normalize_digits(value).strip().split())
    if not text:
        return None
    if re.fullmatch(r"\d+(?:\.\d+)?", text):
        try:
            return parse_excel_datetime(float(text))
        except (OverflowError, ValueError):
            return None
    iso = text.replace("Z", "+00:00") if text.endswith("Z") else text
    try:
        return datetime.fromisoformat(iso)
    except ValueError:
        pass
    for date_format in _DATE_FORMATS:
        try:
            return datetime.strptime(text, date_format)
        except ValueError:
            continue
    match = re.fullmatch(r"(\d{1,2})\s+([؀-ۿ]+)\s+(\d{4})", text)
    if match and match.group(2) in _ARABIC_MONTHS:
        try:
            return datetime(int(match.group(3)), _ARABIC_MONTHS[match.group(2)], int(match.group(1)))
        except ValueError:
            return None
    return None


# --------------------------------------------------------------------------------------------------------
# Full-text search helpers (FTS5, unicode61 tokenizer)
# --------------------------------------------------------------------------------------------------------
_ARTICLE_PREFIXES = (("وال", 3), ("بال", 3), ("فال", 3), ("كال", 3), ("لل", 2), ("ال", 2))
_DIGIT_GROUPS = re.compile(r"(?<=\d)[\s\-.()]+(?=\d)")
_WORD_RE = re.compile(r"\w+", flags=re.UNICODE)
_SEARCH_FOLDS = str.maketrans({"ة": "ه"})


def normalize_search(value: Any) -> str:
    """``normalize_arabic`` plus the search-only folds: ta marbuta ة -> ه («العامة» ~ «العامه»).

    For FTS index text and queries only (``fts_text`` / ``fts_query``, applied to both sides). Never use it
    for stored keys: ``name_normalized``, dedupe and imports keep ``normalize_arabic`` /
    ``normalize_company_name``, where ة stays distinct from ه.
    """

    return normalize_arabic(value).translate(_SEARCH_FOLDS)


def strip_article(token: str) -> str:
    """Strip the Arabic definite article (and و/ب/ف/ك/ل + ال) when at least 3 letters remain."""

    for prefix, size in _ARTICLE_PREFIXES:
        if token.startswith(prefix) and len(token) - size >= 3:
            return token[size:]
    return token


def fts_text(*values: Any) -> str:
    """Normalised text for an FTS column (``normalize_search``): every word, plus its article-stripped form
    when different."""

    words: list[str] = []
    for value in values:
        if is_blank(value):
            continue
        norm = normalize_search(value).replace("<", " ").replace(">", " ")
        for token in _WORD_RE.findall(norm):
            words.append(token)
            stripped = strip_article(token)
            if stripped != token:
                words.append(stripped)
    return " ".join(words)


def fts_query(q: Any) -> str | None:
    """Build an FTS5 MATCH expression: every token must match as a prefix (AND).

    Digit groups are joined (``055 000 4040`` -> ``0550004040``), phone numbers are converted to their indexed
    E.164 digits, Arabic words lose their article so ``الرياض`` and ``رياض`` match each other, and ة is folded
    to ه exactly as in ``fts_text`` (``normalize_search``).
    """

    if is_blank(q):
        return None
    text = normalize_search(q)
    text = _DIGIT_GROUPS.sub("", text)
    terms: list[str] = []
    for token in _WORD_RE.findall(text):
        if token.isdigit():
            e164 = normalize_phone(token)
            if e164 and len(token) >= 9:
                token = e164.lstrip("+")
        else:
            token = strip_article(token)
        token = token.replace('"', "")
        if token:
            terms.append(f'"{token}"*')
    return " ".join(terms) if terms else None


def like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
