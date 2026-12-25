"""Enumerations stored as plain strings (validated in schemas, never as DB enums)."""

from __future__ import annotations

from enum import StrEnum


class Role(StrEnum):
    admin = "admin"
    operator = "operator"


class EntityType(StrEnum):
    company = "company"
    contact = "contact"
    deal = "deal"


class ViewEntityType(StrEnum):
    company = "company"
    contact = "contact"
    deal = "deal"
    task = "task"
    conversation = "conversation"
    campaign = "campaign"


class LifecycleStage(StrEnum):
    lead = "lead"
    contacted = "contacted"
    qualified = "qualified"
    opportunity = "opportunity"
    customer = "customer"
    lost = "lost"
    excluded = "excluded"


class AuditClass(StrEnum):
    A1 = "A1"
    A2 = "A2"
    B = "B"
    C = "C"
    E = "E"
    X = "X"


class ConsentStatus(StrEnum):
    unknown = "unknown"
    implied_b2b = "implied_b2b"
    opted_out = "opted_out"


class ChannelKind(StrEnum):
    mobile = "mobile"
    landline = "landline"
    unified920 = "unified920"
    email = "email"
    linkedin = "linkedin"


PHONE_CHANNEL_KINDS = frozenset({ChannelKind.mobile, ChannelKind.landline, ChannelKind.unified920})


class CustomFieldType(StrEnum):
    text = "text"
    number = "number"
    date = "date"
    select = "select"
    multiselect = "multiselect"
    bool = "bool"
    url = "url"


class DealPlan(StrEnum):
    basic = "basic"
    professional = "professional"
    enterprise = "enterprise"
    trial = "trial"


class ActivityKind(StrEnum):
    wa_message = "wa_message"
    call = "call"
    email = "email"
    meeting = "meeting"
    note = "note"
    task_done = "task_done"
    stage_change = "stage_change"
    field_change = "field_change"
    campaign_send = "campaign_send"
    ai_suggestion_applied = "ai_suggestion_applied"
    import_ = "import"


class TaskStatus(StrEnum):
    open = "open"
    done = "done"
    cancelled = "cancelled"


class TaskPriority(StrEnum):
    high = "high"
    medium = "medium"
    low = "low"


class TaskKind(StrEnum):
    call = "call"
    followup = "followup"
    demo = "demo"
    send = "send"
    other = "other"


class QuoteStatus(StrEnum):
    draft = "draft"
    sent = "sent"
    accepted = "accepted"
    rejected = "rejected"


class WaAccountStatus(StrEnum):
    disconnected = "disconnected"
    qr = "qr"
    connecting = "connecting"
    connected = "connected"
    logged_out = "logged_out"


class ConversationState(StrEnum):
    new = "new"
    awaiting_reply = "awaiting_reply"
    replied = "replied"
    engaged = "engaged"
    closed = "closed"
    opted_out = "opted_out"


class MessageDirection(StrEnum):
    inbound = "inbound"
    outbound = "outbound"


class MessageStatus(StrEnum):
    queued = "queued"
    sent = "sent"
    delivered = "delivered"
    read = "read"
    played = "played"
    failed = "failed"


class BlocklistSource(StrEnum):
    opt_out_keyword = "opt_out_keyword"
    manual = "manual"
    bounce = "bounce"


class TemplatePurpose(StrEnum):
    opening = "opening"
    followup = "followup"
    value = "value"
    breakup = "breakup"
    reply = "reply"
    quick = "quick"


class CampaignStatus(StrEnum):
    draft = "draft"
    review = "review"
    scheduled = "scheduled"
    running = "running"
    paused = "paused"
    completed = "completed"
    aborted = "aborted"


class PersonalizationMode(StrEnum):
    variables = "variables"
    variables_ai_hook = "variables+ai_hook"
    ai_full_draft = "ai_full_draft"


class ApprovalMode(StrEnum):
    review_all = "review_all"
    review_flagged = "review_flagged"


class RecipientStatus(StrEnum):
    pending = "pending"
    approved = "approved"
    excluded = "excluded"
    scheduled = "scheduled"
    sent = "sent"
    delivered = "delivered"
    read = "read"
    replied = "replied"
    failed = "failed"
    skipped = "skipped"
    opted_out = "opted_out"


class ScheduledSendStatus(StrEnum):
    pending = "pending"
    locked = "locked"
    sent = "sent"
    failed = "failed"
    cancelled = "cancelled"


class DelayRule(StrEnum):
    days_after_send = "days_after_send"
    days_after_read = "days_after_read"


class EnrollmentState(StrEnum):
    active = "active"
    paused = "paused"
    stopped_reply = "stopped_reply"
    completed = "completed"
    stopped_manual = "stopped_manual"


class MemoryKind(StrEnum):
    product = "product"
    style = "style"
    faq = "faq"
    objection = "objection"
    playbook = "playbook"
    company_note = "company_note"


class AiJobStatus(StrEnum):
    queued = "queued"
    running = "running"
    done = "done"
    failed = "failed"


class SuggestionKind(StrEnum):
    reply = "reply"
    opening = "opening"
    proofread = "proofread"
    contact = "contact"
    update = "update"
    summary = "summary"
    variant = "variant"


class SuggestionDecision(StrEnum):
    pending = "pending"
    accepted = "accepted"
    edited = "edited"
    rejected = "rejected"
