# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""templates and campaigns API -- audience, planning, rendering, pre-flight colours, review, launch."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.time import now_utc
from app.db.session import read_session, write_session
from app.models import Contact, ContactChannel, Conversation, Message, Notification, ScheduledSend
from app.wa import hooks
from tests.conftest import err
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    connected_account,
    fake_gateway,
    next_business_day,
    person,
    wp4_settings,
)

BODY = (
    "{مرحباً|أهلاً} {{ contact.honorific }} {{ contact.first_name }}، معكم {{ sender.company }} "
    "بخصوص {{ company.name }}."
)


def template(admin: TestClient, body: str = BODY, **extra: Any) -> dict[str, Any]:
    r = admin.post(
        "/api/templates", json={"name": f"قالب {len(body)}{extra.get('purpose', '')}", "body": body, **extra}
    )
    assert r.status_code == 201, r.text
    return r.json()


def campaign(admin: TestClient, tpl_id: str | None, **extra: Any) -> dict[str, Any]:
    r = admin.post("/api/campaigns", json={"name": "حملة", "template_id": tpl_id, **extra})
    assert r.status_code == 201, r.text
    return r.json()


def plan(admin: TestClient, cid: str, hours: float = 2) -> Any:
    start = next_business_day(10)
    return admin.post(
        f"/api/campaigns/{cid}/plan",
        json={"window_start": start.isoformat(), "window_end": (start + timedelta(hours=hours)).isoformat()},
    )


def recipients(admin: TestClient, cid: str, **params: Any) -> dict[str, dict[str, Any]]:
    items = admin.get(f"/api/campaigns/{cid}/recipients", params={"page_size": 200, **params}).json()["items"]
    return {r["company_id"]: r for r in items}


# ---- templates -------------------------------------------------------------------------------------------
def test_templates_crud_variants_preview_and_validate(admin: TestClient) -> None:
    bad = admin.post("/api/templates", json={"name": "x", "body": "{{ foo }} {مرحبا|أهلا"})
    assert bad.status_code == 422 and err(bad) == "invalid_template"
    assert {e["code"] for e in bad.json()["error"]["detail"]} == {"unknown_variable", "spin_unclosed"}
    tpl = template(
        admin,
        variants=[{"label": "A", "body": "أ {{ company.name }}", "weight": 2}, {"body": "ب", "weight": 1}],
    )
    assert [v["label"] for v in tpl["variants"]] == ["A", "B"] and tpl["purpose"] == "opening"
    assert "{{ contact.first_name }}" in tpl["placeholders"] and "company.name" in tpl["variables"]
    assert tpl["variables_json"] == tpl["variables"] and tpl["has_link"] is False
    p = person(admin, "شركة المعاينة", "0551110001")
    r = admin.post(f"/api/templates/{tpl['id']}/preview", json={"company_id": p["company_id"], "seed": 1})
    assert r.status_code == 200 and r.json()["missing_variables"] == []
    assert "المهندس خالد" in r.json()["text"] and r.json()["contact_id"] == p["contact_id"]
    again = admin.post(
        f"/api/templates/{tpl['id']}/preview", json={"company_id": p["company_id"], "seed": 1}
    ).json()
    assert again["text"] == r.json()["text"]
    r = admin.post(
        f"/api/templates/{tpl['id']}/preview",
        json={"company_id": p["company_id"], "body": "{{ company.website }} زوروا memar.example"},
    )
    assert r.json()["text"] is None and r.json()["missing_variables"] == ["company.website"]
    v = admin.post(
        f"/api/templates/{tpl['id']}/variants", json={"body": "ج {{ ai_hook }}", "weight": 0}
    ).json()
    assert v["label"] == "C" and v["stats"] == {"sent": 0, "replied": 0, "reply_rate": None}
    assert (
        admin.patch(f"/api/templates/{tpl['id']}/variants/{v['id']}", json={"weight": 3}).json()["weight"]
        == 3
    )
    assert admin.delete(f"/api/templates/{tpl['id']}/variants/{v['id']}").status_code == 204
    r = admin.patch(f"/api/templates/{tpl['id']}", json={"name": "افتتاحية 2", "purpose": "followup"})
    assert r.json()["name"] == "افتتاحية 2" and r.json()["purpose"] == "followup"
    assert err(admin.patch(f"/api/templates/{tpl['id']}", json={"body": "{% if %}"})) == "invalid_template"
    out = admin.post(
        "/api/templates/validate", json={"body": "زوروا memar.example {{ company.city }}"}
    ).json()
    assert out == {
        "errors": [],
        "placeholders": ["{{ company.city }}"],
        "variables": ["company.city"],
        "has_link": True,
    }
    listed = admin.get("/api/templates", params={"purpose": "followup"}).json()
    assert listed["total"] == 1 and listed["items"][0]["id"] == tpl["id"]
    campaign(admin, tpl["id"])
    r = admin.delete(f"/api/templates/{tpl['id']}")
    assert r.status_code == 409 and err(r) == "template_in_use"
    unused = template(admin, "قالب بلا استخدام")
    assert admin.delete(f"/api/templates/{unused['id']}").status_code == 204


# ---- audience ---------------------------------------------------------------------------------------------
def test_audience_picks_one_channel_per_company_with_exclusions(admin: TestClient) -> None:
    a = person(admin, "أ صانع القرار", "0551110011", full_name="م. سعد")
    extra = admin.post(
        "/api/contacts",
        json={
            "full_name": "موظف",
            "company_id": a["company_id"],
            "is_decision_maker": False,
            "channels": [{"value_raw": "0551110012"}],
        },
    ).json()
    with write_session() as s:
        ch = s.get(ContactChannel, extra["channels"][0]["id"])
        ch.wa_exists, ch.is_primary = True, True
    b = person(admin, "ب غير متحقق", "0551110021", verified=None)
    c_company = admin.post("/api/companies", json={"name": "ج هاتف ثابت", "city": "الرياض"}).json()
    admin.post(
        "/api/contacts",
        json={"full_name": "ثابت", "company_id": c_company["id"], "channels": [{"value_raw": "0114567890"}]},
    )
    d = person(admin, "د ملغى", "0551110031")
    admin.post(f"/api/contacts/{d['contact_id']}/opt-out", json={"reason": "طلب"})
    e = person(admin, "هـ تواصل حديث", "0551110041")
    with write_session() as s:
        conv = Conversation(
            wa_jid=e["jid"], company_id=e["company_id"], contact_id=e["contact_id"], state="engaged"
        )
        s.add(conv)
        s.flush()
        s.add(
            Message(
                conversation_id=conv.id,
                direction="inbound",
                body="مرحبا",
                status="read",
                occurred_at=now_utc() - timedelta(days=2),
            )
        )
    f = person(admin, "و ليس على واتساب", "0551110051", verified=False)
    jeddah = person(admin, "ز جدة", "0551110061")
    admin.patch(f"/api/companies/{jeddah['company_id']}", json={"city": "جدة"})
    tpl = template(admin)
    cid = campaign(admin, tpl["id"])["id"]
    ids = [
        a["company_id"],
        b["company_id"],
        c_company["id"],
        d["company_id"],
        e["company_id"],
        f["company_id"],
    ]
    r = admin.post(f"/api/campaigns/{cid}/audience", json={"filter": {"company_ids": ids}})
    assert r.status_code == 200, r.text
    assert r.json() == {
        "total": 6,
        "included": 2,
        "excluded": 4,
        "by_reason": {"no_mobile": 2, "opted_out": 1, "recent_contact": 1},
    }
    rec = recipients(admin, cid)
    assert rec[a["company_id"]]["contact_id"] == a["contact_id"]  # decision maker's verified mobile
    assert rec[b["company_id"]]["status"] == "pending" and rec[b["company_id"]]["color"] == "yellow"
    assert rec[c_company["id"]]["status"] == "excluded" and rec[f["company_id"]]["status"] == "excluded"
    assert rec[e["company_id"]]["preflight"]["excluded_reason"] == "recent_contact"
    r = admin.post(f"/api/campaigns/{cid}/audience", json={"filter": {"city": ["جدة"]}})
    assert r.json()["included"] == 1 and list(recipients(admin, cid)) == [jeddah["company_id"]]


# ---- plan / render / review --------------------------------------------------------------------------------
def test_plan_refuses_small_windows_and_stores_send_times(admin: TestClient) -> None:
    acc = connected_account()
    people = [person(admin, f"شركة {i}", f"05522200{i}1") for i in range(4)]
    cid = campaign(admin, template(admin)["id"], wa_account_ids=[acc], min_gap_seconds=1800)["id"]
    admin.post(
        f"/api/campaigns/{cid}/audience", json={"filter": {"company_ids": [p["company_id"] for p in people]}}
    )
    r = plan(admin, cid, hours=1)
    assert r.status_code == 409 and err(r) == "window_too_small"
    assert r.json()["error"]["detail"]["needed"] == 4 and r.json()["error"]["detail"]["capacity"] == 2
    assert r.json()["error"]["detail"]["suggested_window_end"]
    r = plan(admin, cid, hours=3)
    assert r.status_code == 200, r.text
    body = r.json()
    assert (
        body["planned"] == 4
        and body["min_gap_seconds"] == 1800
        and body["accounts"] == [{"id": acc, "count": 4}]
    )
    times = sorted(x["send_at"] for x in recipients(admin, cid).values())
    assert len(times) == 4 and all(t for t in times)
    assert admin.get(f"/api/campaigns/{cid}").json()["stats_json"]["plan"]["planned"] == 4
    assert err(admin.post("/api/campaigns/NOPE/plan", json={})) == "not_found"


def test_render_preflight_colours_review_and_launch_rules(admin: TestClient) -> None:
    acc = connected_account()
    green = person(admin, "شركة خضراء", "0553330001")
    yellow = person(admin, "شركة صفراء", "0553330002", verified=None)
    red = person(admin, "شركة حمراء", "0553330003")
    with write_session() as s:  # red: the template needs research["المشروع"], only two companies have it
        from app.models import Company

        for p in (green, yellow):
            s.get(Company, p["company_id"]).research_json = {"المشروع": "برج سكني"}
    tpl = template(admin, "أهلاً {{ contact.first_name }}، بخصوص {{ research['المشروع'] }}.")
    cid = campaign(admin, tpl["id"], wa_account_ids=[acc])["id"]
    admin.post(
        f"/api/campaigns/{cid}/audience",
        json={"filter": {"company_ids": [green["company_id"], yellow["company_id"], red["company_id"]]}},
    )
    assert plan(admin, cid).status_code == 200
    r = admin.post(f"/api/campaigns/{cid}/render")
    assert r.status_code == 200, r.text
    assert (r.json()["green"], r.json()["yellow"], r.json()["red"]) == (1, 1, 1)
    rec = recipients(admin, cid)
    assert rec[green["company_id"]]["rendered_text"] == "أهلاً خالد، بخصوص برج سكني."
    assert rec[green["company_id"]]["render"]["seed"].endswith(rec[green["company_id"]]["id"])
    assert [x["code"] for x in rec[yellow["company_id"]]["preflight"]["reasons"]] == ["unverified"]
    red_rec = rec[red["company_id"]]
    assert red_rec["rendered_text"] is None and red_rec["preflight"]["missing_variables"] == [
        "research.المشروع"
    ]
    assert admin.get(f"/api/campaigns/{cid}").json()["status"] == "review"
    r = admin.patch(f"/api/campaigns/{cid}/recipients/{red_rec['id']}", json={"status": "approved"})
    assert r.status_code == 409 and err(r) in ("not_rendered", "preflight_red")
    r = admin.patch(
        f"/api/campaigns/{cid}/recipients/{red_rec['id']}",
        json={"rendered_text": "أهلاً خالد، زوروا memar.example"},
    )
    assert r.json()["color"] == "red" and "link_not_allowed" in [
        x["code"] for x in r.json()["preflight"]["reasons"]
    ]
    assert (
        err(admin.patch(f"/api/campaigns/{cid}/recipients/{red_rec['id']}", json={"status": "approved"}))
        == "preflight_red"
    )
    r = admin.patch(
        f"/api/campaigns/{cid}/recipients/{red_rec['id']}",
        json={"rendered_text": "أهلاً خالد، نود التعريف بمنصة معمار.", "status": "approved"},
    )
    assert r.status_code == 200 and r.json()["status"] == "approved" and r.json()["render"]["edited"] is True
    assert admin.post(f"/api/campaigns/{cid}/approve-all-green").json()["approved"] == 1
    r = admin.post(f"/api/campaigns/{cid}/launch")
    assert r.status_code == 409 and err(r) == "pending_recipients"  # the yellow one is still pending
    assert (
        admin.patch(
            f"/api/campaigns/{cid}/recipients/{rec[yellow['company_id']]['id']}", json={"status": "approved"}
        ).json()["status"]
        == "approved"
    )
    with write_session() as s:
        from app.models import WaAccount

        s.get(WaAccount, acc).status = "disconnected"
    r = admin.post(f"/api/campaigns/{cid}/launch")
    assert r.status_code == 409 and err(r) == "no_connected_account"
    with write_session() as s:
        s.get(WaAccount, acc).status = "connected"
    r = admin.post(f"/api/campaigns/{cid}/launch")
    assert r.status_code == 200 and r.json()["status"] == "running" and r.json()["launched_by"]
    with read_session() as s:
        rows = list(s.scalars(select(ScheduledSend)))
        assert (
            len(rows) == 3
            and {x.status for x in rows} == {"scheduled"}
            and {x.wa_account_id for x in rows} == {acc}
        )
        assert s.scalar(select(Notification).where(Notification.kind == "campaign.launched")) is not None
    assert err(admin.patch(f"/api/campaigns/{cid}", json={"daily_cap": 5})) == "campaign_locked"
    assert admin.patch(f"/api/campaigns/{cid}", json={"name": "اسم جديد"}).status_code == 200
    assert err(admin.delete(f"/api/campaigns/{cid}")) == "campaign_active"  # running: abort first
    monitor = admin.get(f"/api/campaigns/{cid}/monitor").json()
    assert (
        monitor["counts"]["scheduled"] == 3 and len(monitor["next_sends"]) == 3 and monitor["remaining"] == 3
    )
    assert monitor["accounts"][0]["cap_today"] == 50
    results = admin.get(f"/api/campaigns/{cid}/results").json()
    assert results["funnel"]["recipients"] == 3 and results["funnel"]["sent"] == 0


def test_ai_hook_writer_proofreader_and_review_flagged(admin: TestClient) -> None:
    calls: list[str] = []
    proofread: list[tuple[str, list[str]]] = []

    async def writer(session: Any, company: Any, contact: Any, context: dict) -> str:
        calls.append(context["company"]["name"])
        tail = " مرة" if context["company"]["name"] == "شركة اثنان" else ""
        return f"لاحظنا توسعكم في {context['company']['city']}{tail}"

    async def proofreader(session: Any, text: str, placeholders: list[str]) -> dict:
        # only the sentence written for the recipient reaches the proofreader (not the approved template text)
        proofread.append((text, placeholders))
        changes = [{"from": "مرة", "to": "جدًا", "reason": "عامية → فصحى"}] if "مرة" in text else []
        return {"corrected_text": text.replace("مرة", "جدًا"), "changes": changes, "tone_flags": []}

    hooks.register_hook_writer(writer)
    hooks.register_proofreader(proofreader)
    acc = connected_account()
    p1 = person(admin, "شركة واحد", "0554440001")
    p2 = person(admin, "شركة اثنان", "0554440002")
    tpl = template(
        admin,
        "{% if company.name == 'شركة اثنان' %}اهلا{% else %}أهلاً{% endif %} "
        "{{ contact.first_name }}. {{ ai_hook }}",
    )
    cid = campaign(
        admin,
        tpl["id"],
        wa_account_ids=[acc],
        personalization_mode="variables+ai_hook",
        approval_mode="review_flagged",
    )["id"]
    admin.post(
        f"/api/campaigns/{cid}/audience",
        json={"filter": {"company_ids": [p1["company_id"], p2["company_id"]]}},
    )
    plan(admin, cid)
    out = admin.post(f"/api/campaigns/{cid}/render").json()
    assert sorted(calls) == ["شركة اثنان", "شركة واحد"]
    assert out["green"] == 1 and out["yellow"] == 1 and out["approved"] == 1  # green auto-approved
    rec = recipients(admin, cid)
    assert rec[p1["company_id"]]["rendered_text"] == "أهلاً خالد. لاحظنا توسعكم في الرياض"
    assert rec[p1["company_id"]]["ai_hook"] == "لاحظنا توسعكم في الرياض"
    assert rec[p1["company_id"]]["status"] == "approved"
    p2_row = rec[p2["company_id"]]
    assert p2_row["rendered_text"] == "اهلا خالد. لاحظنا توسعكم في الرياض مرة"
    [flag] = p2_row["preflight"]["reasons"]
    assert flag["code"] == "proofread_changes"
    assert flag["detail"]["changes"] == [{"from": "مرة", "to": "جدًا", "reason": "عامية → فصحى"}]
    # the corrected hook is put back in the whole message; the template's «اهلا» is not re-proofread
    assert p2_row["preflight"]["proofread"]["corrected_text"] == "اهلا خالد. لاحظنا توسعكم في الرياض جدًا"
    assert sorted(proofread) == [
        ("لاحظنا توسعكم في الرياض", ["الرياض"]),
        ("لاحظنا توسعكم في الرياض مرة", ["الرياض"]),
    ]


def test_hooks_are_tolerant() -> None:
    import asyncio

    async def broken(*_: Any) -> str:
        raise RuntimeError("model down")

    class Dummy:
        def begin_nested(self) -> Any:
            raise RuntimeError("no savepoints here")

    assert asyncio.run(hooks.write_hook(Dummy(), None, None, {})) is None  # type: ignore[arg-type]
    hooks.register_hook_writer(broken)
    hooks.register_proofreader(broken)
    hooks.register_inbound_hook(broken)
    assert asyncio.run(hooks.write_hook(Dummy(), None, None, {})) is None  # type: ignore[arg-type]
    assert asyncio.run(hooks.proofread(Dummy(), "نص", [])) is None  # type: ignore[arg-type]
    asyncio.run(hooks.run_inbound_hooks(Dummy(), None, None))  # type: ignore[arg-type]  # never raises
    assert hooks.has_hook_writer() and hooks.has_proofreader()


def test_rerun_excluded_and_abort(admin: TestClient) -> None:
    acc = connected_account()
    ok = person(admin, "شركة سليمة", "0555550001")
    landline_co = admin.post("/api/companies", json={"name": "شركة ثابت"}).json()
    contact = admin.post(
        "/api/contacts",
        json={"full_name": "س", "company_id": landline_co["id"], "channels": [{"value_raw": "0114440000"}]},
    ).json()
    cid = campaign(admin, template(admin)["id"], wa_account_ids=[acc])["id"]
    admin.post(
        f"/api/campaigns/{cid}/audience",
        json={"filter": {"company_ids": [ok["company_id"], landline_co["id"]]}},
    )
    # the landline contact later gets a mobile: the re-run picks it up
    r = admin.post(f"/api/contacts/{contact['id']}/channels", json={"value_raw": "0555550002"})
    assert r.status_code == 201
    r = admin.post(f"/api/campaigns/{cid}/rerun-excluded")
    assert r.status_code == 201, r.text
    new = r.json()
    assert new["status"] == "draft" and new["template_id"] and new["audience_filter_json"]["rerun_of"] == cid
    assert list(recipients(admin, new["id"])) == [landline_co["id"]]
    assert recipients(admin, new["id"])[landline_co["id"]]["status"] == "pending"
    assert admin.post(f"/api/campaigns/{new['id']}/abort").json()["status"] == "aborted"
    assert admin.delete(f"/api/campaigns/{new['id']}").status_code == 204
    with read_session() as s:
        assert s.scalar(select(Contact).where(Contact.id == contact["id"])) is not None
