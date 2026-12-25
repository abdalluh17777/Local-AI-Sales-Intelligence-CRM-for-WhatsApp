"""SQLAlchemy models for every table in SPEC section 4 (importing this package registers them all)."""

from app.db.base import Base
from app.models.ai import AiJob, AiSuggestion, MemoryDocument
from app.models.campaigns import (
    Campaign,
    CampaignRecipient,
    Enrollment,
    ScheduledSend,
    Sequence,
    SequenceStep,
    Template,
    TemplateVariant,
)
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.customization import CustomField, CustomFieldValue, EntityTag, SavedView, Tag
from app.models.deals import Deal, Pipeline, PipelineStage, Product, Quote
from app.models.identity import Shift, User, UserSession
from app.models.integrations import ApiToken, OutboundWebhook, WebhookDelivery
from app.models.system import AuditLog, Import, Notification, Setting
from app.models.timeline import Activity, Attachment, Note, Task
from app.models.whatsapp import Blocklist, Conversation, Message, WaAccount

__all__ = [
    "Activity",
    "AiJob",
    "AiSuggestion",
    "ApiToken",
    "Attachment",
    "AuditLog",
    "Base",
    "Blocklist",
    "Campaign",
    "CampaignRecipient",
    "Company",
    "Contact",
    "ContactChannel",
    "Conversation",
    "CustomField",
    "CustomFieldValue",
    "Deal",
    "Enrollment",
    "EntityTag",
    "Import",
    "MemoryDocument",
    "Message",
    "Note",
    "OutboundWebhook",
    "Notification",
    "Pipeline",
    "PipelineStage",
    "Product",
    "Quote",
    "SavedView",
    "ScheduledSend",
    "Sequence",
    "SequenceStep",
    "Setting",
    "Shift",
    "Tag",
    "Task",
    "Template",
    "TemplateVariant",
    "User",
    "UserSession",
    "WaAccount",
    "WebhookDelivery",
]
