"""Memory bundle builder (SPEC section 8): what the model may know for one job, token-budgeted to ~6k.

Order: style -> product/faq/objection/playbook sections relevant to the job, intent and question -> company
(research highlights, company notes, thread summary) -> contact -> what was already sent -> last messages.

Selection rules
* Documents are split by ``##`` sections; FAQ/objection sections carry their own ``<!-- tags: ... -->``.
* Priority 1: always (within the document kinds the job uses). Priority 2-3: only when the section's tags or
  words match the job, the intent or the question/thread. Priority 4-5: only on an explicit match with the
  question/thread/intent.
* ``style/examples.md`` (tag ``examples``) only for opening_drafts, template_variants and hook_sentence;
  the call script (tags ``call`` + ``script``) only for call_note_structure, or objection_answer about calls;
  pricing (doc tag ``pricing``) is always kept for reply_triage, objection_answer and opening_drafts.
* Budget: tokens ~= characters / 3.2. Over budget, the lowest-ranked blocks are dropped first (rank follows
  the priority, then relevance); the forbidden list is never dropped.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai.memory import active_docs, doc_body, doc_meta
from app.ai.validation import Evidence, _norm, internal_tokens
from app.core.normalize import normalize_header
from app.core.time import to_riyadh
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.whatsapp import Conversation, Message

CHARS_PER_TOKEN = 3.2
DEFAULT_BUDGET = 6000


def estimate_tokens(text: str) -> int:
    return int(len(text or "") / CHARS_PER_TOKEN) + 1


# --------------------------------------------------------------------------------------------------------
# Job profiles
# --------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Profile:
    style: frozenset[str] = frozenset()  # forbidden | tone | skeletons | examples
    knowledge: bool = False  # product/faq/objection/playbook sections
    knowledge_kinds: frozenset[str] = frozenset({"product", "faq", "objection", "playbook"})
    company: bool = False
    contact: bool = False
    sent: bool = False
    messages: int = 0
    messages_in_user: bool = False  # the thread goes to the user prompt instead of the system bundle
    protect_pricing: bool = False
    protect_company: bool = False
    # «داخلي» research lines (risks, classification, suggested action...) in the company block. Jobs that
    # only write to the customer never see them; triage keeps them for its analysis.
    internal_fields: bool = True
    # the job writes text for the customer: its outputs are checked for internal values (``internal_leak``)
    customer_facing: bool = False


ALL_STYLE = frozenset({"forbidden", "tone", "skeletons", "examples"})
BASE_STYLE = frozenset({"forbidden", "tone", "skeletons"})

PROFILES: dict[str, Profile] = {
    "proofread": Profile(style=BASE_STYLE),
    "hook_sentence": Profile(
        style=ALL_STYLE,
        company=True,
        contact=True,
        sent=True,
        protect_company=True,
        internal_fields=False,
        customer_facing=True,
    ),
    "opening_drafts": Profile(
        style=ALL_STYLE,
        knowledge=True,
        company=True,
        contact=True,
        sent=True,
        messages=10,
        protect_pricing=True,
        protect_company=True,
        internal_fields=False,
        customer_facing=True,
    ),
    "reply_triage": Profile(
        style=BASE_STYLE,
        knowledge=True,
        company=True,
        contact=True,
        sent=True,
        messages=10,
        messages_in_user=True,
        protect_pricing=True,
        protect_company=True,
        customer_facing=True,
    ),
    "objection_answer": Profile(
        style=frozenset({"forbidden", "tone"}),
        knowledge=True,
        company=True,
        contact=True,
        messages=10,
        protect_pricing=True,
        internal_fields=False,
        customer_facing=True,
    ),
    "template_variants": Profile(style=ALL_STYLE, knowledge=True, knowledge_kinds=frozenset({"product"})),
    "thread_summary": Profile(company=True, contact=True, sent=True, messages=30, messages_in_user=True),
    "contact_extract": Profile(company=True),
    "shift_summary": Profile(),
    "daily_digest": Profile(),
    "call_note_structure": Profile(
        knowledge=True, knowledge_kinds=frozenset({"playbook"}), company=True, contact=True
    ),
    "email_draft": Profile(
        style=frozenset({"forbidden", "tone"}),
        knowledge=True,
        company=True,
        contact=True,
        sent=True,
        messages=10,
        messages_in_user=True,
        protect_pricing=True,
        protect_company=True,
        internal_fields=False,
        customer_facing=True,
    ),
}

JOB_TAGS: dict[str, set[str]] = {
    "proofread": set(),
    "hook_sentence": {"opening"},
    "opening_drafts": {"opening", "pitch", "overview", "pricing"},
    "reply_triage": {"pricing", "plans", "trial", "reply", "overview"},
    "objection_answer": {"pricing", "plans", "trial", "reply", "boundaries", "overview"},
    "template_variants": {"templates", "opening", "pitch", "overview"},
    "thread_summary": set(),
    "contact_extract": set(),
    "shift_summary": set(),
    "daily_digest": set(),
    "call_note_structure": {"call", "script", "discovery", "qualification"},
    "email_draft": {"opening", "pitch", "overview", "pricing", "plans", "trial"},
}

INTENT_TAGS: dict[str, set[str]] = {
    "interested": {"wants_details", "overview", "wants_demo"},
    "wants_details": {"wants_details", "overview"},
    "wants_price": {"wants_price", "pricing", "plans", "trial", "price"},
    "wants_demo": {"wants_demo", "demo", "trial", "onboarding"},
    "not_now": {"not_now", "timing"},
    "question": {"question"},
}

# Arabic/English words -> knowledge tags (matched on normalised words; multi-word entries as substrings).
KEYWORD_TAGS: dict[str, list[str]] = {
    "pricing": [
        "سعر",
        "اسعار",
        "السعر",
        "تكلفه",
        "التكلفه",
        "بكم",
        "باقه",
        "الباقات",
        "اشتراك",
        "ريال",
        "price",
        "pricing",
        "cost",
        "ر.س",
    ],
    "price": ["سعر", "اسعار", "غالي", "عالي", "مكلف"],
    "plans": ["خطه", "الخطط", "باقه", "باقات", "الاساسيه", "المحترفه"],
    "wants_price": ["سعر", "اسعار", "بكم", "تكلفه"],
    "trial": ["تجربه", "تجريبي", "تجربة", "trial", "مجاني", "مجانا"],
    "wants_demo": ["عرض توضيحي", "ديمو", "demo", "اجتماع", "موعد", "زياره", "نشوف المنصه"],
    "demo": ["ديمو", "demo", "عرض توضيحي"],
    "ejar": ["ايجار", "منصه ايجار", "ejar"],
    "nafath": ["نفاذ"],
    "sadad": ["سداد"],
    "fatoora": ["فاتوره", "الفواتير", "فوتره"],
    "vat": ["ضريبه", "القيمه المضافه", "زاتكا", "zatca"],
    "integrations": [
        "ربط",
        "تربطون",
        "يرتبط",
        "ترتبط",
        "تكامل",
        "api",
        "erp",
        "sap",
        "اوراكل",
        "نظام محاسبي",
    ],
    "erp": ["erp", "sap", "ساب", "اوراكل", "oracle"],
    "mobile-app": ["تطبيق", "جوال", "ايفون", "اندرويد", "ios", "android"],
    "offline": ["دون اتصال", "بدون اتصال", "بدون نت", "بدون انترنت", "اوفلاين", "offline"],
    "maintenance": ["صيانه", "الصيانه", "بعد التسليم"],
    "warranty": ["ضمان", "الضمان"],
    "rentals": ["تاجير", "مستاجر", "المستاجرين", "الايجارات", "عقود الايجار"],
    "contractors": ["مقاول", "المقاولين", "مقاولين"],
    "observations": ["ملاحظه", "ملاحظات", "الملاحظات"],
    "handover": ["استلام", "الاستلام", "محضر", "محاضر", "فحص", "الانشاء", "تحت الانشاء", "تشطيب", "التنفيذ"],
    "data-residency": ["بيانات", "خوادم", "استضافه", "السحابه", "خصوصيه"],
    "security": ["امن", "امان", "اختراق", "صلاحيات"],
    "data-retention": ["انتهاء الاشتراك", "بعد الانتهاء", "حذف البيانات", "تصدير"],
    "cancellation": ["الغاء الاشتراك", "استرداد", "انهاء العقد"],
    "payment": ["دفع", "تحويل", "السداد"],
    "onboarding": ["تجهيز", "اطلاق", "نقل البيانات", "كم يستغرق", "متى نبدا"],
    "owner": ["من انتم", "مين انتم", "من يملك", "الشركه المالكه"],
    "legal": ["تحكيم", "قانون", "نظام حمايه البيانات"],
    "excel": ["excel", "اكسل", "اكسيل"],
    "whatsapp-groups": ["قروب", "قروبات", "مجموعه واتساب", "مجموعات واتساب"],
    "small-team": ["فريق صغير", "شركه صغيره"],
    "enterprise": ["مؤسسات", "خطه المؤسسات"],
    "procurement": ["مشتريات", "مناقصه", "توريد"],
    "not_now": ["مو الحين", "مو وقته", "ليس الان", "لاحقا", "بعدين", "مشغولين", "الوقت غير مناسب"],
    "proof": ["ارقام", "نتائج", "عملاءكم", "عملائكم", "تجارب", "مراجع"],
    "glossary": ["ما معنى", "وش يعني", "يعني ايش", "تعريف", "مصطلح"],
    "call": ["مكالمه", "اتصال", "اتصل", "call", "هاتفيا"],
    "active-units": ["وحده نشطه", "الوحدات النشطه", "الوحده النشطه"],
    "limits": ["حدود", "عدد الوحدات", "عدد المستخدمين"],
    "buyers": ["المشترين", "مشتري", "الملاك"],
}

_WORD = re.compile(r"\w+", re.U)
_CLITICS = ("", "و", "ف", "ب", "ل", "ال", "وال", "بال", "لل", "فال")
_TAGS_COMMENT = re.compile(r"<!--\s*tags:\s*(.*?)\s*-->", re.S)
_STOP = {
    "من",
    "في",
    "على",
    "الى",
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
    "هل",
    "انا",
    "انتم",
    "نحن",
    "عندكم",
    "عندنا",
    "شكرا",
    "السلام",
    "عليكم",
    "وعليكم",
    "الله",
    "اخي",
    "استاذ",
    "مهندس",
}


def _kw_norm(word: str) -> str:
    return _norm(word).strip()


_KEYWORDS = {tag: [_kw_norm(k) for k in words] for tag, words in KEYWORD_TAGS.items()}


def keyword_tags(text: str | None) -> set[str]:
    if not text:
        return set()
    norm = _norm(text)
    tokens = set(_WORD.findall(norm))
    found = set()
    for tag, words in _KEYWORDS.items():
        for kw in words:
            if " " in kw or "." in kw:
                if kw in norm:
                    found.add(tag)
                    break
            elif any(c + kw in tokens for c in _CLITICS) or (
                len(kw) >= 4 and any(t.startswith(kw) or t.startswith("ال" + kw) for t in tokens)
            ):
                found.add(tag)
                break
    return found


def query_terms(text: str | None) -> set[str]:
    if not text:
        return set()
    out = set()
    for w in _WORD.findall(_norm(text)):
        if len(w) >= 3 and w not in _STOP and not w.isdigit():
            out.add(w[2:] if w.startswith("ال") and len(w) >= 5 else w)
    return out


# --------------------------------------------------------------------------------------------------------
# Sections
# --------------------------------------------------------------------------------------------------------
@dataclass
class Section:
    heading: str
    text: str
    tags: set[str]


def split_sections(body: str) -> list[Section]:
    """Preamble (without the ``#`` title) plus one section per ``##`` heading; code fences are respected."""

    sections: list[Section] = []
    heading, lines, in_fence = "", [], False

    def flush() -> None:
        raw = "\n".join(lines).strip()
        tags: set[str] = set()
        m = _TAGS_COMMENT.search(raw)
        if m:
            tags = {t.strip() for t in re.split(r"[,،]", m.group(1)) if t.strip()}
            raw = _TAGS_COMMENT.sub("", raw).strip()
        if raw or heading:
            sections.append(Section(heading, raw, tags))

    for line in (body or "").split("\n"):
        if line.startswith("```"):
            in_fence = not in_fence
        if not in_fence and line.startswith("## "):
            flush()
            heading, lines = line[3:].strip(), []
            continue
        if not in_fence and line.startswith("# ") and not heading and not lines:
            continue  # the document title is already in the block header
        lines.append(line)
    flush()
    return [s for s in sections if s.text or s.heading]


def _style_role(meta: dict[str, Any]) -> str:
    tags = set(meta.get("tags") or [])
    if "forbidden" in tags:
        return "forbidden"
    if "examples" in tags or "few-shot" in tags:
        return "examples"
    if "skeletons" in tags:
        return "skeletons"
    return "tone"


SKELETON_JOB_WORDS = {
    "opening_drafts": {"opening"},
    "hook_sentence": {"opening"},
    "template_variants": {"opening", "followup", "value", "breakup", "reply"},
    "reply_triage": {"reply", "opt-out", "التوقف"},
    "objection_answer": {"reply"},
    "proofread": {"opening", "followup", "value", "breakup", "reply", "التوقف"},
}


# --------------------------------------------------------------------------------------------------------
# Blocks and the bundle
# --------------------------------------------------------------------------------------------------------
GROUP_ORDER = ("style", "knowledge", "company", "contact", "sent", "messages")
GROUP_TITLES = {
    "style": "الأسلوب والممنوعات",
    "knowledge": "حقائق المنتج والأسئلة والاعتراضات",
    "company": "الشركة",
    "contact": "جهة الاتصال",
    "sent": "ما أُرسل سابقًا لهذه الجهة",
    "messages": "آخر الرسائل (الأحدث في الأسفل)",
}
PRIORITY_RANK = {1: 60, 2: 45, 3: 35, 4: 20, 5: 10}
STYLE_RANK = {"tone": 80, "skeletons": 88, "examples": 62, "forbidden": 100}


@dataclass
class Block:
    group: str
    order: tuple[Any, ...]
    header: str
    text: str
    rank: float
    protected: bool = False
    info: dict[str, Any] = field(default_factory=dict)

    @property
    def rendered(self) -> str:
        return f"### {self.header}\n{self.text}".strip() if self.header else self.text

    @property
    def tokens(self) -> int:
        return estimate_tokens(self.rendered) + 1


@dataclass
class Bundle:
    job_kind: str
    text: str
    messages_text: str
    tokens: int
    budget: int
    manifest: list[dict[str, Any]]
    dropped: list[dict[str, Any]]
    wanted_tags: list[str]
    style_bodies: list[str]
    company_fields: dict[str, str]
    language: str = "ar"
    evidence: Evidence | None = None
    # distinctive stems of «داخلي» values that appear nowhere the customer may hear about (internal_leak)
    internal_tokens: frozenset[str] = frozenset()
    # the thread lines (oldest first) in ``messages_text`` / the bundle text, so the runner can trim the
    # oldest ones when the whole request would exceed its token cap
    message_lines: list[str] = field(default_factory=list)
    messages_in_user: bool = False
    # what may support a claim (approvals, guarantees, discounts...): knowledge, company, contact and earlier
    # campaign messages as read by the model; never the style rules or the thread
    claim_texts: list[str] = field(default_factory=list)

    def drop_oldest_message(self) -> str | None:
        """Remove the oldest thread line (never the last one); returns it, or None when nothing can go."""

        if len(self.message_lines) <= 1:
            return None
        oldest = self.message_lines.pop(0)
        self.messages_text = "\n".join(self.message_lines)
        if not self.messages_in_user:
            self.text = self.text.replace(oldest + "\n\n", "", 1)
        self.tokens = estimate_tokens(self.text) + estimate_tokens(
            self.messages_text if self.messages_in_user else ""
        )
        self.dropped.append({"group": "messages", "reason": "request_cap", "tokens": estimate_tokens(oldest)})
        return oldest

    def to_ref(self) -> dict[str, Any]:
        return {
            "tokens": self.tokens,
            "budget": self.budget,
            "wanted_tags": self.wanted_tags,
            "manifest": self.manifest,
            "dropped": self.dropped,
        }


# research_json highlights: (label shown to the model, accepted source keys, internal-only?)
COMPANY_FIELDS: list[tuple[str, list[str], bool]] = [
    ("المشروع/الحالة المختصرة", ["المشروع/الحالة المختصرة", "المشروع/الحالة", "مشروع/دليل من وافي"], False),
    ("دليل النشاط/المشروع الحديث", ["دليل النشاط/المشروع الحديث"], False),
    ("حالة المشروع", ["حالة المشروع"], False),
    ("نوع/حجم المشروع", ["نوع/حجم المشروع"], False),
    ("المدينة", ["المدينة", "المدينة/المنطقة", "المنطقة/المدينة حسب وافي"], False),
    ("فئة الجهة المدققة", ["فئة الجهة المدققة", "فئة الجهة"], True),
    ("التصنيف المدقق", ["التصنيف المدقق", "التصنيف"], True),
    ("سبب التصنيف المدقق", ["سبب التصنيف المدقق", "سبب الاختيار"], True),
    ("المخاطر/النواقص", ["المخاطر/النواقص", "المخاطر قبل التواصل"], True),
    ("الإجراء البيعي المقترح", ["الإجراء البيعي المقترح", "الإجراء المقترح"], True),
]
INTERNAL_NOTE = " (داخلي: لا يُذكر للعميل)"
INTERNAL_LABELS = {label for label, _, internal in COMPANY_FIELDS if internal} | {
    "درجة الملاءمة",
    "قرار الاستهداف",
    "مرحلة العميل في CRM",
    "ملخص ملاحظات الفريق",
}


def is_internal(label: str) -> bool:
    return label in INTERNAL_LABELS


def _flatten(research: Any) -> dict[str, Any]:
    flat: dict[str, Any] = {}
    if not isinstance(research, dict):
        return flat
    nested: list[dict[str, Any]] = []
    for k, v in research.items():
        if isinstance(v, dict):
            nested.append(v)
        else:
            flat.setdefault(normalize_header(k), v)
    for sub in nested:
        for k, v in sub.items():
            if not isinstance(v, (dict, list)):
                flat.setdefault(normalize_header(k), v)
    return flat


def _clean_value(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    text = " ".join(str(v).split())
    return "" if text.lower() in ("none", "nan", "null", "-") else text[:400]


def company_fields(company: Company) -> list[tuple[str, str, bool]]:
    """(label, value, internal) for the company block, research highlights first."""

    flat = _flatten(company.research_json)
    out: list[tuple[str, str, bool]] = [("اسم الشركة", company.name, False)]
    used = {"اسم الشركة"}
    for label, keys, internal in COMPANY_FIELDS:
        for key in keys:
            value = _clean_value(flat.get(normalize_header(key)))
            if value:
                out.append((label, value, internal))
                used.add(label)
                break
    if "المدينة" not in used and company.city:
        out.append(("المدينة", company.city, False))
    if company.type:
        out.append(("نوع الجهة", company.type, False))
    if "التصنيف المدقق" not in used and company.audit_class:
        out.append(("التصنيف المدقق", company.audit_class, True))
    if company.fit_score is not None:
        out.append(("درجة الملاءمة", _clean_value(company.fit_score), True))
    if company.targeting_decision:
        out.append(("قرار الاستهداف", company.targeting_decision, True))
    out.append(("مرحلة العميل في CRM", company.lifecycle_stage, True))
    if company.notes_summary:
        out.append(("ملخص ملاحظات الفريق", _clean_value(company.notes_summary), True))
    return out


ROLE_ENGINEERING = (
    "مهندس",
    "مشاريع",
    "انشاءات",
    "إنشاءات",
    "جوده",
    "جودة",
    "موقع",
    "فني",
    "engineer",
    "project",
)


def _contact_lines(contact: Contact) -> list[str]:
    lines = [f"- الاسم: {contact.full_name}"]
    if contact.role:
        lines.append(f"- الدور: {contact.role}")
        if any(k in _norm(contact.role) for k in map(_norm, ROLE_ENGINEERING)):
            lines.append("- المخاطبة المقترحة: المهندس")
    lines.append(f"- صاحب قرار: {'نعم' if contact.is_decision_maker else 'غير معروف'}")
    if contact.preferred_language:
        lines.append(f"- اللغة المفضلة: {contact.preferred_language}")
    if contact.preferred_time:
        lines.append(f"- الوقت المفضل: {contact.preferred_time}")
    lines.append(f"- حالة الموافقة: {contact.consent_status}")
    if contact.notes:
        lines.append(f"- ملاحظات: {_clean_value(contact.notes)[:300]}")
    return lines


def _fmt_time(dt: datetime | None) -> str:
    return to_riyadh(dt).strftime("%Y-%m-%d %H:%M") if dt else ""


def message_text(m: Message) -> str:
    """The message text the model reads: the body, else the transcript of a voice note."""

    body = (m.body or "").strip()
    if body:
        return body
    transcript = (m.raw_json or {}).get("transcript") if isinstance(m.raw_json, dict) else None
    if isinstance(transcript, str) and transcript.strip():
        return f"[رسالة صوتية، نصها:] {transcript.strip()}"
    return ""


def message_line(m: Message, customer: str = "العميل") -> str:
    who = customer if m.direction == "inbound" else "نحن"
    body = message_text(m)
    if not body and m.media_mime:
        body = f"[مرفق {m.media_mime}]"
    if len(body) > 700:
        body = body[:700] + "…"
    return f"[{_fmt_time(m.occurred_at)}] {who}: {body}"


def recent_messages(session: Session, conversation_id: str, limit: int) -> list[Message]:
    rows = list(
        session.scalars(
            select(Message)
            .where(Message.conversation_id == conversation_id)
            .order_by(Message.occurred_at.desc(), Message.id.desc())
            .limit(limit)
        )
    )
    return list(reversed(rows))


def sent_history(
    session: Session, company: Company | None, contact: Contact | None, limit: int = 3
) -> list[Message]:
    if contact is None and company is None:
        return []
    conv = select(Conversation.id)
    conv = (
        conv.where(Conversation.contact_id == contact.id)
        if contact
        else conv.where(
            Conversation.company_id == company.id  # type: ignore[union-attr]
        )
    )
    return list(
        session.scalars(
            select(Message)
            .where(
                Message.conversation_id.in_(conv),
                Message.direction == "outbound",
                Message.campaign_id.is_not(None),
            )
            .order_by(Message.occurred_at.desc())
            .limit(limit)
        )
    )


def build_bundle(
    session: Session,
    job_kind: str,
    *,
    company: Company | None = None,
    contact: Contact | None = None,
    conversation: Conversation | None = None,
    question: str | None = None,
    intent: str | None = None,
    budget_tokens: int = DEFAULT_BUDGET,
    extra_keywords: str | None = None,
) -> Bundle:
    """Assemble the memory bundle for ``job_kind`` (see the module docstring for the rules)."""

    profile = PROFILES.get(job_kind, Profile(style=BASE_STYLE, knowledge=True, company=True, contact=True))
    blocks: list[Block] = []
    customer_name = contact.full_name if contact else "العميل"

    # ---- context text for relevance: question, inbound thread, company research ---------------------------
    messages: list[Message] = []
    if conversation is not None and profile.messages:
        messages = recent_messages(session, conversation.id, profile.messages)
    inbound_text = "\n".join(message_text(m) for m in messages[-5:] if m.direction == "inbound")
    research_text = ""
    if company is not None and job_kind in ("opening_drafts", "hook_sentence"):
        research_text = " ".join(v for _, v, internal in company_fields(company) if not internal)
    explicit = keyword_tags(question) | keyword_tags(inbound_text) | INTENT_TAGS.get(intent or "", set())
    context = keyword_tags(research_text) | keyword_tags(extra_keywords)
    wanted = set(JOB_TAGS.get(job_kind, set())) | explicit | context
    terms = query_terms(question) | query_terms(inbound_text)
    asks_about_calls = "call" in explicit

    # ---- style ---------------------------------------------------------------------------------------------
    style_bodies: list[str] = []
    for doc in active_docs(session, ["style"]):
        meta = doc_meta(doc)
        body = doc_body(doc)
        style_bodies.append(body)
        role = _style_role(meta)
        if role not in profile.style:
            continue
        priority = int(meta.get("priority") or 1)
        for i, sec in enumerate(split_sections(body)):
            if role == "skeletons" and sec.heading:
                words = SKELETON_JOB_WORDS.get(job_kind, set())
                if words and not any(w in sec.heading for w in words):
                    continue
            protected = role == "forbidden"
            rank = STYLE_RANK.get(role, 60) - (PRIORITY_RANK[1] - PRIORITY_RANK.get(priority, 30))
            if role == "skeletons" and not sec.heading:
                rank = 70  # the legend of the skeletons ([...] vs {{...}})
            if role == "examples" and sec.heading.startswith("مثال مرفوض"):
                rank += 8
            blocks.append(
                Block(
                    "style",
                    (0 if role == "forbidden" else 1 if role == "tone" else 2, meta["key"], i),
                    f"{doc.title}{' › ' + sec.heading if sec.heading else ''}",
                    sec.text,
                    rank,
                    protected,
                    {
                        "kind": "style",
                        "role": role,
                        "key": meta["key"],
                        "title": doc.title,
                        "section": sec.heading,
                        "priority": priority,
                        "doc_id": doc.id,
                        "version": doc.version,
                    },
                )
            )

    # ---- product / faq / objection / playbook --------------------------------------------------------------
    if profile.knowledge:
        for doc in active_docs(session, sorted(profile.knowledge_kinds)):
            meta = doc_meta(doc)
            doc_tags = set(meta.get("tags") or [])
            priority = int(meta.get("priority") or 3)
            is_call_script = {"call", "script"} <= doc_tags
            if is_call_script and not (
                job_kind == "call_note_structure" or (job_kind == "objection_answer" and asks_about_calls)
            ):
                continue
            if job_kind == "template_variants" and priority > 1:
                continue
            pricing_doc = "pricing" in doc_tags
            verified = f" (تحقق {doc.verified_on.isoformat()})" if doc.verified_on else ""
            doc_hits = len(doc_tags & wanted)
            for i, sec in enumerate(split_sections(doc_body(doc))):
                # Curated tags: the section's <!-- tags --> comment, else the document's frontmatter tags.
                # Derived tags: from the section's own words (used against the question/thread/research only).
                curated = sec.tags or doc_tags
                derived = keyword_tags(f"{sec.heading}\n{sec.text[:600]}")
                sec_hits = len(sec.tags & wanted)
                explicit_hits = len((curated | derived) & explicit)
                context_hits = len(derived & context)
                head_norm = _norm(sec.heading)
                head_hits = sum(1 for t in terms if t in head_norm)
                body_norm = _norm(sec.text)
                body_hits = sum(1 for t in terms if t in body_norm)
                if job_kind == "call_note_structure" and not is_call_script:
                    continue
                if priority in (2, 3) and not (
                    (curated & wanted) or explicit_hits or head_hits or body_hits >= 2
                ):
                    continue
                if priority >= 4 and not (explicit_hits or head_hits):
                    continue
                rank = (
                    PRIORITY_RANK.get(priority, 30)
                    + 3 * min(3, doc_hits)
                    + 12 * min(3, sec_hits)
                    + 10 * min(2, explicit_hits)
                    + 5 * min(2, context_hits)
                    + 6 * min(3, head_hits)
                    + 2 * min(5, body_hits)
                )
                if not sec.heading:
                    rank -= 5  # a preamble is kept only while one of its sections is
                protected = bool(profile.protect_pricing and pricing_doc)
                blocks.append(
                    Block(
                        "knowledge",
                        (meta["key"], i),
                        f"[{doc.kind}] {doc.title}{' › ' + sec.heading if sec.heading else ''}{verified}",
                        sec.text,
                        rank,
                        protected,
                        {
                            "kind": doc.kind,
                            "key": meta["key"],
                            "title": doc.title,
                            "section": sec.heading,
                            "priority": priority,
                            "doc_id": doc.id,
                            "version": doc.version,
                            "preamble": not sec.heading,
                            "matched": sorted((curated & wanted) | ((curated | derived) & explicit)),
                        },
                    )
                )

    # ---- company -------------------------------------------------------------------------------------------
    fields_map: dict[str, str] = {}
    internal_values: list[str] = []
    public_company: list[str] = []
    if company is not None and profile.company:
        all_fields = company_fields(company)
        internal_values = [value for _, value, internal in all_fields if internal]
        public_company = [f"{label}: {value}" for label, value, internal in all_fields if not internal]
        fields = [f for f in all_fields if profile.internal_fields or not f[2]]
        fields_map = {label: value for label, value, _ in fields}
        lines = [
            f"- {label}{INTERNAL_NOTE if internal else ''}: {value}" for label, value, internal in fields
        ]
        blocks.append(
            Block(
                "company",
                (0,),
                "بيانات الشركة",
                "\n".join(lines),
                90,
                profile.protect_company,
                {"kind": "company", "company_id": company.id, "fields": [f[0] for f in fields]},
            )
        )
        for i, note in enumerate(active_docs(session, ["company_note"], company_id=company.id)):
            body = doc_body(note).strip()
            if len(body) > 1500:
                body = body[:1500] + "…"
            blocks.append(
                Block(
                    "company",
                    (1, i),
                    f"ملاحظة الفريق: {note.title}",
                    body,
                    75,
                    False,
                    {"kind": "company_note", "doc_id": note.id, "title": note.title, "version": note.version},
                )
            )
        summary_conv = conversation
        if summary_conv is None or not summary_conv.ai_summary:
            summary_conv = session.scalars(
                select(Conversation)
                .where(Conversation.company_id == company.id, Conversation.ai_summary.is_not(None))
                .order_by(Conversation.updated_at.desc())
                .limit(1)
            ).first()
        if summary_conv is not None and summary_conv.ai_summary:
            blocks.append(
                Block(
                    "company",
                    (2,),
                    "ملخص المحادثة السابق",
                    summary_conv.ai_summary.strip()[:1200],
                    72,
                    False,
                    {"kind": "thread_summary", "conversation_id": summary_conv.id},
                )
            )

    # ---- contact -------------------------------------------------------------------------------------------
    if contact is not None and profile.contact:
        blocks.append(
            Block(
                "contact",
                (0,),
                "بيانات جهة الاتصال",
                "\n".join(_contact_lines(contact)),
                85,
                True,
                {"kind": "contact", "contact_id": contact.id},
            )
        )

    # ---- already sent --------------------------------------------------------------------------------------
    if profile.sent and (contact is not None or company is not None):
        for i, m in enumerate(sent_history(session, company, contact)):
            text = (m.body or "").strip()
            blocks.append(
                Block(
                    "sent",
                    (-i,),
                    f"رسالة حملة بتاريخ {_fmt_time(m.occurred_at)}",
                    text[:600],
                    55 - i,
                    False,
                    {"kind": "sent", "message_id": m.id, "campaign_id": m.campaign_id},
                )
            )

    # ---- last messages -------------------------------------------------------------------------------------
    for i, m in enumerate(messages):
        age = len(messages) - 1 - i
        blocks.append(
            Block(
                "messages",
                (i,),
                "",
                message_line(m, customer_name),
                65 - 2 * age,
                age < 3,
                {"kind": "message", "message_id": m.id, "direction": m.direction},
            )
        )

    # ---- budget ----
    total = sum(b.tokens for b in blocks)
    dropped: list[Block] = []
    if total > budget_tokens:
        for b in sorted((b for b in blocks if not b.protected), key=lambda b: (b.rank, -b.tokens)):
            if total <= budget_tokens:
                break
            dropped.append(b)
            total -= b.tokens
    dropped_ids = {id(b) for b in dropped}
    kept = [b for b in blocks if id(b) not in dropped_ids]
    # A document preamble without any of its sections is noise: drop it too.
    with_sections = {b.info.get("key") for b in kept if b.group == "knowledge" and not b.info.get("preamble")}
    for b in list(kept):
        if b.group == "knowledge" and b.info.get("preamble") and b.info.get("key") not in with_sections:
            kept.remove(b)
            dropped.append(b)
            total -= b.tokens
    if total > budget_tokens:
        # Protected blocks alone exceed the budget: cut the longest non-forbidden ones (never the
        # forbidden list).
        for b in sorted(kept, key=lambda b: -b.tokens):
            if total <= budget_tokens or b.info.get("role") == "forbidden":
                continue
            keep_chars = max(200, int(len(b.text) - (total - budget_tokens) * CHARS_PER_TOKEN))
            if keep_chars < len(b.text):
                before = b.tokens
                b.text = b.text[:keep_chars] + "…"
                b.info["truncated"] = True
                total -= before - b.tokens

    # ---- render --------------------------------------------------------------------------------------------
    parts: list[str] = []
    msg_lines: list[str] = []
    for group in GROUP_ORDER:
        group_blocks = sorted((b for b in kept if b.group == group), key=lambda b: b.order)
        if not group_blocks:
            continue
        if group == "messages":
            msg_lines = [b.text for b in group_blocks]
            if profile.messages_in_user:
                continue
        parts.append(f"=== {GROUP_TITLES[group]} ===")
        parts.extend(b.rendered for b in group_blocks)
    text = "\n\n".join(parts)
    messages_text = "\n".join(msg_lines)
    manifest = [
        {"group": b.group, "tokens": b.tokens, "protected": b.protected, "rank": b.rank, **b.info}
        for g in GROUP_ORDER
        for b in sorted((b for b in kept if b.group == g), key=lambda b: b.order)
    ]
    dropped_info = [{"group": b.group, "tokens": b.tokens, "rank": b.rank, **b.info} for b in dropped]
    language = "ar"
    if inbound_text.strip():
        from app.ai.validation import detect_language

        language = detect_language(inbound_text)
    leak_tokens: frozenset[str] = frozenset()
    if profile.customer_facing and internal_values:
        public_texts = [b.rendered for b in kept if b.info.get("kind") not in ("company", "thread_summary")]
        leak_tokens = frozenset(
            internal_tokens(internal_values, [*public_texts, *public_company, messages_text, company.name])
        )
    return Bundle(
        job_kind=job_kind,
        text=text,
        messages_text=messages_text,
        tokens=estimate_tokens(text) + estimate_tokens(messages_text if profile.messages_in_user else ""),
        budget=budget_tokens,
        manifest=manifest,
        dropped=dropped_info,
        wanted_tags=sorted(wanted),
        style_bodies=style_bodies,
        company_fields=fields_map,
        language=language,
        # Facts may be cited from anything the model read except the fictional style examples.
        evidence=Evidence(
            *(b.rendered for b in kept if b.info.get("role") != "examples" and b.group != "messages"),
            messages_text,
        ),
        internal_tokens=leak_tokens,
        message_lines=list(msg_lines),
        messages_in_user=profile.messages_in_user,
        claim_texts=[b.rendered for b in kept if b.group in ("knowledge", "company", "contact", "sent")],
    )
