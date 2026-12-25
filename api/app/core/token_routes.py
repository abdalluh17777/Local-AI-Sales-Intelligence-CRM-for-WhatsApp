"""Which API token may call which route: one declarative table, complete over the
OpenAPI document. Every ``/api`` route has exactly one decision:

* ``NEVER``  — people only: sessions, shifts, notifications, token / webhook / e-mail settings, the
  WebSocket, and what a leaked website key must never do: WhatsApp pairing (QR, connect, pair, logout,
  disconnect), sending a WhatsApp message or an e-mail, exports, the memory bundle and memory questions,
  backups, settings changes, every AI generation route, voice transcription, launching / resuming a campaign
  or «أرسل التالي الآن», and the review of website requests.
* ``INTAKE`` — the website form: ``POST /api/intake/lead`` and ``GET /api/health``.
* ``READ``   — every other GET.
* ``WRITE``  — every other write.

Scopes: ``intake`` -> INTAKE routes; ``read`` -> READ routes and GET INTAKE routes; ``write`` -> READ, WRITE
and INTAKE routes. A path that matches no row is refused (fail closed). ``tests/test_token_scopes.py`` fails
when a route of the OpenAPI document has no row here (or a row names a route that no longer exists): a new
route needs a decision before it ships. HEAD and OPTIONS follow the GET row of the path.
"""

from __future__ import annotations

import re
from functools import lru_cache

NEVER = "never"
INTAKE = "intake"
READ = "read"
WRITE = "write"

# "METHOD /path/{template}" -> decision. Kept sorted by path.
TOKEN_ROUTES: dict[str, str] = {
    "GET /api/activities": READ,
    "POST /api/activities": WRITE,
    "POST /api/ai/call-notes": NEVER,
    "GET /api/ai/digest": NEVER,
    "POST /api/ai/extract-contacts": NEVER,
    "POST /api/ai/hook": NEVER,
    "GET /api/ai/jobs": READ,
    "GET /api/ai/jobs/{job_id}": READ,
    "POST /api/ai/objection": NEVER,
    "POST /api/ai/opening-drafts": NEVER,
    "POST /api/ai/proofread": NEVER,
    "POST /api/ai/shift-summary": NEVER,
    "GET /api/ai/status": READ,
    "GET /api/ai/suggestions": READ,
    "GET /api/ai/suggestions/{suggestion_id}": READ,
    "POST /api/ai/suggestions/{suggestion_id}/accept": WRITE,
    "POST /api/ai/suggestions/{suggestion_id}/reject": WRITE,
    "POST /api/ai/template-variants": NEVER,
    "POST /api/ai/thread-summary": NEVER,
    "POST /api/ai/triage": NEVER,
    "GET /api/attachments": READ,
    "POST /api/attachments": WRITE,
    "DELETE /api/attachments/{attachment_id}": WRITE,
    "GET /api/attachments/{attachment_id}": READ,
    "GET /api/attachments/{attachment_id}/download": READ,
    "GET /api/audit": READ,
    "POST /api/auth/bootstrap": NEVER,
    "POST /api/auth/login": NEVER,
    "POST /api/auth/logout": NEVER,
    "GET /api/auth/me": NEVER,
    "GET /api/auth/status": NEVER,
    "GET /api/backups": NEVER,
    "POST /api/backups": NEVER,
    "GET /api/backups/{name}/download": NEVER,
    "POST /api/backups/{name}/restore": NEVER,
    "GET /api/blocklist": READ,
    "POST /api/blocklist": WRITE,
    "DELETE /api/blocklist/{entry_id}": WRITE,
    "GET /api/campaigns": READ,
    "POST /api/campaigns": WRITE,
    "DELETE /api/campaigns/{campaign_id}": WRITE,
    "GET /api/campaigns/{campaign_id}": READ,
    "PATCH /api/campaigns/{campaign_id}": WRITE,
    "POST /api/campaigns/{campaign_id}/abort": WRITE,
    "POST /api/campaigns/{campaign_id}/approve-all-green": WRITE,
    "POST /api/campaigns/{campaign_id}/audience": WRITE,
    "POST /api/campaigns/{campaign_id}/launch": NEVER,
    "GET /api/campaigns/{campaign_id}/monitor": READ,
    "POST /api/campaigns/{campaign_id}/pause": WRITE,
    "POST /api/campaigns/{campaign_id}/plan": WRITE,
    "GET /api/campaigns/{campaign_id}/recipients": READ,
    "PATCH /api/campaigns/{campaign_id}/recipients/{recipient_id}": WRITE,
    "POST /api/campaigns/{campaign_id}/render": WRITE,
    "POST /api/campaigns/{campaign_id}/rerun-excluded": WRITE,
    "GET /api/campaigns/{campaign_id}/results": READ,
    "POST /api/campaigns/{campaign_id}/resume": NEVER,
    "POST /api/campaigns/{campaign_id}/send-next-now": NEVER,
    "GET /api/companies": READ,
    "POST /api/companies": WRITE,
    # a read in a body (no URL length cap); read tokens stay GET-only, like the template preview
    "POST /api/companies/brief": WRITE,
    "POST /api/companies/bulk": WRITE,
    "GET /api/companies/duplicates": READ,
    "GET /api/companies/facets": READ,
    "POST /api/companies/merge": WRITE,
    "DELETE /api/companies/{company_id}": WRITE,
    "GET /api/companies/{company_id}": READ,
    "PATCH /api/companies/{company_id}": WRITE,
    "POST /api/companies/{company_id}/archive": WRITE,
    "POST /api/companies/{company_id}/intake/dismiss": NEVER,
    "POST /api/companies/{company_id}/intake/merge": NEVER,
    "GET /api/companies/{company_id}/memory": READ,
    "POST /api/companies/{company_id}/memory": WRITE,
    "POST /api/companies/{company_id}/unarchive": WRITE,
    "GET /api/companies/{entity_id}/custom-values": READ,
    "PUT /api/companies/{entity_id}/custom-values": WRITE,
    "GET /api/contacts": READ,
    "POST /api/contacts": WRITE,
    "DELETE /api/contacts/{contact_id}": WRITE,
    "GET /api/contacts/{contact_id}": READ,
    "PATCH /api/contacts/{contact_id}": WRITE,
    "POST /api/contacts/{contact_id}/channels": WRITE,
    "DELETE /api/contacts/{contact_id}/channels/{channel_id}": WRITE,
    "PATCH /api/contacts/{contact_id}/channels/{channel_id}": WRITE,
    "POST /api/contacts/{contact_id}/channels/{channel_id}/verify": WRITE,
    "POST /api/contacts/{contact_id}/opt-out": WRITE,
    "GET /api/contacts/{entity_id}/custom-values": READ,
    "PUT /api/contacts/{entity_id}/custom-values": WRITE,
    "GET /api/conversations": READ,
    "GET /api/conversations/unknown": READ,
    "DELETE /api/conversations/{conversation_id}": WRITE,
    "GET /api/conversations/{conversation_id}": READ,
    "POST /api/conversations/{conversation_id}/assign": WRITE,
    "POST /api/conversations/{conversation_id}/attach": WRITE,
    "POST /api/conversations/{conversation_id}/messages": NEVER,
    "POST /api/conversations/{conversation_id}/opt-out": WRITE,
    "POST /api/conversations/{conversation_id}/read": WRITE,
    "POST /api/conversations/{conversation_id}/release-hold": WRITE,
    "POST /api/conversations/{conversation_id}/state": WRITE,
    "GET /api/custom-fields": READ,
    "POST /api/custom-fields": WRITE,
    "DELETE /api/custom-fields/{field_id}": WRITE,
    "PATCH /api/custom-fields/{field_id}": WRITE,
    "GET /api/deals": READ,
    "POST /api/deals": WRITE,
    "GET /api/deals/board": READ,
    "GET /api/deals/forecast": READ,
    "DELETE /api/deals/{deal_id}": WRITE,
    "GET /api/deals/{deal_id}": READ,
    "PATCH /api/deals/{deal_id}": WRITE,
    "POST /api/deals/{deal_id}/lost": WRITE,
    "POST /api/deals/{deal_id}/move": WRITE,
    "POST /api/deals/{deal_id}/won": WRITE,
    "GET /api/deals/{entity_id}/custom-values": READ,
    "PUT /api/deals/{entity_id}/custom-values": WRITE,
    "POST /api/email/draft": NEVER,
    "GET /api/email/mailto": READ,
    "POST /api/email/send": NEVER,
    "DELETE /api/email/settings": NEVER,
    "GET /api/email/settings": NEVER,
    "PUT /api/email/settings": NEVER,
    "POST /api/email/test": NEVER,
    "GET /api/enrollments": READ,
    "POST /api/enrollments/{enrollment_id}/stop": WRITE,
    "GET /api/exports/companies.csv": NEVER,
    "GET /api/exports/companies.xlsx": NEVER,
    "GET /api/exports/contacts.xlsx": NEVER,
    "GET /api/health": INTAKE,
    "GET /api/imports": READ,
    "POST /api/imports/upload": WRITE,
    "GET /api/imports/{import_id}": READ,
    "GET /api/imports/{import_id}/analysis": READ,
    "POST /api/imports/{import_id}/commit": WRITE,
    "POST /api/imports/{import_id}/preview": WRITE,
    "POST /api/intake/lead": INTAKE,
    "GET /api/memory": READ,
    "POST /api/memory": WRITE,
    "POST /api/memory/ask": NEVER,
    "GET /api/memory/bundle": NEVER,
    "POST /api/memory/reload": WRITE,
    "DELETE /api/memory/{doc_id}": WRITE,
    "GET /api/memory/{doc_id}": READ,
    "PATCH /api/memory/{doc_id}": WRITE,
    "GET /api/messages/{message_id}/media": READ,
    "GET /api/notes": READ,
    "POST /api/notes": WRITE,
    "DELETE /api/notes/{note_id}": WRITE,
    "GET /api/notes/{note_id}": READ,
    "PATCH /api/notes/{note_id}": WRITE,
    "GET /api/notifications": NEVER,
    "POST /api/notifications/read-all": NEVER,
    "POST /api/notifications/{notification_id}/read": NEVER,
    "GET /api/pipelines": READ,
    "POST /api/pipelines": WRITE,
    "DELETE /api/pipelines/{pipeline_id}": WRITE,
    "GET /api/pipelines/{pipeline_id}": READ,
    "PATCH /api/pipelines/{pipeline_id}": WRITE,
    "POST /api/pipelines/{pipeline_id}/stages": WRITE,
    "POST /api/pipelines/{pipeline_id}/stages/reorder": WRITE,
    "DELETE /api/pipelines/{pipeline_id}/stages/{stage_id}": WRITE,
    "PATCH /api/pipelines/{pipeline_id}/stages/{stage_id}": WRITE,
    "GET /api/products": READ,
    "GET /api/quotes": READ,
    "POST /api/quotes": WRITE,
    "GET /api/quotes/{quote_id}": READ,
    "PATCH /api/quotes/{quote_id}": WRITE,
    "GET /api/quotes/{quote_id}/html": READ,
    "POST /api/quotes/{quote_id}/pdf": WRITE,
    "POST /api/quotes/{quote_id}/status": WRITE,
    "GET /api/reports/activity": READ,
    "GET /api/reports/campaigns": READ,
    "GET /api/reports/funnel": READ,
    "GET /api/reports/overview": READ,
    "GET /api/reports/pipeline": READ,
    "GET /api/reports/reply-heatmap": READ,
    "GET /api/reports/response-times": READ,
    "GET /api/reports/templates": READ,
    "GET /api/search": READ,
    "GET /api/sequences": READ,
    "POST /api/sequences": WRITE,
    "DELETE /api/sequences/{sequence_id}": WRITE,
    "GET /api/sequences/{sequence_id}": READ,
    "PATCH /api/sequences/{sequence_id}": WRITE,
    "POST /api/sequences/{sequence_id}/enroll": WRITE,
    "GET /api/settings": READ,
    "PUT /api/settings/{key}": NEVER,
    "GET /api/shifts": NEVER,
    "GET /api/shifts/current": NEVER,
    "POST /api/shifts/start": NEVER,
    "POST /api/shifts/{shift_id}/end": NEVER,
    "GET /api/tags": READ,
    "POST /api/tags": WRITE,
    "POST /api/tags/assign": WRITE,
    "POST /api/tags/unassign": WRITE,
    "DELETE /api/tags/{tag_id}": WRITE,
    "PATCH /api/tags/{tag_id}": WRITE,
    "GET /api/tasks": READ,
    "POST /api/tasks": WRITE,
    "GET /api/tasks/calendar": READ,
    "GET /api/tasks/calendar.ics": READ,
    "DELETE /api/tasks/{task_id}": WRITE,
    "GET /api/tasks/{task_id}": READ,
    "PATCH /api/tasks/{task_id}": WRITE,
    "POST /api/tasks/{task_id}/assign": WRITE,
    "POST /api/tasks/{task_id}/complete": WRITE,
    "POST /api/tasks/{task_id}/reopen": WRITE,
    "POST /api/tasks/{task_id}/snooze": WRITE,
    "GET /api/templates": READ,
    "POST /api/templates": WRITE,
    "POST /api/templates/validate": WRITE,
    "DELETE /api/templates/{template_id}": WRITE,
    "GET /api/templates/{template_id}": READ,
    "PATCH /api/templates/{template_id}": WRITE,
    "POST /api/templates/{template_id}/preview": WRITE,
    "POST /api/templates/{template_id}/variants": WRITE,
    "DELETE /api/templates/{template_id}/variants/{variant_id}": WRITE,
    "PATCH /api/templates/{template_id}/variants/{variant_id}": WRITE,
    "GET /api/today": READ,
    "GET /api/today/badges": READ,
    "GET /api/today/inbox": READ,
    "GET /api/tokens": NEVER,
    "POST /api/tokens": NEVER,
    "DELETE /api/tokens/{token_id}": NEVER,
    "PATCH /api/tokens/{token_id}": NEVER,
    "GET /api/users": READ,
    "POST /api/users": WRITE,
    "PATCH /api/users/{user_id}": WRITE,
    "GET /api/views": READ,
    "POST /api/views": WRITE,
    "DELETE /api/views/{view_id}": WRITE,
    "GET /api/views/{view_id}": READ,
    "PATCH /api/views/{view_id}": WRITE,
    "POST /api/voice/memo": NEVER,
    "GET /api/voice/status": READ,
    "POST /api/voice/transcribe": NEVER,
    "GET /api/wa/accounts": READ,
    "POST /api/wa/accounts": WRITE,
    "DELETE /api/wa/accounts/{account_id}": WRITE,
    "GET /api/wa/accounts/{account_id}": READ,
    "PATCH /api/wa/accounts/{account_id}": WRITE,
    "POST /api/wa/accounts/{account_id}/connect": NEVER,
    "POST /api/wa/accounts/{account_id}/disconnect": NEVER,
    "POST /api/wa/accounts/{account_id}/logout": NEVER,
    "POST /api/wa/accounts/{account_id}/pair": NEVER,
    "GET /api/wa/accounts/{account_id}/qr": NEVER,
    "GET /api/wa/accounts/{account_id}/status": READ,
    "POST /api/wa/check": WRITE,
    "GET /api/webhooks": NEVER,
    "POST /api/webhooks": NEVER,
    "GET /api/webhooks/events": NEVER,
    "DELETE /api/webhooks/{webhook_id}": NEVER,
    "GET /api/webhooks/{webhook_id}": NEVER,
    "PATCH /api/webhooks/{webhook_id}": NEVER,
    "GET /api/webhooks/{webhook_id}/deliveries": NEVER,
    "POST /api/webhooks/{webhook_id}/test": NEVER,
    # not in the OpenAPI document (a WebSocket): people only
    "GET /api/ws": NEVER,
}

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


@lru_cache(maxsize=1)
def _compiled() -> dict[str, list[tuple[tuple[int, int], re.Pattern[str], str]]]:
    """Per method: (specificity, regex, decision), most specific first (fewer parameters, longer template)."""

    out: dict[str, list[tuple[tuple[int, int], re.Pattern[str], str]]] = {}
    for key, decision in TOKEN_ROUTES.items():
        method, template = key.split(" ", 1)
        params = template.count("{")
        pattern = re.compile("^" + re.sub(r"\\\{[^}]+\\\}", "[^/]+", re.escape(template)) + "$")
        out.setdefault(method, []).append(((params, -len(template)), pattern, decision))
    for rows in out.values():
        rows.sort(key=lambda r: r[0])
    return out


def decision_for(method: str, path: str) -> str:
    """The table's decision for a request (``NEVER`` for an unknown route: fail closed)."""

    method = "GET" if method.upper() in READ_METHODS else method.upper()
    path = path.rstrip("/") or path
    for _, pattern, decision in _compiled().get(method, []):
        if pattern.match(path):
            return decision
    return NEVER


def allowed(decision: str, method: str, scopes: tuple[str, ...]) -> bool:
    if decision == NEVER:
        return False
    if "write" in scopes:
        return True
    if decision == INTAKE:
        return "intake" in scopes or ("read" in scopes and method.upper() in READ_METHODS)
    if decision == READ:
        return "read" in scopes
    return False
