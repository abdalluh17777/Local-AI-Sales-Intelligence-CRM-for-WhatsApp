"""What the campaign proofreader sees (a live test, 5 October 2026).

A live campaign to the test company «إختبار» came back yellow twice: the proofreader proposed «الاختبار» for
the company name and «يعطيك» for the template's plural «يعطيكم العافية». The template text had been approved
(and is proofread in the template editor), the name is data, and asking the model about both again for every
recipient gave unstable suggestions at one model call per recipient. Now:

* a rendered campaign message is proofread only for the sentence written for that recipient (the AI hook),
  with the corrected sentence put back into the whole message;
* an operator's inline edit is proofread whole;
* every data value in the text (company / contact / sender, research fields) reaches the proofreader as a
  placeholder that must survive byte-for-byte -- campaigns, inline edits and sequence steps alike;
* the yellow reason carries the suggested changes, so the review grid can show them.
"""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from fastapi.testclient import TestClient

from app.campaigns import dispatcher
from app.campaigns.render import build_context, protected_values
from app.wa import hooks
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    connected_account,
    fake_gateway,
    next_business_day,
    person,
    wp4_settings,
)


def _proofreader(seen: list[tuple[str, list[str]]]) -> Any:
    async def proofreader(session: Any, text: str, placeholders: list[str]) -> dict:
        seen.append((text, list(placeholders)))
        return {"corrected_text": text, "changes": [], "tone_flags": []}

    return proofreader


def _campaign(admin: TestClient, body: str, company_ids: list[str], **extra: Any) -> str:
    tpl = admin.post("/api/templates", json={"name": f"قالب {len(body)}", "body": body}).json()
    acc = connected_account()
    cid = admin.post(
        "/api/campaigns", json={"name": "حملة", "template_id": tpl["id"], "wa_account_ids": [acc], **extra}
    ).json()["id"]
    admin.post(f"/api/campaigns/{cid}/audience", json={"filter": {"company_ids": company_ids}})
    start = next_business_day(10)
    admin.post(
        f"/api/campaigns/{cid}/plan",
        json={"window_start": start.isoformat(), "window_end": (start + timedelta(hours=2)).isoformat()},
    )
    return cid


def test_protected_values_are_the_data_in_the_text() -> None:
    assert protected_values(build_context(None, None, {}, ""), None) == []  # a failed render has no text
    research = {"المشروع": "برج النخيل"}
    company = {"name": "شركة إختبار شركة شخص واحد", "city": "الرياض", "research_json": research}
    contact = {"full_name": "م. خالد العتيبي", "role": "مدير المشاريع"}
    context = build_context(company, contact, {"company": "معمار", "sender_name": "عبدالله"}, "")
    text = "تحية لفريق شركة إختبار في الرياض، معكم عبدالله من «معمار» بخصوص برج النخيل يا خالد."
    assert protected_values(context, text) == [
        "شركة إختبار",
        "برج النخيل",
        "عبدالله",
        "الرياض",
        "معمار",
        "خالد",
    ]
    assert protected_values(context, "نص بلا بيانات") == []


def test_a_variables_campaign_render_does_not_reproofread_the_approved_template(admin: TestClient) -> None:
    seen: list[tuple[str, list[str]]] = []
    hooks.register_proofreader(_proofreader(seen))
    p = person(admin, "شركة إختبار", "0554440011")
    cid = _campaign(admin, "تحية لفريق {{ company.display_name }}، يعطيكم العافية.", [p["company_id"]])
    out = admin.post(f"/api/campaigns/{cid}/render").json()
    assert out["green"] == 1 and out["yellow"] == 0
    assert seen == []


def test_an_inline_edit_is_proofread_whole_with_the_data_protected(admin: TestClient) -> None:
    seen: list[tuple[str, list[str]]] = []
    hooks.register_proofreader(_proofreader(seen))
    p = person(admin, "شركة إختبار", "0554440012")
    cid = _campaign(admin, "تحية لفريق {{ company.display_name }}.", [p["company_id"]])
    admin.post(f"/api/campaigns/{cid}/render")
    rid = admin.get(f"/api/campaigns/{cid}/recipients").json()["items"][0]["id"]
    edited = "تحية لفريق شركة إختبار في الرياض يا أستاذ خالد، يعطيكم العافية."
    r = admin.patch(f"/api/campaigns/{cid}/recipients/{rid}", json={"rendered_text": edited})
    assert r.status_code == 200, r.text
    assert seen == [(edited, ["شركة إختبار", "الرياض", "خالد"])]


def test_the_yellow_reason_carries_the_suggested_changes(admin: TestClient) -> None:
    async def proofreader(session: Any, text: str, placeholders: list[str]) -> dict:
        changes = [{"from": f"كلمة{i}", "to": f"تصحيح{i}", "reason": "إملاء"} for i in range(7)]
        return {"corrected_text": text, "changes": changes, "tone_flags": []}

    hooks.register_proofreader(proofreader)
    p = person(admin, "شركة الأمثلة", "0554440013")
    cid = _campaign(admin, "تحية لفريق {{ company.display_name }}.", [p["company_id"]])
    admin.post(f"/api/campaigns/{cid}/render")
    rid = admin.get(f"/api/campaigns/{cid}/recipients").json()["items"][0]["id"]
    admin.patch(f"/api/campaigns/{cid}/recipients/{rid}", json={"rendered_text": "نص عدّله المشغل."})
    row = admin.get(f"/api/campaigns/{cid}/recipients").json()["items"][0]
    [flag] = [x for x in row["preflight"]["reasons"] if x["code"] == "proofread_changes"]
    assert flag["level"] == "yellow" and flag["detail"]["count"] == 7
    assert flag["detail"]["changes"][0] == {"from": "كلمة0", "to": "تصحيح0", "reason": "إملاء"}
    assert len(flag["detail"]["changes"]) == 5


def test_a_sequence_step_is_proofread_with_its_data_protected(admin: TestClient) -> None:
    seen: list[tuple[str, list[str]]] = []
    hooks.register_proofreader(_proofreader(seen))
    text = "تحية لفريق شركة إختبار، يعطيكم العافية."
    prep = {"ss_id": "x", "text": text, "protected": ["شركة إختبار", "ليس هنا"]}
    assert asyncio.run(dispatcher.proofread_step(prep)) is None
    assert seen == [(prep["text"], ["شركة إختبار"])]
