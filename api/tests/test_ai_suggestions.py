"""accepting and rejecting AI suggestions (stage, follow-up task, new contact, opt-out, reply texts)."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import func, select

from app.core.time import now_utc
from app.db.session import SessionLocal
from app.models.ai import AiSuggestion
from app.models.contacts import Contact, ContactChannel
from app.models.system import AuditLog
from app.models.timeline import Activity, Task
from app.models.whatsapp import Blocklist, Conversation, Message
from tests.conftest import err
from tests.fixtures.fake_ollama import (  # noqa: F401
    REDIRECT_THREAD,
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    create_company,
    create_contact,
    create_conversation,
    fake,
    fake_ollama_server,
)


def triage(client, thread=REDIRECT_THREAD, **contact_kw: Any) -> tuple[dict, dict, dict]:  # noqa: ANN001
    company = create_company(client)
    contact = create_contact(client, company["id"], **contact_kw)
    conv_id, _ = create_conversation(company["id"], contact["id"], thread)
    r = client.post("/api/ai/triage", json={"conversation_id": conv_id})
    assert r.status_code == 200, r.text
    by_kind: dict[str, Any] = {}
    for s in r.json()["suggestions"]:
        by_kind.setdefault(s["kind"], []).append(s)
    return company, contact, {"conversation_id": conv_id, **by_kind}


def test_accept_update_applies_stage_tasks_and_contact(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company, contact, sugg = triage(ai_admin)
    update = sugg["update"][0]
    r = ai_admin.post(f"/api/ai/suggestions/{update['id']}/accept", json={})
    assert r.status_code == 200, r.text
    body = r.json()
    applied = body["applied"]
    assert applied["lifecycle_stage"] == {"from": "lead", "to": "contacted"}
    assert applied["contact"]["status"] == "created" and applied["contact"]["name"] == "خالد"
    assert len(applied["tasks"]) == 1 and "followup_task" in applied
    assert body["suggestion"]["decision"] == "accepted" and body["suggestion"]["decided_by"]
    assert body["messages_ar"]
    assert ai_admin.get(f"/api/companies/{company['id']}").json()["lifecycle_stage"] == "contacted"
    with SessionLocal() as s:
        follow = s.get(Task, applied["followup_task"]["id"])
        assert follow.kind == "followup" and follow.status == "open" and follow.company_id == company["id"]
        assert follow.assignee_user_id == body["suggestion"]["decided_by"]
        due = follow.due_at - now_utc()
        assert timedelta(days=1, hours=23) < due <= timedelta(days=2)
        new = s.get(Contact, applied["contact"]["contact_id"])
        assert new.company_id == company["id"] and new.role == "مدير المشاريع"
        chan = s.scalars(select(ContactChannel).where(ContactChannel.contact_id == new.id)).one()
        assert chan.value_e164 == "+966551234567" and chan.kind == "mobile" and chan.source == "ai_suggestion"
        sibling = s.get(AiSuggestion, sugg["contact"][0]["id"])
        assert sibling.decision == "accepted"
        act = s.scalars(select(Activity).where(Activity.ref_id == update["id"])).one()
        assert act.kind == "ai_suggestion_applied" and act.company_id == company["id"]
        assert (
            s.scalar(select(func.count(AuditLog.id)).where(AuditLog.action == "ai_suggestion.accepted")) == 1
        )


def test_accept_update_with_partial_apply(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company, _, sugg = triage(ai_admin)
    update = sugg["update"][0]
    body = {
        "apply": {
            "lifecycle_stage": "qualified",
            "next_followup_days": 5,
            "tasks": False,
            "new_contact": False,
        }
    }
    r = ai_admin.post(f"/api/ai/suggestions/{update['id']}/accept", json=body)
    assert r.status_code == 200, r.text
    applied = r.json()["applied"]
    assert (
        applied["lifecycle_stage"]["to"] == "qualified"
        and "tasks" not in applied
        and "contact" not in applied
    )
    with SessionLocal() as s:
        task = s.get(Task, applied["followup_task"]["id"])
        assert timedelta(days=4, hours=23) < task.due_at - now_utc() <= timedelta(days=5)
        assert s.scalar(select(func.count(Contact.id))) == 1


def test_accept_contact_with_existing_number_attaches(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    other = create_contact(ai_admin, company["id"], name="خالد القحطاني", phone="0551234567")
    contact = create_contact(ai_admin, company["id"])
    conv_id, _ = create_conversation(company["id"], contact["id"], REDIRECT_THREAD)
    suggestions = ai_admin.post("/api/ai/triage", json={"conversation_id": conv_id}).json()["suggestions"]
    card = next(s for s in suggestions if s["kind"] == "contact")
    assert card["payload"]["existing"][0]["contact_id"] == other["id"]
    r = ai_admin.post(f"/api/ai/suggestions/{card['id']}/accept", json={})
    assert r.status_code == 200, r.text
    contact_applied = r.json()["applied"]["contact"]
    assert contact_applied["status"] == "existing" and contact_applied["contact_id"] == other["id"]
    assert "مسجل مسبقًا" in " ".join(r.json()["messages_ar"])
    with SessionLocal() as s:
        assert s.scalar(select(func.count(Contact.id))) == 2


def test_accept_opt_out_blocklists_and_records_consent(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    thread = [
        ("outbound", "السلام عليكم، معك عبدالله من فريق معمار."),
        ("inbound", "توقف لا ترسل لي مرة ثانية"),
    ]
    _, contact, sugg = triage(ai_admin, thread=thread)
    update = sugg["update"][0]
    assert update["payload"]["opt_out"] is True and update["payload"]["intent"] == "opt_out"
    r = ai_admin.post(f"/api/ai/suggestions/{update['id']}/accept", json={"apply": {"opt_out": True}})
    assert r.status_code == 200, r.text
    assert r.json()["applied"]["opt_out"]["contact_id"] == contact["id"]
    with SessionLocal() as s:
        c = s.get(Contact, contact["id"])
        assert c.consent_status == "opted_out" and c.opted_out_at is not None
        values = {b.value_e164 for b in s.scalars(select(Blocklist))}
        jids = {b.wa_jid for b in s.scalars(select(Blocklist))}
        assert "+966559876543" in values and "966559876543@s.whatsapp.net" in jids
        assert s.get(Conversation, sugg["conversation_id"]).state == "opted_out"


def test_accept_reply_records_edit_and_sends_nothing(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    _, _, sugg = triage(ai_admin)
    reply = sugg["reply"][0]
    with SessionLocal() as s:
        before = s.scalar(select(func.count(Message.id)))
    r = ai_admin.post(
        f"/api/ai/suggestions/{reply['id']}/accept", json={"final_text": "شكرًا لك، سنتواصل معه اليوم."}
    )
    assert r.status_code == 200, r.text
    s_out = r.json()["suggestion"]
    assert s_out["decision"] == "edited" and s_out["final_text"] == "شكرًا لك، سنتواصل معه اليوم."
    assert r.json()["applied"] == {}
    same = ai_admin.post(f"/api/ai/suggestions/{sugg['reply'][1]['id']}/accept", json={}).json()["suggestion"]
    assert same["decision"] == "accepted" and same["final_text"] == sugg["reply"][1]["payload"]["text"]
    with SessionLocal() as s:
        assert s.scalar(select(func.count(Message.id))) == before


def test_reject_records_reason_and_blocks_a_second_decision(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    _, _, sugg = triage(ai_admin)
    reply = sugg["reply"][1]  # a redirect offers two replies
    r = ai_admin.post(f"/api/ai/suggestions/{reply['id']}/reject", json={"reason": "النبرة غير مناسبة"})
    assert r.status_code == 200, r.text
    out = r.json()["suggestion"]
    assert out["decision"] == "rejected" and out["payload"]["reject_reason"] == "النبرة غير مناسبة"
    again = ai_admin.post(f"/api/ai/suggestions/{reply['id']}/accept", json={})
    assert again.status_code == 409 and err(again) == "already_decided"
    assert ai_admin.post("/api/ai/suggestions/nope/reject", json={}).status_code == 404


def test_list_and_get_suggestions(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company, _, sugg = triage(ai_admin)
    conv_id = sugg["conversation_id"]
    # a redirect: 2 replies + update + contact
    r = ai_admin.get("/api/ai/suggestions", params={"conversation_id": conv_id, "status": "pending"})
    assert r.status_code == 200 and r.json()["total"] == 4
    r = ai_admin.get("/api/ai/suggestions", params={"company_id": company["id"], "kind": "reply,update"})
    assert r.json()["total"] == 3
    ai_admin.post(f"/api/ai/suggestions/{sugg['reply'][0]['id']}/reject", json={})
    pending = ai_admin.get("/api/ai/suggestions", params={"conversation_id": conv_id, "status": "pending"})
    assert pending.json()["total"] == 3
    one = ai_admin.get(f"/api/ai/suggestions/{sugg['update'][0]['id']}")
    assert one.status_code == 200 and one.json()["payload"]["next_followup_days"] == 2
