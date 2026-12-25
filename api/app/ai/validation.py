"""Output checks for AI jobs: a small JSON-schema validator (the subset our schemas use) and the guardrails of
SPEC section 8 (placeholders byte-for-byte, Arabic output, lengths, forbidden phrases, citations, numbers)."""

from __future__ import annotations

import copy
import difflib
import re
from collections import Counter
from typing import Any

from app.core.normalize import normalize_arabic, normalize_digits
from app.schemas.settings import DEFAULT_CLAIM_WORDS  # noqa: F401  (the default ``ai.claim_words``)

# --------------------------------------------------------------------------------------------------------
# JSON schema (subset): type, properties, required, items, enum, min/maxItems, minimum/maximum, min/maxLength
# --------------------------------------------------------------------------------------------------------
_TYPES: dict[str, tuple[type, ...]] = {
    "string": (str,),
    "integer": (int,),
    "number": (int, float),
    "boolean": (bool,),
    "object": (dict,),
    "array": (list,),
    "null": (type(None),),
}

SOFT_KEYWORDS = ("maxLength",)


def _type_ok(value: Any, expected: str | list[str]) -> bool:
    names = expected if isinstance(expected, list) else [expected]
    for name in names:
        if name in ("integer", "number") and isinstance(value, bool):
            continue
        if name == "integer" and isinstance(value, float) and value.is_integer():
            return True
        if isinstance(value, _TYPES.get(name, ())):
            return True
    return False


def validate_schema(value: Any, schema: dict[str, Any], path: str = "$") -> tuple[list[str], list[str]]:
    """Return ``(errors, warnings)``. ``maxLength`` violations are warnings (flagged, never retried)."""

    errors: list[str] = []
    warnings: list[str] = []
    expected = schema.get("type")
    if expected is not None and not _type_ok(value, expected):
        return [f"{path}: expected {expected}, got {type(value).__name__}"], []
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: {value!r} not in {schema['enum']}")
    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errors.append(f"{path}: shorter than {schema['minLength']}")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            warnings.append(f"{path}: longer than {schema['maxLength']} ({len(value)})")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: below {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path}: above {schema['maximum']}")
    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append(f"{path}: fewer than {schema['minItems']} items")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            warnings.append(f"{path}: more than {schema['maxItems']} items (extra items dropped)")
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for i, item in enumerate(value[: schema.get("maxItems", len(value))]):
                e, w = validate_schema(item, item_schema, f"{path}[{i}]")
                errors += e
                warnings += w
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}.{key}: required")
        for key, sub in (schema.get("properties") or {}).items():
            if key in value:
                e, w = validate_schema(value[key], sub, f"{path}.{key}")
                errors += e
                warnings += w
    return errors, warnings


def repair(value: Any, schema: dict[str, Any]) -> tuple[Any, list[str]]:
    """Drop array items that do not match their schema when the array still has ``minItems`` afterwards.

    Ollama does not enforce ``required`` inside array items (seen on the GPU: a task without its title), and
    asking again tends to repeat the same answer; a broken optional item is cheaper to drop than to retry.
    Returns the repaired value and a note per dropped item.
    """

    notes: list[str] = []

    def walk(node: Any, sch: dict[str, Any], path: str) -> Any:
        if isinstance(node, dict) and isinstance(sch.get("properties"), dict):
            props = sch["properties"]
            return {k: (walk(v, props[k], f"{path}.{k}") if k in props else v) for k, v in node.items()}
        if isinstance(node, list) and isinstance(sch.get("items"), dict):
            items = [walk(v, sch["items"], f"{path}[{i}]") for i, v in enumerate(node)]
            good = [v for v in items if not validate_schema(v, sch["items"])[0]]
            if len(good) != len(items) and len(good) >= sch.get("minItems", 0):
                notes.append(f"{path}: dropped {len(items) - len(good)} invalid item(s)")
                return good
            return items
        return node

    return walk(value, schema, "$"), notes


def coerce_to_schema(value: Any, schema: dict[str, Any]) -> Any:
    """Normalise a valid output: integers as int, lists cut to ``maxItems``, unknown keys dropped."""

    if isinstance(value, dict) and isinstance(schema.get("properties"), dict):
        props = schema["properties"]
        return {k: coerce_to_schema(v, props[k]) for k, v in value.items() if k in props}
    if isinstance(value, list):
        items = value[: schema.get("maxItems", len(value))]
        item_schema = schema.get("items")
        return [coerce_to_schema(v, item_schema) if isinstance(item_schema, dict) else v for v in items]
    expected = schema.get("type")
    names = expected if isinstance(expected, list) else [expected]
    if "integer" in names and isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def format_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """The schema sent to Ollama as ``format``: no length limits (a grammar would cut text mid-word) and no
    descriptive keys; lengths are checked afterwards and flagged instead."""

    def strip(node: Any) -> Any:
        if isinstance(node, dict):
            return {
                k: strip(v)
                for k, v in node.items()
                if k not in ("maxLength", "minLength", "description", "$schema", "title", "$id")
            }
        if isinstance(node, list):
            return [strip(v) for v in node]
        return node

    return strip(copy.deepcopy(schema))


# --------------------------------------------------------------------------------------------------------
# Placeholders ({{ var }}, {% if %}, spin {a|b})
# --------------------------------------------------------------------------------------------------------
_PLACEHOLDER_RE = re.compile(r"\{\{.*?\}\}|\{%.*?%\}|\{[^{}%\n]*\|[^{}%\n]*\}", re.S)


def find_placeholders(text: str) -> list[str]:
    return _PLACEHOLDER_RE.findall(text or "")


def placeholders_lost(original: str, corrected: str, extra: list[str] | None = None) -> list[str]:
    """Placeholders whose byte-exact occurrence count dropped in ``corrected``."""

    wanted = Counter(find_placeholders(original))
    for p in extra or []:
        if p and p in (original or ""):
            wanted[p] = max(wanted[p], original.count(p))
    return [p for p, n in wanted.items() if (corrected or "").count(p) < n]


def strip_placeholders(text: str) -> str:
    return _PLACEHOLDER_RE.sub(" ", text or "")


# --------------------------------------------------------------------------------------------------------
# Language
# --------------------------------------------------------------------------------------------------------
_ARABIC_LETTER = re.compile(r"[ء-يٱ-ۓ]")
_LATIN_LETTER = re.compile(r"[A-Za-z]")


def arabic_ratio(text: str) -> float:
    clean = strip_placeholders(text)
    clean = re.sub(r"https?://\S+|\S+@\S+", " ", clean)
    ar = len(_ARABIC_LETTER.findall(clean))
    la = len(_LATIN_LETTER.findall(clean))
    return 1.0 if ar + la == 0 else ar / (ar + la)


def detect_language(text: str) -> str:
    return "en" if text and arabic_ratio(text) < 0.3 else "ar"


def is_arabic(text: str, minimum: float = 0.6) -> bool:
    return arabic_ratio(text) >= minimum


# --------------------------------------------------------------------------------------------------------
# Forbidden phrases (parsed from the style memory)
# --------------------------------------------------------------------------------------------------------
FALLBACK_FORBIDDEN = (
    "تجربة مجانية",
    "ديمو مجاني",
    "شهر مجاني",
    "إعداد مجاني",
    "لفترة محدودة",
    "آخر فرصة",
    "سارع",
    "حصريًا",
    "الأفضل في المملكة",
    "الأول من نوعه",
    "نضمن",
    "عزيزي العميل",
    "عرض خاص",
    "سعر تعريفي",
    "اشتراك شهري",
)
_QUOTED = re.compile(r"«([^»]{2,40})»")
_NEGATED_QUOTE = re.compile(r"(?:^|[\s:،,(])(?:و?لا(?:\s+تقل)?)\s+«([^»]{2,40})»")
# Phrases quoted in the style files that are allowed even though they sit next to a negation.
ALLOWED_QUOTES = {"حسب الطلب", "مجانية دون حد", "تجربة مدفوعة", "عرض توضيحي", "مشمول في الخطة"}


def parse_forbidden(style_bodies: list[str]) -> list[str]:
    """Collect forbidden phrases from style documents: every «…» in a «صيغ ممنوعة» section or on a line that
    says ممنوع, and every «…» directly negated (لا «…», ولا «…», لا تقل «…»)."""

    found: list[str] = []
    for body in style_bodies:
        section = ""
        for line in (body or "").splitlines():
            if line.startswith("## "):
                section = line[3:]
                continue
            if "ممنوع" in section or "ممنوع" in line:
                quotes = _QUOTED.findall(line)
            else:
                quotes = _NEGATED_QUOTE.findall(line)
            for q in quotes:
                q = q.strip()
                if q and q not in ALLOWED_QUOTES and q not in found and "{{" not in q:
                    found.append(q)
    for q in FALLBACK_FORBIDDEN:
        if q not in found:
            found.append(q)
    return found


def _norm(text: str) -> str:
    text = normalize_arabic(text)
    return text.replace("ة", "ه")


_CLITICS = ("", "و", "ف", "ب", "ل", "ك", "وب", "ول", "فب")


# Competitor names (fictional examples: replace them with your market's). knowledge/style/forbidden.md
# «المنافسون»: no competitor names, no comparison. A customer-facing text that names one is hard-rejected
# like a forbidden phrase.
COMPETITOR_NAMES = (
    "تنافسكو",
    "رايفل",
    "rivalsoft",
    "competico",
    "acme handover",
)


def competitor_hits(text: str, allow: str = "") -> list[str]:
    """Competitor names present in ``text`` (whole words, Arabic-normalised, Latin case-insensitive). Names
    that also appear in ``allow`` (the customer's own company / contact names) are not competitors here."""

    norm = _norm(strip_placeholders(text)).lower()
    tokens = set(_WORD.findall(norm))
    allow_norm = _norm(allow or "").lower()
    allowed = set(_WORD.findall(allow_norm))
    hits: list[str] = []
    seen: set[str] = set()
    for name in COMPETITOR_NAMES:
        n = _norm(name).lower().strip()
        if n in seen or ((n in allow_norm) if " " in n else (n in allowed)):
            continue  # a spelling variant already reported, or the customer's own name
        if (n in norm) if " " in n else (n in tokens):
            hits.append(name)
            seen.add(n)
    return hits


def forbidden_hits(text: str, phrases: list[str]) -> list[str]:
    """Forbidden phrases present in ``text`` (Arabic-normalised; single words match whole words only)."""

    norm = _norm(strip_placeholders(text))
    tokens = set(_WORD.findall(norm))
    hits = []
    for phrase in phrases:
        p = _norm(phrase).strip()
        if len(p) < 3:
            continue
        if " " in p:
            if p in norm:
                hits.append(phrase)
        elif any(c + p in tokens for c in _CLITICS):
            hits.append(phrase)
    return hits


_LINK_RE = re.compile(r"https?://|www\.|\b[\w-]+\.(?:com|sa|net|org|io|example)\b", re.I)


def has_link(text: str) -> bool:
    return bool(_LINK_RE.search(strip_placeholders(text or "")))


# --------------------------------------------------------------------------------------------------------
# Citations and numbers
# --------------------------------------------------------------------------------------------------------
_WORD = re.compile(r"\w+", re.U)
_STOP = {
    "غير",
    "كان",
    "يكون",
    "عند",
    "لكم",
    "لك",
    "من",
    "في",
    "على",
    "الى",
    "الي",
    "عن",
    "مع",
    "او",
    "ان",
    "هذا",
    "هذه",
    "التي",
    "الذي",
    "كل",
    "ما",
    "لا",
    "و",
    "ثم",
    "قد",
    "هو",
    "هي",
    "كما",
    "به",
    "بها",
    "لكل",
    "حتى",
    "بعد",
    "قبل",
    "ذلك",
    "the",
    "and",
    "of",
}


def _content_words(text: str) -> list[str]:
    words = []
    for w in _WORD.findall(_norm(normalize_digits(text))):
        if w in _STOP or (len(w) < 3 and not w.isdigit()):
            continue
        words.append(w)
    return words


class Evidence:
    """Normalised view of the bundle (and inputs) for citation and number checks."""

    def __init__(self, *texts: str) -> None:
        joined = "\n".join(t for t in texts if t)
        self.norm = _norm(normalize_digits(joined))
        self.words = set(_content_words(joined))
        stems = set()
        for w in self.words:
            stems.add(_stem(w))
        self.stems = stems
        self.numbers = set(numbers_in(joined))

    def supports(self, fact: str, threshold: float = 0.75) -> bool:
        """True when ``fact`` appears in the evidence: verbatim, or (at least 3/4 of) its content words do and
        every number it states is present."""

        if not fact or not fact.strip():
            return False
        norm_fact = _norm(normalize_digits(fact)).strip(" .،:«»\"'")
        if len(norm_fact) >= 8 and norm_fact in self.norm:
            return True
        nums = numbers_in(fact)
        if any(n not in self.numbers for n in nums):
            return False
        words = _content_words(fact)
        if not words:
            return False
        hit = sum(1 for w in words if w in self.words or _stem(w) in self.stems)
        return hit / len(words) >= threshold

    def unsupported_numbers(self, text: str, ignore_upto: int = 10) -> list[str]:
        out = []
        for n in numbers_in(strip_placeholders(text)):
            try:
                if float(n) <= ignore_upto:
                    continue
            except ValueError:
                pass
            if n not in self.numbers and n not in out:
                out.append(n)
        return out


_PREFIXES = ("وال", "بال", "فال", "كال", "لل", "ال", "و", "ب", "ل", "ف")
_SUFFIXES = ("ات", "ون", "ين", "ها", "هم", "كم", "نا", "ه", "ي")


def _stem(word: str) -> str:
    for p in _PREFIXES:
        if word.startswith(p) and len(word) - len(p) >= 3:
            word = word[len(p) :]
            break
    for s in _SUFFIXES:
        if word.endswith(s) and len(word) - len(s) >= 3:
            word = word[: -len(s)]
            break
    return word


# Gulf dialect words that must not survive proofreading (the content is MSA; courtesy formulas such as
# «حياك الله» or «أبشر» are not in this list). Normalised forms (alef/ya variants, ة -> ه).
DIALECT_WORDS = {
    "حبيت": "أودّ / أردتُ",
    "حبينا": "نودّ",
    "ابغى": "أريد",
    "ابغي": "أريد",
    "نبغى": "نريد",
    "تبغى": "تريد",
    "بغيت": "أردتُ",
    "وش": "ما / ماذا",
    "ايش": "ما / ماذا",
    "اللي": "الذي / التي",
    "مو": "ليس",
    "الحين": "الآن",
    "شلون": "كيف",
    "ليش": "لماذا",
    "واجد": "كثيرًا",
}


_DIALECT_NORM = {_norm(word): word for word in DIALECT_WORDS}


def dialect_hits(text: str) -> list[str]:
    """Dialect words still present in ``text`` (outside placeholders), as listed in ``DIALECT_WORDS``."""

    found: list[str] = []
    for w in _WORD.findall(_norm(strip_placeholders(text or ""))):
        word = _DIALECT_NORM.get(w)
        if word is not None and word not in found:
            found.append(word)
    return found


def internal_tokens(internal_values: list[str], public_texts: list[str], min_len: int = 4) -> set[str]:
    """Distinctive stems (at least ``min_len`` letters) of the «داخلي» research values that appear nowhere in
    what may be told to the customer (``public_texts``: memory, non-internal company fields, contact, thread).
    A customer-facing text that contains one of them leaks internal information (``internal_leak``)."""

    public = Evidence(*public_texts)
    out: set[str] = set()
    for value in internal_values:
        for w in _content_words(value):
            if len(w) < min_len or w.isdigit():
                continue
            stem = _stem(w)
            if w in public.words or stem in public.stems or len(stem) < 3:
                continue
            out.add(stem)
    return out


def internal_leaks(text: str, tokens: set[str] | frozenset[str]) -> list[str]:
    """The internal stems ``text`` contains (empty when nothing internal leaked)."""

    if not tokens or not text:
        return []
    hits: list[str] = []
    for w in _content_words(text):
        stem = _stem(w)
        if stem in tokens and stem not in hits:
            hits.append(stem)
    return hits


_NUMBER = re.compile(r"\d+(?:[.,]\d+)*")


def numbers_in(text: str) -> list[str]:
    """Numbers as canonical strings: ``1,250`` -> ``1250``, ``4.6`` -> ``4.6``; phone-like runs are
    kept whole."""

    out = []
    for raw in _NUMBER.findall(normalize_digits(text or "")):
        token = raw
        if re.fullmatch(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?", token):
            token = token.replace(",", "")
        elif "," in token:
            # "1,250" style handled above; otherwise a list separator: keep the parts
            out.extend(p for p in token.split(",") if p)
            continue
        out.append(token.rstrip("."))
    return out


# --------------------------------------------------------------------------------------------------------
# Unsupported claims: approvals, licences, certificates, guarantees, free offers, discounts
# --------------------------------------------------------------------------------------------------------
# after these claim words the authority/standard follows («معتمدة من الهيئة»): that noun is the key noun
_ADJECTIVAL = ("معتمد", "مرخص", "متوافق", "مسجل")
_LINKER_WORDS = ("من", "لدى", "مع", "عند", "في", "ب")
_CLAIM_CLITICS = ("وال", "بال", "فال", "كال", "لل", "ال", "و", "ب", "ل", "ف", "ك")
_SENTENCE_SPLIT = re.compile(r"[.!?؟؛\n|]+")
# A memory sentence that negates («لا تذكر أي خصم»، «شهادات أمنية: غير منشور»، «لا تقل: شهادات ISO») never
# supports a claim; «دون/بدون/بلا X» removes only X («مجانية دون حد» still supports «مجانية»).
_NEGATIONS = {_norm(w) for w in ("لا", "ولا", "فلا", "ليس", "ليست", "لسنا", "لم", "لن", "ممنوع", "يمنع")}
_NEGATED_PHRASES = tuple(
    _norm(w) for w in ("غير منشور", "غير متاح", "غير متوفر", "غير مدعوم", "لا تقل", "لا تذكر")
)
_WITHOUT = {_norm(w) for w in ("دون", "بدون", "بلا", "ودون")}


def _claim_core(word: str) -> str:
    w = _norm(word).lower().strip()
    for c in _CLAIM_CLITICS:
        if w.startswith(c) and len(w) - len(c) >= 3:
            return w[len(c) :]
    return w


_LINKERS = {_norm(w) for w in _LINKER_WORDS}


def _cores(sentence: str) -> list[str]:
    return [_claim_core(t) for t in _WORD.findall(_norm(strip_placeholders(sentence)).lower())]


class ClaimChecker:
    """Sentences that state a claim (``ai.claim_words``) that nothing the model read supports.

    Support = the product/FAQ/objection/playbook sections, company, contact and earlier campaign messages of
    the bundle (never the style rules or the thread), sentence by sentence, without negated sentences. A
    claim word alone («ضمان»، «خصم»، «مجانية») must appear in a supporting sentence; a claim with its key noun
    («معتمدة من الهيئة»، «متوافق مع ISO») needs both in the same supporting sentence."""

    def __init__(self, words: list[str] | tuple[str, ...], support_texts: list[str]) -> None:
        self.words: list[str] = []
        for w in words:
            w = str(w or "").strip()
            core = " ".join(_claim_core(part) for part in w.split())
            if len(core) >= 2 and core not in self.words:
                self.words.append(core)
        self.sentences: list[tuple[set[str], str]] = []
        for text in support_texts:
            for raw in _SENTENCE_SPLIT.split(text or ""):
                norm = " ".join(_WORD.findall(_norm(raw).lower()))
                if not norm or any(ph in norm for ph in _NEGATED_PHRASES):
                    continue
                tokens = norm.split()
                if any(t in _NEGATIONS for t in tokens):
                    continue
                cores = [_claim_core(t) for t in tokens]
                kept = [c for i, c in enumerate(cores) if not (i and tokens[i - 1] in _WITHOUT)]
                self.sentences.append((set(kept), " ".join(kept)))

    @staticmethod
    def _matches(token_core: str, claim_core: str) -> bool:
        if token_core == claim_core:
            return True
        if len(claim_core) >= 3 and token_core.startswith(claim_core):
            return True
        return len(claim_core) >= 3 and _stem(token_core) == _stem(claim_core)

    def _in(self, core: str, cores: set[str], text: str) -> bool:
        if " " in core:
            return f" {core} " in f" {text} "
        return any(self._matches(c, core) for c in cores)

    def occurrences(self, sentence: str) -> list[tuple[str, str | None]]:
        """``(claim, key noun or None)`` for every claim in ``sentence``."""

        tokens = _cores(sentence)
        found: list[tuple[str, str | None]] = []
        for claim in self.words:
            parts = claim.split()
            n = len(parts)
            for i in range(len(tokens) - n + 1):
                window = tokens[i : i + n]
                if n == 1:
                    if not self._matches(window[0], parts[0]):
                        continue
                elif window != parts:
                    continue
                key = None
                j = i + n
                adjectival = n > 1 or claim.startswith(_ADJECTIVAL)
                if adjectival and j < len(tokens) and (n > 1 or tokens[j] in _LINKERS):
                    while j < len(tokens) and (tokens[j] in _LINKERS or tokens[j] in _STOP):
                        j += 1
                    if j < len(tokens):
                        key = tokens[j]  # the authority / standard: «معتمدة من الهيئة» -> «هيئه»
                found.append((claim, key))
        return found

    def supported(self, claim: str, key: str | None = None) -> bool:
        for cores, text in self.sentences:
            if self._in(claim, cores, text) and (key is None or self._in(key, cores, text)):
                return True
        return False

    def unsupported(self, text: str) -> list[str]:
        out: list[str] = []
        for raw in _SENTENCE_SPLIT.split(text or ""):
            sentence = raw.strip()
            if not sentence:
                continue
            if any(not self.supported(claim, key) for claim, key in self.occurrences(sentence)):
                short = sentence if len(sentence) <= 160 else sentence[:160] + "…"
                if short not in out:
                    out.append(short)
        return out


# --------------------------------------------------------------------------------------------------------
# Grounding of names, phones and e-mails in the thread (reply_triage)
# --------------------------------------------------------------------------------------------------------
_NAME_HONORIFICS = (
    "المهندسه",
    "المهندس",
    "مهندسه",
    "مهندس",
    "الاستاذه",
    "الاستاذ",
    "استاذه",
    "استاذ",
    "الدكتوره",
    "الدكتور",
    "دكتور",
    "م",
    "د",
    "ا",
    "اخ",
    "الاخ",
    "السيد",
    "السيده",
)


class Grounding:
    """Normalised view of the thread (plus the CRM names the model was given) for entity checks."""

    def __init__(self, *texts: str) -> None:
        joined = "\n".join(t for t in texts if t)
        self.norm = _norm(normalize_digits(joined)).lower()
        self.tokens = {_claim_core(t) for t in _WORD.findall(self.norm)} | set(_WORD.findall(self.norm))
        self.digits = re.sub(r"\D", "", normalize_digits(joined))

    def name(self, name: str) -> bool:
        words = [
            w
            for w in _WORD.findall(_norm(name).lower())
            if w not in _NAME_HONORIFICS and not (len(w) < 2 and not w.isdigit())
        ]
        if not words:
            return False
        return all(w in self.tokens or _claim_core(w) in self.tokens for w in words)

    def phone(self, phone: str) -> bool:
        digits = re.sub(r"\D", "", normalize_digits(phone or ""))
        if len(digits) < 7:
            return False
        tail = digits[-9:]
        return tail in self.digits

    def email(self, email: str) -> bool:
        e = (email or "").strip().lower()
        return bool(e) and e in self.norm


_HONORIFIC_NAME = re.compile(
    r"(?:^|\s)(?:م\.|د\.|أ\.|المهندس[ةه]?|مهندس[ةه]?|الأستاذ[ةه]?|الاستاذ[ةه]?|الدكتور[ةه]?)\s*([\u0621-\u064A]{2,})"
)


def honorific_names(text: str) -> list[str]:
    """Names introduced with a title («م. خالد»، «المهندس سامي») in ``text``."""

    return list(dict.fromkeys(m.group(1) for m in _HONORIFIC_NAME.finditer(text or "")))


# --------------------------------------------------------------------------------------------------------
# Text helpers
# --------------------------------------------------------------------------------------------------------
def western_digits(text: str) -> str:
    return normalize_digits(text) if text else text


def edit_ops(before: str, after: str) -> list[dict[str, str]]:
    """The real word-level edits between two texts (``word_diff`` without equal and whitespace-only ops)."""

    out = []
    for op in word_diff(before, after):
        if op["op"] == "equal":
            continue
        if not op["from"].strip() and not op["to"].strip():
            continue
        out.append({"from": op["from"].strip(), "to": op["to"].strip()})
    return out


def word_diff(before: str, after: str) -> list[dict[str, str]]:
    """Word-level diff for the proofread view: ``[{op, from, to}]`` with op equal|replace|insert|delete."""

    a, b = re.split(r"(\s+)", before or ""), re.split(r"(\s+)", after or "")
    ops = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes():
        ops.append({"op": tag, "from": "".join(a[i1:i2]), "to": "".join(b[j1:j2])})
    return ops
