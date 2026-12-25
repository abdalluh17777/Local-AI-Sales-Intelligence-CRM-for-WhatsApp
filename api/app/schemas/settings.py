"""Validated shapes of the built-in settings (SPEC section 11 defaults)."""

from __future__ import annotations

from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.time import parse_hhmm


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BusinessHours(_Strict):
    days: list[int] = Field(default=[0, 1, 2, 3, 4], description="0 = Sunday ... 6 = Saturday")
    start: str = "09:30"
    end: str = "16:30"
    timezone: str = "Asia/Riyadh"

    @field_validator("days")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if not v or any(d < 0 or d > 6 for d in v):
            raise ValueError("days must be a non-empty list of 0..6 (0 = Sunday)")
        return sorted(set(v))

    @field_validator("start", "end")
    @classmethod
    def _hhmm(cls, v: str) -> str:
        t = parse_hhmm(v)
        return f"{t.hour:02d}:{t.minute:02d}"

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError(f"unknown timezone {v!r}") from exc
        return v

    @model_validator(mode="after")
    def _order(self) -> BusinessHours:
        if parse_hhmm(self.end) <= parse_hhmm(self.start):
            raise ValueError("end must be after start")
        return self


class WarmupStep(_Strict):
    days: int = Field(ge=1, le=365)
    cap: int = Field(ge=1, le=10000)


class SendingPolicy(_Strict):
    warmup: list[WarmupStep] = Field(
        default_factory=lambda: [WarmupStep(days=7, cap=15), WarmupStep(days=7, cap=30)]
    )
    steady_cap: int = Field(default=50, ge=1, le=10000)
    min_gap_seconds: int = Field(default=90, ge=0, le=86400)
    jitter_pct: int = Field(default=40, ge=0, le=100)
    typing_min_s: int = Field(default=3, ge=0, le=60)
    typing_max_s: int = Field(default=8, ge=0, le=120)
    no_links_first: bool = True
    dedupe_days: int = Field(default=14, ge=0, le=3650)
    followup_after_read_days: int = Field(default=3, ge=0, le=365)
    followup_after_send_days: int = Field(default=5, ge=0, le=365)
    consecutive_failures_pause: int = Field(default=3, ge=1, le=100)
    kill_switch: bool = False

    @model_validator(mode="after")
    def _typing(self) -> SendingPolicy:
        if self.typing_max_s < self.typing_min_s:
            raise ValueError("typing_max_s must be >= typing_min_s")
        return self


DEFAULT_OPT_OUT_KEYWORDS = ["توقف", "لا أرغب", "إلغاء", "ازالة", "إزالة", "stop", "unsubscribe"]
# Conjugated and negated-imperative removal requests.
OPT_OUT_PHRASES_R2 = [
    "لا تراسلوني",
    "لا تراسلونا",
    "عدم إرسال رسائل",
    "عدم إرسال أي رسائل",
    "عدم التواصل",
    "لا تتصلوا",
    "لا تتصل بي",
    "لا تتواصلوا",
    "ازالتي",
    "إزالتي",
    "احذفوني",
    "توقفوا",
    "أوقفوا التواصل",
    "لا أريد أي تواصل",
]
# Explicit "stop messaging me" phrases (a messaging object is named): matched anywhere in a message and
# applied automatically unless the message is a question, negated or deferred ("not now"). See app.wa.service.
DEFAULT_OPT_OUT_PHRASES = [
    "أوقفوا الرسائل",
    "أوقف الرسائل",
    "لا أرغب بالتواصل",
    "لا أرغب في التواصل",
    "لا أريد رسائل",
    "إزالة من القائمة",
    "الإزالة من القائمة",
    "إلغاء الاشتراك",
    "احذفوا رقمي",
    "إزالة رقمي",
    "unsubscribe",
    "remove me",
    "stop messaging",
    *OPT_OUT_PHRASES_R2,
]
# Phrases added to the default after a release: merged once into an installed ``opt_out_phrases`` setting at
# startup (``app.services.settings.upgrade_defaults``), so an existing database gets them too.
OPT_OUT_PHRASE_UPGRADES: dict[str, list[str]] = {
    "fix1": ["إزالة رقمي"],
    "fix2": OPT_OUT_PHRASES_R2,
}


# Claim words of the unsupported-claim check: a customer-facing AI text containing one of them must
# be backed by the memory the model read, otherwise it is retried once and then not offered.
DEFAULT_CLAIM_WORDS = (
    "معتمد",
    "معتمدة",
    "مرخص",
    "الهيئة",
    "ضمان",
    "مجاني",
    "مجانًا",
    "خصم",
    "شهادة",
    "ISO",
    "متوافق مع",
    "مسجل لدى",
)


class AiSettings(_Strict):
    model: str = Field(default="crm-assistant", min_length=1, max_length=100)
    temperature_drafts: float = Field(default=0.7, ge=0, le=2)
    temperature_structured: float = Field(default=0.2, ge=0, le=2)
    think_on_triage: bool = False
    enabled: bool = True
    # load the model on the GPU at startup and keep it loaded while the CRM runs (app.ai.keeper)
    keep_loaded: bool = True
    claim_words: list[str] = Field(default_factory=lambda: list(DEFAULT_CLAIM_WORDS), max_length=100)

    @field_validator("claim_words")
    @classmethod
    def _claims(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for w in v:
            w = str(w).strip()
            if w and len(w) <= 60 and w not in out:
                out.append(w)
        return out


class BackupSettings(_Strict):
    nightly_at: str = "02:00"
    keep: int = Field(default=30, ge=1, le=3650)
    mirror_path: str = ""
    # gateway\auth (the WhatsApp session keys) stays in the local zips (needed for a restore without a new QR)
    # but is left out of the mirror copy unless this is true.
    mirror_include_auth: bool = False

    @field_validator("nightly_at")
    @classmethod
    def _hhmm(cls, v: str) -> str:
        t = parse_hhmm(v)
        return f"{t.hour:02d}:{t.minute:02d}"


class Brand(_Strict):
    company: str = Field(default="معمار", max_length=200)
    sender_name: str = Field(default="", max_length=200)
    signature: str = Field(default="", max_length=2000)


class SettingValueIn(BaseModel):
    value: Any


def _string_list(value: Any, name: str, *, allow_empty: bool = False) -> list[str]:
    if not isinstance(value, list) or (not value and not allow_empty):
        raise ValueError(f"{name} must be a non-empty list of strings")
    out: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise ValueError(f"{name} must contain non-empty strings")
        word = " ".join(item.split())
        if word not in out:
            out.append(word)
    return out


def validate_keywords(value: Any) -> list[str]:
    return _string_list(value, "opt_out_keywords")


def validate_phrases(value: Any) -> list[str]:
    return _string_list(value, "opt_out_phrases", allow_empty=True)


def validate_bool(value: Any) -> bool:
    if not isinstance(value, bool):
        raise ValueError("value must be true or false")
    return value
