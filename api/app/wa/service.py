"""Inbox building blocks shared by the webhook handlers, the conversations API and the dispatcher.

JIDs: ``<digits>@s.whatsapp.net`` (phone), ``<digits>@lid`` (WhatsApp's linked id). A ``:device`` suffix is
stripped. Phone JIDs map to ``contact_channels.value_e164`` as ``+<digits>``.

Message ``direction`` is stored as ``inbound`` / ``outbound`` (``app.models.enums.MessageDirection``);
readers also accept ``in`` / ``out``.
"""

from __future__ import annotations

import functools
import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.core.normalize import normalize_arabic, strip_article
from app.core.time import now_utc
from app.core.ws import hub
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.timeline import Activity
from app.models.whatsapp import Blocklist, Conversation, Message
from app.schemas.settings import DEFAULT_OPT_OUT_KEYWORDS, DEFAULT_OPT_OUT_PHRASES
from app.services.contacts import blocklist_add
from app.services.settings import get_setting

INBOUND = "inbound"
OUTBOUND = "outbound"
INBOUND_VALUES = ("inbound", "in")
OUTBOUND_VALUES = ("outbound", "out")

# message status ranks: a status never moves backwards (failed only replaces queued/sent)
STATUS_RANK = {"queued": 0, "sent": 1, "delivered": 2, "read": 3, "played": 4}
SHORT_MAX_WORDS = 3  # «توقف من فضلك»: a keyword at the start or end of a message of at most 3 words
# conversations.ai_intent_latest while a suspected opt-out waits for the operator (needs_attention)
SUSPECTED_OPT_OUT = "suspected_opt_out"


def is_inbound(message: Message) -> bool:
    return message.direction in INBOUND_VALUES


# --------------------------------------------------------------------------------------------------------
# JIDs
# --------------------------------------------------------------------------------------------------------
def normalize_jid(jid: Any) -> str | None:
    if not jid or not isinstance(jid, str):
        return None
    jid = jid.strip()
    if "@" not in jid:
        digits = re.sub(r"\D", "", jid)
        return f"{digits}@s.whatsapp.net" if digits else None
    user, _, server = jid.partition("@")
    user = user.split(":", 1)[0]
    server = server.lower()
    if server == "c.us":
        server = "s.whatsapp.net"
    return f"{user}@{server}" if user else None


def is_phone_jid(jid: str | None) -> bool:
    return bool(jid) and jid.endswith("@s.whatsapp.net") and jid.split("@")[0].isdigit()


def e164_from_jid(jid: str | None) -> str | None:
    if not is_phone_jid(jid):
        return None
    return "+" + jid.split("@")[0]


def jid_from_e164(e164: str | None) -> str | None:
    if not e164:
        return None
    digits = re.sub(r"\D", "", e164)
    return f"{digits}@s.whatsapp.net" if digits else None


def channel_jid(channel: ContactChannel | None) -> str | None:
    if channel is None:
        return None
    return channel.wa_jid or jid_from_e164(channel.value_e164)


def ts_to_dt(value: Any, default: datetime | None = None) -> datetime:
    """Unix seconds (or ms) / ISO string -> aware UTC datetime."""

    if isinstance(value, (int, float)) and value > 0:
        seconds = value / 1000 if value > 10_000_000_000 else value
        return datetime.fromtimestamp(seconds, tz=UTC)
    if isinstance(value, str) and value:
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
            return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
        except ValueError:
            pass
    return default or now_utc()


def event_time(value: Any, live_window_s: float = 120.0) -> datetime:
    """When a message happened. WhatsApp timestamps have 1 s resolution, so a reply that arrives 300 ms after
    our send could sort before it: a live event (within ``live_window_s``) gets the precise receipt time; an
    older one (replayed from the gateway outbox) keeps its own timestamp."""

    now = now_utc()
    ts = ts_to_dt(value, now)
    return now if abs((now - ts).total_seconds()) <= live_window_s else ts


def snippet(text: str | None, limit: int = 140) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


# --------------------------------------------------------------------------------------------------------
# Matching
# --------------------------------------------------------------------------------------------------------
def find_channel(session: Session, jid: str | None, lid: str | None = None) -> ContactChannel | None:
    """``contact_channels`` row for a JID: ``wa_jid`` (phone JID or LID) first, then the phone digits."""

    candidates = [j for j in (jid, lid) if j]
    if candidates:
        channel = session.scalars(
            select(ContactChannel)
            .where(ContactChannel.wa_jid.in_(candidates))
            .order_by(ContactChannel.created_at)
            .limit(1)
        ).first()
        if channel is not None:
            return channel
    e164 = e164_from_jid(jid)
    if e164:
        rows = list(
            session.scalars(
                select(ContactChannel)
                .where(ContactChannel.value_e164 == e164)
                .order_by(ContactChannel.created_at)
            )
        )
        channel = next((c for c in rows if c.kind == "mobile"), rows[0] if rows else None)
        if channel is not None and not channel.wa_jid:
            channel.wa_jid = jid
            channel.wa_exists = True
            channel.wa_checked_at = channel.wa_checked_at or now_utc()
        return channel
    return None


def link_conversation(
    session: Session, conv: Conversation, channel: ContactChannel | None, contact: Contact | None = None
) -> None:
    if channel is not None:
        conv.contact_channel_id = channel.id
        contact = contact or session.get(Contact, channel.contact_id)
    if contact is not None:
        conv.contact_id = contact.id
        conv.company_id = contact.company_id


def get_or_create_conversation(
    session: Session,
    account_id: str | None,
    jid: str,
    *,
    lid: str | None = None,
    channel: ContactChannel | None = None,
    push_name: str | None = None,
) -> tuple[Conversation, bool]:
    """One conversation per (account, JID). Unknown numbers get ``company_id``/``contact_id`` = None."""

    jids = [j for j in (jid, lid) if j]
    stmt = select(Conversation).where(Conversation.wa_jid.in_(jids))
    stmt = stmt.where(
        Conversation.wa_account_id == account_id if account_id else Conversation.wa_account_id.is_(None)
    )
    conv = session.scalars(stmt.order_by(Conversation.created_at).limit(1)).first()
    created = False
    if conv is None:
        conv = Conversation(wa_account_id=account_id, wa_jid=jid, state="new", unread_count=0)
        session.add(conv)
        created = True
    elif is_phone_jid(jid) and not is_phone_jid(conv.wa_jid):
        old = conv.wa_jid
        conv.wa_jid = jid  # a LID conversation learnt its phone number
        sync_lid_blocklist(session, jid, old)  # an opt-out given from the LID protects the number too
    if channel is not None and (conv.contact_channel_id != channel.id or conv.contact_id is None):
        link_conversation(session, conv, channel)
    if conv.contact_id is None and conv.company_id is None and push_name and not conv.ai_summary:
        conv.ai_summary = push_name[:200]
    session.flush()
    return conv, created


def is_blocked(session: Session, e164: str | None, jid: str | None) -> bool:
    conds = []
    if e164:
        conds.append(Blocklist.value_e164 == e164)
    if jid:
        conds.append(Blocklist.wa_jid == jid)
    if not conds:
        return False
    return session.scalar(select(Blocklist.id).where(or_(*conds)).limit(1)) is not None


def conversation_blocked(session: Session, conv: Conversation) -> bool:
    if conv.state == "opted_out":
        return True
    channel = session.get(ContactChannel, conv.contact_channel_id) if conv.contact_channel_id else None
    contact = session.get(Contact, conv.contact_id) if conv.contact_id else None
    if contact is not None and contact.consent_status == "opted_out":
        return True
    e164 = (channel.value_e164 if channel else None) or e164_from_jid(conv.wa_jid)
    return is_blocked(session, e164, conv.wa_jid)


def display_name(session: Session, conv: Conversation) -> str:
    if conv.contact_id:
        contact = session.get(Contact, conv.contact_id)
        if contact is not None:
            company = session.get(Company, contact.company_id) if contact.company_id else None
            return f"{contact.full_name} ({company.name})" if company else contact.full_name
    if conv.company_id:
        company = session.get(Company, conv.company_id)
        if company is not None:
            return company.name
    if conv.ai_summary and conv.contact_id is None:
        return conv.ai_summary
    return e164_from_jid(conv.wa_jid) or conv.wa_jid


# --------------------------------------------------------------------------------------------------------
# Activities (every WhatsApp message lands on the timeline; operators never log them by hand)
# --------------------------------------------------------------------------------------------------------
def add_message_activity(
    session: Session,
    conv: Conversation,
    message: Message,
    *,
    kind: str = "wa_message",
    summary: str | None = None,
    actor_user_id: str | None = None,
) -> Activity | None:
    if not conv.company_id:
        return None
    exists = session.scalar(
        select(Activity.id).where(Activity.ref_table == "messages", Activity.ref_id == message.id).limit(1)
    )
    if exists:
        return None
    direction = "in" if is_inbound(message) else "out"
    activity = Activity(
        kind=kind,
        company_id=conv.company_id,
        contact_id=conv.contact_id,
        ref_table="messages",
        ref_id=message.id,
        summary=summary or (snippet(message.body, 200) or "[مرفق]"),
        payload_json={
            "direction": direction,
            "conversation_id": conv.id,
            "wa_message_id": message.wa_message_id,
            "campaign_id": message.campaign_id,
            "template_id": message.template_id,
        },
        occurred_at=message.occurred_at,
        actor_user_id=actor_user_id,
        created_by=actor_user_id,
        updated_by=actor_user_id,
    )
    session.add(activity)
    return activity


def add_activity(
    session: Session,
    *,
    kind: str,
    company_id: str | None,
    contact_id: str | None = None,
    summary: str,
    payload: dict[str, Any] | None = None,
    ref_table: str | None = None,
    ref_id: str | None = None,
    occurred_at: datetime | None = None,
    actor_user_id: str | None = None,
) -> Activity | None:
    if not company_id:
        return None
    activity = Activity(
        kind=kind,
        company_id=company_id,
        contact_id=contact_id,
        ref_table=ref_table,
        ref_id=ref_id,
        summary=summary,
        payload_json=payload,
        occurred_at=occurred_at or now_utc(),
        actor_user_id=actor_user_id,
        created_by=actor_user_id,
        updated_by=actor_user_id,
    )
    session.add(activity)
    return activity


# --------------------------------------------------------------------------------------------------------
# Opt-out
# --------------------------------------------------------------------------------------------------------
_NON_WORD = re.compile(r"[^\w\s]+", flags=re.UNICODE)


def _canon(token: str) -> str:
    """Strip the definite article until stable: «الإلغاء» and «إلغاء» (whose own letters start with «ال»)
    reach the same form, applied identically to messages, keywords, phrases and the word lists below."""

    while True:
        stripped = strip_article(token)
        if stripped == token:
            return token
        token = stripped


# Words allowed next to a keyword in the short form («توقف من فضلك», «stop please», «الرجاء الإزالة»):
# courtesy words and the thing being stopped. Anything else («إلغاء الطلب») makes the match only suspected.
_COMPANIONS = {
    "من",
    "فضلك",
    "فضلكم",
    "لو",
    "سمحت",
    "سمحتم",
    "رجاء",
    "رجاءا",
    "لطفا",
    "شكرا",
    "جزيلا",
    "رسائل",
    "رساله",
    "تواصل",
    "اشتراك",
    "قائمه",
    "رقمي",
    "please",
    "pls",
    "plz",
    "thanks",
    "thank",
    "you",
    "thx",
    "messages",
    "messaging",
    "sending",
    "me",
}
_INTERROGATIVES = {
    "هل",
    "كيف",
    "متي",
    "ماذا",
    "لماذا",
    "ليش",
    "ليه",
    "وش",
    "ايش",
    "شلون",
    "كم",
    "وين",
    "اين",
    "ممكن",
    "what",
    "how",
    "when",
    "why",
    "can",
    "could",
    "is",
    "are",
    "do",
    "does",
    "should",
    "will",
    "would",
}
_NEGATIONS = {"لا", "لم", "لن", "ما", "مو", "مب", "don", "dont", "not", "never", "no", "doesn", "didn"}
# "not now" markers: an explicit phrase with one of these is a deferral, not an opt-out («لا أرغب في التواصل
# حالياً»).
_DEFERRAL = {
    "حاليا",
    "الان",
    "الحين",
    "لاحقا",
    "مستقبلا",
    "بعدين",
    "بعد",
    "شهر",
    "شهرين",
    "اشهر",
    "اسبوع",
    "اسبوعين",
    "فتره",
    "مؤقتا",
    "موقتا",
    "now",
    "later",
    "currently",
    "yet",
    "moment",
    "month",
    "months",
    "week",
    "weeks",
    "until",
    # conditions on when / how to contact: «لا تتصلوا قبل الساعة العاشرة» is not a removal
    # request
    "قبل",
    "الا",
    "حتي",
    "ساعه",
    "صباحا",
    "مساء",
    "مساءا",
    "الظهر",
    "غدا",
    "بكره",
    "اوقات",
    "دوام",
    "before",
    "after",
    "except",
    "unless",
}
# «بعد الآن»، «بعد اليوم»، «من الآن»: "any more" / "from now on", the opposite of a deferral
_ANYMORE = {("بعد", "الان"), ("بعد", "اليوم"), ("من", "الان"), ("من", "اليوم")}
# What may follow «لا/عدم + verb of messaging» in a certain removal request: the person, the channel, how
# often, courtesy. Anything else (an object: «لا ترسل السعر قبل الاجتماع») makes it only suspected.
_NEGATION_TAIL = {
    "لي",
    "لنا",
    "بي",
    "بنا",
    "معي",
    "معنا",
    "علي",
    "عليه",
    "هذا",
    "رقم",
    "رقمي",
    "رقمنا",
    "جوال",
    "جوالي",
    "واتساب",
    "رسائل",
    "رساله",
    "اي",
    "شي",
    "شيء",
    "مره",
    "ثانيه",
    "اخري",
    "مجددا",
    "نهائيا",
    "ابدا",
    "بعد",
    "الان",
    "اليوم",
    "من",
    "فضلك",
    "فضلكم",
    "لو",
    "سمحت",
    "سمحتم",
    "شكرا",
    "رجاء",
    "خلاص",
    "عن",
    "اتصال",
    "تواصل",
    "ارسال",
    "مراسله",
    "و",
}


def _opt_words(text: Any) -> list[str]:
    """Opt-out matching form: normalised Arabic (alef/ya variants, diacritics, tatweel, case), ة -> ه,
    punctuation removed, the definite article stripped from every word («الإزالة» -> «ازاله»)."""

    norm = normalize_arabic(text).replace("ة", "ه")
    return [_canon(w) for w in _NON_WORD.sub(" ", norm).replace("_", " ").split()]


def _norm_words(text: Any) -> str:
    return " ".join(_opt_words(text))


# the word lists in the same matching form as the messages
_COMPANIONS = {w for item in _COMPANIONS for w in _opt_words(item)}
_INTERROGATIVES = {w for item in _INTERROGATIVES for w in _opt_words(item)}
_NEGATIONS = {w for item in _NEGATIONS for w in _opt_words(item)}
_DEFERRAL = {w for item in _DEFERRAL for w in _opt_words(item)}
_NEGATION_TAIL = {w for item in _NEGATION_TAIL for w in _opt_words(item)}
_ANYMORE = {(_canon(a), _canon(b)) for a, b in _ANYMORE}


def _deferred(words: list[str]) -> bool:
    """A "not now" / conditional marker («حالياً»، «بعد شهرين»، «قبل الساعة 10»); «بعد الآن» (any more)
    is not one."""

    skip: set[int] = set()
    for i in range(len(words) - 1):
        if (words[i], words[i + 1]) in _ANYMORE:
            skip |= {i, i + 1}
    return any(w in _DEFERRAL for i, w in enumerate(words) if i not in skip)


def _find(words: list[str], seq: list[str]) -> int:
    n = len(seq)
    for i in range(len(words) - n + 1):
        if words[i : i + n] == seq:
            return i
    return -1


def _negated(words: list[str], i: int) -> bool:
    if words[i : i + 1] and words[i] in _NEGATIONS:
        return False  # the phrase is itself a negation («لا تراسلوني»): «لا، لا تراسلوني» is emphasis
    return any(w in _NEGATIONS for w in words[max(0, i - 2) : i])


# Verb / pronoun suffixes (; «ون» since the corpus): «توقفوا» -> «توقف», «ازالتي» -> «ازالت»
# (-> «ازاله»), «تراسلوني» -> «تراسل». Only used to compare a message word with a *keyword*; phrases are
# matched word for word.
_SUFFIXES = ("وني", "ونا", "وكم", "ون", "وا", "ني", "نا", "كم", "ي")
_ARABIC_WORD = re.compile(r"^[ء-ي]+$")


@functools.lru_cache(maxsize=4096)
def _forms(word: str) -> frozenset[str]:
    """The word, its suffix-stripped stem when at least 3 letters remain, and that stem with a final ت read as
    the ة (ه) it was before the suffix («ازالتي» -> «ازاله»)."""

    forms = {word}
    if _ARABIC_WORD.match(word):
        for suffix in _SUFFIXES:
            if word.endswith(suffix) and len(word) - len(suffix) >= 3:
                stem = word[: -len(suffix)]
                forms.add(stem)
                if stem.endswith("ت"):
                    forms.add(stem[:-1] + "ه")
                break
    return frozenset(forms)


def _same(word: str, key_word: str) -> bool:
    return word == key_word or key_word in _forms(word)


def _find_key(words: list[str], seq: list[str]) -> int:
    """``_find`` for a keyword: each message word may carry a verb/pronoun suffix."""

    n = len(seq)
    for i in range(len(words) - n + 1):
        if all(_same(w, k) for w, k in zip(words[i : i + n], seq, strict=True)):
            return i
    return -1


# «لا/عدم + a verb of messaging» is an explicit removal request: «لا تراسلوني»،
# «لا تتصلوا بي»، «الرجاء عدم إرسال رسائل»، «عدم التواصل». After «لا» only the second person counts (a word
# starting with ت: «لا تتواصلوا»), so «أنا لا أتصل بأرقام مجهولة» is not one; after «عدم» verbal nouns count.
_MESSAGING_VERBS = ("راسل", "تواصل", "تصل", "رسل")
_MESSAGING_NOUNS = ("ارسال", "اتصال", "تواصل", "مراسل", "رسائل", "رساله")


def _negated_messaging(words: list[str]) -> int:
    for i, w in enumerate(words[:-1]):
        nxt = words[i + 1]
        forms = _forms(nxt)
        if w == "لا" and nxt.startswith("ت") and any(v in f for f in forms for v in _MESSAGING_VERBS):
            return i
        if w == "عدم" and any(v in f for f in forms for v in (*_MESSAGING_VERBS, *_MESSAGING_NOUNS)):
            return i
    return -1


@dataclass(frozen=True)
class OptOutMatch:
    """``certain``: apply automatically (blocklist); otherwise a suspected opt-out the operator confirms."""

    keyword: str
    certain: bool
    rule: str  # exact | phrase | negation | short | keyword

    def as_dict(self) -> dict[str, Any]:
        return {"keyword": self.keyword, "certain": self.certain, "rule": self.rule}


def opt_out_keywords(session: Session) -> list[str]:
    value = get_setting(session, "opt_out_keywords")
    if isinstance(value, list) and value:
        return [str(v) for v in value if str(v).strip()]
    return list(DEFAULT_OPT_OUT_KEYWORDS)


def opt_out_phrases(session: Session) -> list[str]:
    value = get_setting(session, "opt_out_phrases")
    if isinstance(value, list):
        return [str(v) for v in value if str(v).strip()]
    return list(DEFAULT_OPT_OUT_PHRASES)


def match_opt_out(
    text: str | None, keywords: Iterable[str], phrases: Iterable[str] | None = None
) -> OptOutMatch | None:
    """Classify an inbound message.

    Automatic (``certain``) only for unambiguous forms:
    * the whole message equals a keyword or an explicit phrase («توقف»، «STOP»، «لا أرغب»);
    * at most 3 words that start or end with a keyword, the other words being courtesy words or the thing to
      stop («توقف من فضلك»، «stop please»، «الرجاء الإزالة»);
    * an explicit phrase naming the messaging («أوقفوا الرسائل»، «لا أرغب بالتواصل»، «الرجاء الإزالة من
      القائمة»، «لا تراسلوني»، «ازالتي»، «توقفوا») anywhere in the message;
    * «لا/عدم» + a verb of messaging followed only by the person, the channel or courtesy words («لا ترسلوا لي
      أي رسائل»، «عدم الاتصال بي نهائياً»; rule ``negation``); with an object («لا ترسل السعر») it is only
      suspected.
    Keywords are compared after the verb/pronoun suffixes are stripped («توقفوا من فضلك» = «توقف»).
    A question, a negation just before the keyword («don't stop») or a "not now" / conditional marker
    («حالياً»، «بعد شهرين»، «قبل الساعة 10»; «بعد الآن» = any more is not one) turns any of these into a
    suspected opt-out, and so does every other keyword hit («ممكن إلغاء الاجتماع؟»، «لا أرغب حالياً،
    تواصلوا بعد شهرين»). Text, keywords and phrases are normalised the same way (letter variants,
    diacritics, tatweel, case, punctuation, the definite article). The corpus
    ``tests/fixtures/optout_corpus.tsv`` (zero false positives) is the contract.
    """

    raw = str(text or "")
    words = _opt_words(raw)
    if not words:
        return None
    question = "؟" in raw or "?" in raw or words[0] in _INTERROGATIVES
    keys = [(k, w) for k, w in ((k, _opt_words(k)) for k in keywords) if w]
    phrase_keys = [
        (p, w)
        for p, w in ((p, _opt_words(p)) for p in (DEFAULT_OPT_OUT_PHRASES if phrases is None else phrases))
        if w
    ]
    for key, kw in [*keys, *phrase_keys]:
        if words == kw:
            return OptOutMatch(key, not question, "exact")
    deferred = _deferred(words)
    for phrase, pw in phrase_keys:
        i = _find(words, pw)
        if i >= 0:
            return OptOutMatch(phrase, not (question or deferred or _negated(words, i)), "phrase")
    i = _negated_messaging(words)
    if i >= 0:
        form = " ".join(words[i : i + 2])
        # only the person, the channel or courtesy may follow: «لا ترسل السعر قبل الاجتماع» is an instruction
        plain_tail = all(w in _NEGATION_TAIL or w.isdigit() for w in words[i + 2 :])
        certain = plain_tail and not (question or deferred or _negated(words, i))
        return OptOutMatch(form, certain, "negation")
    if len(words) <= SHORT_MAX_WORDS:
        for key, kw in keys:
            n = len(kw)
            for i in (0, len(words) - n):
                if i < 0 or _find_key(words[i : i + n], kw) != 0:
                    continue
                others = words[:i] + words[i + n :]
                certain = (
                    not question and not _negated(words, i) and all(_forms(w) & _COMPANIONS for w in others)
                )
                return OptOutMatch(key, certain, "short")
    for key, kw in keys:
        if _find_key(words, kw) >= 0:
            return OptOutMatch(key, False, "keyword")
    return None


def detect_opt_out(
    text: str | None, keywords: Iterable[str], phrases: Iterable[str] | None = None
) -> str | None:
    """The keyword/phrase when ``text`` is an unambiguous opt-out (applied automatically), else None."""

    match = match_opt_out(text, keywords, phrases)
    return match.keyword if match is not None and match.certain else None


def opt_out_reason(match: OptOutMatch | None, text: str | None) -> str:
    """Blocklist reason / notification body: the matched keyword and the full message."""

    keyword = f" («{match.keyword}»)" if match is not None else ""
    return f"طلب إلغاء الاشتراك{keyword}: {(text or '').strip()}"[:2000]


def sync_lid_blocklist(session: Session, phone_jid: str | None, lid: str | None) -> int:
    """A ``@lid`` id and a phone JID of the same person: when either is on the blocklist, put the other on too
    (an opt-out received from a LID-only chat must still protect the number once it is known)."""

    if not lid or not phone_jid or lid == phone_jid or not lid.endswith("@lid"):
        return 0
    if not is_phone_jid(phone_jid):
        return 0
    e164 = e164_from_jid(phone_jid)
    rows = list(
        session.scalars(
            select(Blocklist).where(or_(Blocklist.wa_jid.in_([lid, phone_jid]), Blocklist.value_e164 == e164))
        )
    )
    if not rows:
        return 0
    source = rows[0]
    reason = ((source.reason or "") + " (نفس الشخص: معرّف LID ورقم الجوال)")[:2000]
    added = 0
    if not any(r.value_e164 == e164 or r.wa_jid == phone_jid for r in rows):
        added += blocklist_add(session, None, e164, phone_jid, reason, source.source) is not None
    if not any(r.wa_jid == lid for r in rows):
        added += blocklist_add(session, None, None, lid, reason, source.source) is not None
    if added:
        session.flush()
    return added


def apply_opt_out(
    session: Session,
    conv: Conversation,
    channel: ContactChannel | None,
    contact: Contact | None,
    *,
    reason: str,
    source: str = "opt_out_keyword",
) -> None:
    """Blocklist the number (and every phone of the contact), mark the contact and its conversations."""

    e164 = (channel.value_e164 if channel else None) or e164_from_jid(conv.wa_jid)
    reason = reason[:2000]
    blocklist_add(session, None, e164, conv.wa_jid, reason, source)
    if channel is not None and (channel.wa_jid or "").endswith("@lid") and channel.wa_jid != conv.wa_jid:
        blocklist_add(session, None, None, channel.wa_jid, reason, source)  # the channel's LID too
    now = now_utc()
    if contact is not None:
        for ch in contact.channels:
            if ch.value_e164 or ch.wa_jid:
                if ch.value_e164 != e164 or (ch.wa_jid and ch.wa_jid != conv.wa_jid):
                    blocklist_add(session, None, ch.value_e164, ch.wa_jid, reason, source)
        if contact.consent_status != "opted_out":
            contact.consent_status = "opted_out"
            contact.opted_out_at = now
            hub.publish_after_commit(
                session, "contact.opted_out", {"id": contact.id, "company_id": contact.company_id}
            )
        session.execute(
            update(Conversation)
            .where(Conversation.contact_id == contact.id)
            .values(state="opted_out", awaiting_until=None, updated_at=now)
        )
    conv.state = "opted_out"
    conv.awaiting_until = None


# --------------------------------------------------------------------------------------------------------
# Output helpers
# --------------------------------------------------------------------------------------------------------
def message_dict(m: Message) -> dict[str, Any]:
    raw = m.raw_json or {}
    return {
        "id": m.id,
        "conversation_id": m.conversation_id,
        "direction": m.direction,
        "wa_message_id": m.wa_message_id,
        "body": m.body,
        "media_path": m.media_path,
        "media_mime": m.media_mime,
        "media_kind": (raw.get("media") or {}).get("kind") if isinstance(raw.get("media"), dict) else None,
        "status": m.status,
        "status_at": m.status_at,
        "error": m.error,
        "template_id": m.template_id,
        "template_variant_id": m.template_variant_id,
        "campaign_id": m.campaign_id,
        "sequence_step_id": m.sequence_step_id,
        "sent_by_user_id": m.sent_by_user_id,
        "occurred_at": m.occurred_at,
        "quoted_wa_message_id": raw.get("quoted_wa_message_id"),
        "unknown_delivery": bool(raw.get("unknown_delivery")),
        "reactions": raw.get("reactions") or [],
        "push_name": raw.get("push_name"),
        "media_url": f"/api/messages/{m.id}/media" if m.media_path else None,
        "transcript": raw.get("transcript") if isinstance(raw.get("transcript"), str) else None,
        "transcript_error": raw.get("transcript_error"),
    }
