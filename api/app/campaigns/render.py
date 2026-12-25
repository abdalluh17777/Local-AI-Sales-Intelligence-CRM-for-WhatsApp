"""Template rendering: Jinja2 sandbox + spin syntax, deterministic per recipient (SPEC section 6, Rendering).

Syntax and precedence (applied left to right, in one pass, before Jinja runs):

1. ``\\{`` ``\\}`` ``\\|`` ``\\\\`` -- escaped characters, always literal.
2. ``{{ ... }}``, ``{% ... %}``, ``{# ... #}`` -- Jinja tokens, copied verbatim (never spin).
3. ``{a|b|c}`` -- spin: one option is chosen with ``random.Random(seed)``; options may contain Jinja tokens
   (``{أهلاً {{ contact.first_name }}|مرحباً}``). Nested spin groups are not supported. A brace group without
   ``|`` (``{abc}``) and an unclosed ``{`` are kept literally.

The seed is ``f"{campaign.seed}:{recipient_id}"``, so re-rendering a recipient gives the same text.

Jinja runs in an immutable ``SandboxedEnvironment`` with autoescape off and a ``StrictUndefined`` subclass: a
missing variable is *reported* (``missing_variables``) and the text is not rendered; in ``{% if %}`` a missing
value is simply false. Whitelisted context: ``company`` (name, display_name, city, type, audit_class,
fit_score, website; ``display_name`` is the name without legal-form tails, see :func:`display_name`),
``contact`` (full_name, first_name, role, honorific), ``research`` (the company's ``research_json``, use
``research["المشروع/الحالة"]``), ``sender`` (company, sender_name, signature from the ``brand`` setting) and
``ai_hook`` (string, may be empty). Filters: ``first_name``, ``honorific``, ``display_name``. Empty values
count as missing.
"""

from __future__ import annotations

import contextvars
import random
import re
from dataclasses import dataclass, field
from typing import Any

from jinja2 import TemplateSyntaxError, UndefinedError, nodes
from jinja2 import meta as jinja_meta
from jinja2.runtime import StrictUndefined
from jinja2.sandbox import ImmutableSandboxedEnvironment, SecurityError

from app.core.normalize import normalize_arabic

COMPANY_FIELDS = ("name", "display_name", "city", "type", "audit_class", "fit_score", "website")
CONTACT_FIELDS = ("full_name", "first_name", "role", "honorific")
SENDER_FIELDS = ("company", "sender_name", "signature")
ALLOWED_ROOTS = {
    "company": COMPANY_FIELDS,
    "contact": CONTACT_FIELDS,
    "research": None,
    "sender": SENDER_FIELDS,
}
ALLOWED_NAMES = {*ALLOWED_ROOTS, "ai_hook"}

MAX_LENGTH_WARN = 1000
# First message to a lead: at most 450 characters after the variables are filled
# (knowledge/style/tone-and-register.md, «الطول والبنية»). Campaign texts are first messages.
FIRST_MESSAGE_MAX_CHARS = 450


# --------------------------------------------------------------------------------------------------------
# Context
# --------------------------------------------------------------------------------------------------------
class Namespace:
    """Read-only variable namespace; missing keys become Undefined objects that know their dotted name."""

    __slots__ = ("_data", "_ns")

    def __init__(self, ns: str, data: dict[str, Any] | None) -> None:
        clean = {str(k): v for k, v in (data or {}).items() if not _empty(v)}
        object.__setattr__(self, "_ns", ns)
        object.__setattr__(self, "_data", clean)

    def __getattr__(self, key: str) -> Any:
        if key.startswith("_"):
            raise AttributeError(key)
        try:
            return self._data[key]
        except KeyError as exc:
            raise AttributeError(key) from exc

    def __getitem__(self, key: str) -> Any:
        return self._data[key]

    def __contains__(self, key: object) -> bool:
        return key in self._data

    def __iter__(self) -> Any:
        return iter(self._data)

    def __len__(self) -> int:
        return len(self._data)

    def __bool__(self) -> bool:
        return bool(self._data)

    def __setattr__(self, key: str, value: Any) -> None:  # immutable
        raise AttributeError("read-only")

    def get(self, key: str, default: Any = None) -> Any:
        return self._data.get(key, default)

    def as_dict(self) -> dict[str, Any]:
        return dict(self._data)

    def __repr__(self) -> str:
        return f"<{self._ns}>"


def _empty(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip()) or value == [] or value == {}


_HONORIFIC_TOKENS = {
    "م",
    "م.",
    "د",
    "د.",
    "ا.",
    "أ.",
    "المهندس",
    "مهندس",
    "المهندسة",
    "مهندسة",
    "الاستاذ",
    "استاذ",
    "الاستاذة",
    "استاذة",
    "الدكتور",
    "دكتور",
    "الدكتورة",
    "دكتورة",
    "الشيخ",
    "السيد",
    "السيدة",
    "eng",
    "eng.",
    "dr",
    "dr.",
    "mr",
    "mr.",
    "mrs",
    "mrs.",
    "ms",
    "ms.",
}
_COMPOUND_PREFIXES = {"عبد", "ابو", "أبو", "abu", "abd"}


def first_name(value: Any) -> str:
    """``"م. خالد العتيبي"`` -> ``"خالد"``; ``"عبد الله الشهري"`` -> ``"عبد الله"``."""

    tokens = str(value or "").replace("م.", "م. ").split()
    while tokens and normalize_arabic(tokens[0]) in {normalize_arabic(t) for t in _HONORIFIC_TOKENS}:
        tokens = tokens[1:]
    if not tokens:
        return ""
    if normalize_arabic(tokens[0]) in {normalize_arabic(t) for t in _COMPOUND_PREFIXES} and len(tokens) > 1:
        return f"{tokens[0]} {tokens[1]}"
    return tokens[0]


def honorific(value: Any, role: Any = None) -> str:
    """Honorific guessed from the name prefix and the role: «المهندس», «الدكتور», else «الأستاذ»."""

    if isinstance(value, Namespace):
        role = role or value.get("role")
        value = value.get("full_name")
    text = normalize_arabic(f"{value or ''} {role or ''}")
    name = str(value or "").strip()
    if (
        re.search(r"(^|\s)(م\.|م\s|مهندس|المهندس|eng\.?)(\s|$)", name + " ", flags=re.IGNORECASE)
        or "مهندس" in text
    ):
        return "المهندس"
    if (
        re.search(r"(^|\s)(د\.|دكتور|الدكتور|dr\.?)(\s|$)", name + " ", flags=re.IGNORECASE)
        or "دكتور" in text
    ):
        return "الدكتور"
    return "الأستاذ"


# The legal form starts at the first of these markers, wherever it stands in the registered name; everything
# from the marker on is legal form, not brand: «(شركة) شخص واحد [قابضة|للتطوير ...]», «(شركة) مساهمة [سعودية]
# مقفلة/مبسطة/غير مدرجة/مدرجة/من ...», «ذات (ال)مسؤولية (ال)محدودة», «ذ.م.م». ة and ه are both accepted (the
# registers spell them either way); «المساهمة» with the article is a brand word and is not a marker.
_LEGAL_MARKER = re.compile(
    r"\s+(?:شركة\s+)?(?:شخص\s+واحد|مساهم[ةه](?=\s|$)|ذات\s+(?:ال)?مسؤولي[ةه]|ذ\.\s?م\.\s?م)"
)
_PARENTHESES = re.compile(r"\s*\([^()]*\)")
_SPACED_DASH = re.compile(r"\s+[—–-]\s+")
_MISSPELT_LILTATWIR = re.compile(r"(^|\s)لتطوير(?=\s|$)")


def display_name(value: Any) -> str:
    """The company name as it should read in a message (``company.display_name``; also a filter).

    The legal name stays in ``company.name``. Removed: text in parentheses, a descriptive tail after a spaced
    dash («مجمع ندى السكني - قرية ندى الزراعية» -> «مجمع ندى السكني»), and everything from the first
    legal-form marker on («... شركة شخص واحد قابضة», «... شركة مساهمة مبسطة», «... ذات المسؤولية محدودة»);
    the misspelling «لتطوير» becomes «للتطوير». Falls back to the trimmed original when nothing would remain.
    """

    original = " ".join(str(value or "").split())
    name = _PARENTHESES.sub("", original)
    name = _SPACED_DASH.split(name)[0]
    marker = _LEGAL_MARKER.search(name)
    if marker:
        name = name[: marker.start()]
    name = name.strip(" ،,-")
    name = _MISSPELT_LILTATWIR.sub(r"\1للتطوير", name)
    name = " ".join(name.split())
    return name or original


def build_context(
    company: Any | None,
    contact: Any | None,
    brand: dict[str, Any] | None,
    ai_hook: str | None = "",
) -> dict[str, Any]:
    """The whitelisted render context for a company/contact (ORM objects or dicts)."""

    def pick(obj: Any, keys: tuple[str, ...]) -> dict[str, Any]:
        if obj is None:
            return {}
        if isinstance(obj, dict):
            return {k: obj.get(k) for k in keys}
        return {k: getattr(obj, k, None) for k in keys}

    company_data = pick(company, ("name", "city", "type", "audit_class", "fit_score", "website"))
    company_data["display_name"] = display_name(company_data.get("name"))
    research = (
        company.get("research_json") if isinstance(company, dict) else getattr(company, "research_json", None)
    ) or {}
    contact_data: dict[str, Any] = {}
    if contact is not None:
        base = pick(contact, ("full_name", "role"))
        contact_data = {
            **base,
            "first_name": first_name(base.get("full_name")),
            "honorific": honorific(base.get("full_name"), base.get("role")),
        }
    sender = {k: (brand or {}).get(k) for k in SENDER_FIELDS}
    return {
        "company": Namespace("company", company_data),
        "contact": Namespace("contact", contact_data),
        "research": Namespace("research", research if isinstance(research, dict) else {}),
        "sender": Namespace("sender", sender),
        "ai_hook": (ai_hook or "").strip(),
    }


def plain_context(context: dict[str, Any]) -> dict[str, Any]:
    """JSON-friendly copy of a render context (what hook writers receive)."""

    return {k: (v.as_dict() if isinstance(v, Namespace) else v) for k, v in context.items()}


# Namespaces whose values a template copies into the message as they are (names, city, research fields).
DATA_NAMESPACES = ("company", "contact", "research", "sender")


def protected_values(context: dict[str, Any], text: str | None) -> list[str]:
    """The data values of ``context`` that appear in ``text`` (none for a failed render), longest first. They
    are data, not prose: the proofreader receives them as placeholders that must survive byte-for-byte (a
    company called «إختبار» is not «الاختبار»)."""

    if not text:
        return []
    found: set[str] = set()
    for ns in DATA_NAMESPACES:
        space = context.get(ns)
        data = space.as_dict() if isinstance(space, Namespace) else space if isinstance(space, dict) else {}
        for value in data.values():
            if isinstance(value, str):
                value = value.strip()
                if len(value) >= 2 and value in text:
                    found.add(value)
    return sorted(found, key=lambda v: (-len(v), v))


# --------------------------------------------------------------------------------------------------------
# Spin syntax
# --------------------------------------------------------------------------------------------------------
_JINJA_CLOSE = {"{": "}}", "%": "%}", "#": "#}"}
_LITERAL_OPEN = "{{ '{' }}"
_ESCAPABLE = "{}|\\"


class SpinError(ValueError):
    def __init__(self, code: str, message_ar: str, position: int) -> None:
        super().__init__(code)
        self.code = code
        self.message_ar = message_ar
        self.position = position


def _literal(ch: str) -> str:
    return _LITERAL_OPEN if ch == "{" else ch


def _jinja_end(body: str, i: int) -> int | None:
    close = _JINJA_CLOSE[body[i + 1]]
    idx = body.find(close, i + 2)
    return None if idx < 0 else idx + 2


def _parse_group(body: str, i: int, errors: list[SpinError] | None) -> tuple[list[str], int] | None:
    """Parse the spin group starting at ``body[i] == "{"``; None when it is not a closed, flat group."""

    options: list[str] = []
    current: list[str] = []
    j = i + 1
    n = len(body)
    while j < n:
        ch = body[j]
        if ch == "\\" and j + 1 < n and body[j + 1] in _ESCAPABLE:
            current.append(_literal(body[j + 1]))
            j += 2
            continue
        if ch == "{" and j + 1 < n and body[j + 1] in _JINJA_CLOSE:
            end = _jinja_end(body, j)
            if end is None:
                return None
            current.append(body[j:end])
            j = end
            continue
        if ch == "{":
            if errors is not None:
                errors.append(SpinError("spin_nested", "خيارات التبديل المتداخلة غير مدعومة", j))
            return None
        if ch == "|":
            options.append("".join(current))
            current = []
            j += 1
            continue
        if ch == "}":
            options.append("".join(current))
            return options, j + 1
        current.append(ch)
        j += 1
    if errors is not None:
        errors.append(SpinError("spin_unclosed", "قوس خيارات التبديل غير مغلق", i))
    return None


def resolve_spin(
    body: str,
    rng: random.Random | None = None,
    *,
    expand_all: bool = False,
    errors: list[SpinError] | None = None,
) -> str:
    """Resolve ``{a|b|c}`` groups; Jinja tokens pass through byte-for-byte.

    ``expand_all=True`` keeps every option (joined by spaces): used to analyse all variables of a template.
    """

    rng = rng or random.Random(0)
    out: list[str] = []
    i = 0
    n = len(body)
    while i < n:
        ch = body[i]
        if ch == "\\" and i + 1 < n and body[i + 1] in _ESCAPABLE:
            out.append(_literal(body[i + 1]))
            i += 2
            continue
        if ch == "{" and i + 1 < n and body[i + 1] in _JINJA_CLOSE:
            end = _jinja_end(body, i)
            if end is None:
                out.append(body[i:])
                break
            out.append(body[i:end])
            i = end
            continue
        if ch == "{":
            parsed = _parse_group(body, i, errors)
            if parsed is None or len(parsed[0]) < 2:
                if parsed is not None:  # "{abc}": literal braces
                    out.append(_LITERAL_OPEN + parsed[0][0] + "}")
                    i = parsed[1]
                else:
                    out.append(_LITERAL_OPEN)
                    i += 1
                continue
            options, end = parsed
            out.append(" ".join(options) if expand_all else rng.choice(options))
            i = end
            continue
        out.append(ch)
        i += 1
    return "".join(out)


# --------------------------------------------------------------------------------------------------------
# Jinja environment
# --------------------------------------------------------------------------------------------------------
def _qualified_name(undef: Any) -> str:
    name = getattr(undef, "_undefined_name", None) or "?"
    obj = getattr(undef, "_undefined_obj", None)
    if isinstance(obj, Namespace):
        return f"{object.__getattribute__(obj, '_ns')}.{name}"
    return str(name)


class CrmUndefined(StrictUndefined):
    """StrictUndefined that is merely false in conditions and empty in loops."""

    __slots__ = ()

    def __bool__(self) -> bool:
        return False

    def __iter__(self) -> Any:
        return iter(())

    def __len__(self) -> int:
        return 0


_collected: contextvars.ContextVar[list[str] | None] = contextvars.ContextVar("render_missing", default=None)


class _CollectingUndefined(CrmUndefined):
    """Second pass only: records every missing variable that would have been output, renders nothing."""

    __slots__ = ()

    def _record(self) -> str:
        names = _collected.get()
        if names is not None:
            name = _qualified_name(self)
            if name not in names:
                names.append(name)
        return ""

    def __str__(self) -> str:
        return self._record()

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        self._record()
        return self

    def __getitem__(self, key: Any) -> Any:
        self._record()
        return self


def _make_env(undefined: type) -> ImmutableSandboxedEnvironment:
    env = ImmutableSandboxedEnvironment(
        autoescape=False,
        undefined=undefined,
        keep_trailing_newline=False,
        trim_blocks=True,
        lstrip_blocks=True,
    )
    env.filters["first_name"] = first_name
    env.filters["honorific"] = honorific
    env.filters["display_name"] = display_name
    return env


_env = _make_env(CrmUndefined)
_collect_env = _make_env(_CollectingUndefined)


def _tidy(text: str) -> str:
    lines = [re.sub(r"[ \t]{2,}", " ", line).strip() for line in text.replace("\r\n", "\n").split("\n")]
    joined = "\n".join(lines)
    joined = re.sub(r"\n{3,}", "\n\n", joined)
    joined = re.sub(r" +([،,.!؟?:])", r"\1", joined)
    return joined.strip()


# --------------------------------------------------------------------------------------------------------
# Public helpers
# --------------------------------------------------------------------------------------------------------
_LINK_RE = re.compile(
    r"(https?://|www\.|wa\.me/|t\.me/|bit\.ly/|"
    r"\b[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.(com|net|org|sa|io|co|me|info|biz|app|ai|dev|store|online|site|"
    r"tech|link|ly|gl|gov|edu|xyz|example)(\.sa)?\b)",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
_PLACEHOLDER_RE = re.compile(r"\{\{.*?\}\}|\{%.*?%\}", re.DOTALL)


def contains_link(text: str | None) -> bool:
    """True when ``text`` contains a URL or a bare domain (e-mail addresses do not count)."""

    if not text:
        return False
    return bool(_LINK_RE.search(_EMAIL_RE.sub(" ", text)))


def extract_placeholders(body: str | None) -> list[str]:
    """Jinja tokens exactly as written (``{{ company.name }}``, ``{% if ... %}``), in order, unique."""

    out: list[str] = []
    for token in _PLACEHOLDER_RE.findall(body or ""):
        if token not in out:
            out.append(token)
    return out


def _path(node: nodes.Node) -> str | None:
    if isinstance(node, nodes.Name):
        return node.name
    if isinstance(node, nodes.Getattr):
        base = _path(node.node)
        return f"{base}.{node.attr}" if base else None
    if isinstance(node, nodes.Getitem) and isinstance(node.arg, nodes.Const):
        base = _path(node.node)
        return f"{base}.{node.arg.value}" if base else None
    return None


def _variable_paths(ast: nodes.Template) -> list[str]:
    roots = jinja_meta.find_undeclared_variables(ast)
    inner: set[int] = set()
    for node in ast.find_all((nodes.Getattr, nodes.Getitem)):
        if _path(node):
            inner.add(id(node.node))
    found: list[str] = []
    for node in ast.find_all((nodes.Getattr, nodes.Getitem, nodes.Name)):
        if id(node) in inner or (isinstance(node, nodes.Name) and node.ctx != "load"):
            continue
        p = _path(node)
        if p and p.split(".", 1)[0] in roots and p not in found:
            found.append(p)
    return found


def extract_variables(body: str | None) -> list[str]:
    """Dotted variable paths used anywhere in the template (all spin options included)."""

    try:
        ast = _env.parse(resolve_spin(body or "", expand_all=True))
    except TemplateSyntaxError:
        return []
    return _variable_paths(ast)


def validate_template(body: str | None) -> list[dict[str, Any]]:
    """Errors as ``[{code, message_ar, detail}]`` (empty list = valid)."""

    errors: list[dict[str, Any]] = []
    body = body or ""
    if not body.strip():
        return [{"code": "empty_body", "message_ar": "نص القالب فارغ", "detail": None}]
    spin_errors: list[SpinError] = []
    source = resolve_spin(body, expand_all=True, errors=spin_errors)
    for e in spin_errors:
        errors.append({"code": e.code, "message_ar": e.message_ar, "detail": {"position": e.position}})
    try:
        ast = _env.parse(source)
        _env.compile(ast)  # unknown filters/tests are reported here
    except TemplateSyntaxError as exc:
        errors.append(
            {
                "code": "syntax_error",
                "message_ar": "خطأ في صياغة القالب",
                "detail": {"line": exc.lineno, "message": exc.message},
            }
        )
        return errors
    for path in _variable_paths(ast):
        parts = path.split(".")
        root = parts[0]
        if root not in ALLOWED_NAMES:
            errors.append(
                {
                    "code": "unknown_variable",
                    "message_ar": f"متغير غير معروف: {root}",
                    "detail": {"name": path},
                }
            )
            continue
        if any(p.startswith("_") for p in parts):
            errors.append(
                {"code": "unsafe_attribute", "message_ar": "اسم حقل غير مسموح", "detail": {"name": path}}
            )
            continue
        allowed = ALLOWED_ROOTS.get(root)
        if allowed is not None and len(parts) > 1 and parts[1] not in allowed:
            errors.append(
                {
                    "code": "unknown_field",
                    "message_ar": f"حقل غير معروف: {path}",
                    "detail": {"name": path, "allowed": list(allowed)},
                }
            )
    return errors


@dataclass
class RenderResult:
    text: str | None
    missing_variables: list[str] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.text is not None and not self.missing_variables and not self.errors

    @property
    def has_link(self) -> bool:
        return contains_link(self.text)

    @property
    def length(self) -> int:
        return len(self.text or "")

    def as_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "missing_variables": self.missing_variables,
            "errors": self.errors,
            "has_link": self.has_link,
            "length": self.length,
        }


def render_text(body: str, context: dict[str, Any], seed: Any) -> RenderResult:
    """Resolve spin with ``random.Random(str(seed))`` then render with Jinja (strict on missing variables)."""

    rng = random.Random(str(seed))
    source = resolve_spin(body or "", rng)
    try:
        template = _env.from_string(source)
    except TemplateSyntaxError as exc:
        return RenderResult(
            None,
            errors=[
                {
                    "code": "syntax_error",
                    "message_ar": "خطأ في صياغة القالب",
                    "detail": {"line": exc.lineno, "message": exc.message},
                }
            ],
        )
    try:
        return RenderResult(_tidy(template.render(**context)))
    except UndefinedError:
        pass
    except SecurityError as exc:
        return RenderResult(
            None, errors=[{"code": "unsafe", "message_ar": "عملية غير مسموحة", "detail": str(exc)}]
        )
    except Exception as exc:  # noqa: BLE001 - template runtime errors are the author's, report them
        return RenderResult(
            None, errors=[{"code": "render_error", "message_ar": "تعذر توليد النص", "detail": str(exc)[:300]}]
        )
    names: list[str] = []
    token = _collected.set(names)
    try:
        _collect_env.from_string(source).render(**context)
    except Exception:  # noqa: BLE001 - only the names matter here
        pass
    finally:
        _collected.reset(token)
    return RenderResult(None, missing_variables=names or ["?"])
