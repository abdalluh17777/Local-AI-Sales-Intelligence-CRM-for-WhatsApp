"""End to end against the real gateway in fake mode (``FAKE_WA=1 FAKE_FAST=1``) and a real API server.

Skipped (not failed) when Node or ``gateway/dist`` is unavailable.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest

from app.core.time import now_utc
from tests.conftest import ADMIN
from tests.fixtures.gateway import Stack, gateway_available, running_stack

AVAILABLE, WHY = gateway_available()
pytestmark = pytest.mark.skipif(not AVAILABLE, reason=WHY)

ALL_HOURS = {"days": [0, 1, 2, 3, 4, 5, 6], "start": "00:00", "end": "23:59", "timezone": "Asia/Riyadh"}
TIMINGS: dict[str, float] = {}


def wait_for(
    fn: Callable[[], Any], timeout: float = 30.0, interval: float = 0.2, what: str = "condition"
) -> Any:
    deadline = time.monotonic() + timeout
    last: Any = None
    while time.monotonic() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(interval)
    raise AssertionError(f"timed out waiting for {what}; last value: {last!r}")


@pytest.fixture(scope="module")
def stack() -> Iterator[Stack]:
    with running_stack(tick_seconds=0.5) as s:
        TIMINGS.update(s.timings)
        yield s
    print(f"\nintegration timings: {TIMINGS}")


@pytest.fixture(scope="module")
def api(stack: Stack) -> Iterator[httpx.Client]:
    c = stack.client()
    r = c.post("/api/auth/bootstrap", json=ADMIN)
    assert r.status_code == 201, r.text
    assert c.put("/api/settings/business_hours", json={"value": ALL_HOURS}).status_code == 200
    r = c.put(
        "/api/settings/sending_policy",
        json={"value": {"typing_min_s": 0, "typing_max_s": 0, "min_gap_seconds": 2, "jitter_pct": 20}},
    )
    assert r.status_code == 200, r.text
    assert c.put("/api/settings/ai", json={"value": {"enabled": False}}).status_code == 200
    yield c
    c.close()


def _company(api: httpx.Client, name: str, phone: str, *, dm: bool = True) -> dict[str, str]:
    company = api.post("/api/companies", json={"name": name, "city": "الرياض", "audit_class": "A1"}).json()
    contact = api.post(
        "/api/contacts",
        json={
            "full_name": f"م. خالد {name[-2:]}",
            "company_id": company["id"],
            "is_decision_maker": dm,
            "channels": [{"value_raw": phone}],
        },
    ).json()
    return {
        "company_id": company["id"],
        "contact_id": contact["id"],
        "channel_id": contact["channels"][0]["id"],
    }


def test_account_connect_verify_campaign_replies_optout(stack: Stack, api: httpx.Client) -> None:
    t0 = time.monotonic()
    # -- account: create (also in the gateway, same id) -> connect -> connected via connection.update events
    r = api.post("/api/wa/accounts", json={"label": "مبيعات"})
    assert r.status_code == 201, r.text
    account = r.json()
    assert account["is_default"] and account["warnings"] == [] and account["cap_today"] == 15
    with stack.gateway() as gw:
        assert any(a["id"] == account["id"] for a in gw.get("/accounts").json())
    r = api.post(f"/api/wa/accounts/{account['id']}/connect", json={})
    assert r.status_code == 200, r.text
    wait_for(
        lambda: api.get(f"/api/wa/accounts/{account['id']}").json()["status"] == "connected",
        15,
        what="connected",
    )
    st = api.get(f"/api/wa/accounts/{account['id']}/status").json()
    assert (
        st["reachable"]
        and st["live"]["status"] == "connected"
        and st["account"]["phone_e164"].startswith("+9665")
    )
    notes = api.get("/api/notifications").json()["items"]
    assert any(n["kind"] == "wa.connected" for n in notes)
    TIMINGS["connect_s"] = time.monotonic() - t0

    # -- verify: ...1 exists (with a business profile), ...0 does not
    c1 = _company(api, "شركة الأفق 01", "+966500000001")
    c2 = _company(api, "شركة البناء 02", "+966500000002")
    c9 = _company(api, "شركة الريان 09", "+966500000009")
    c0 = _company(api, "شركة الصفر 10", "+966500000010")
    r = api.post(f"/api/contacts/{c1['contact_id']}/channels/{c1['channel_id']}/verify")
    assert r.status_code == 200, r.text
    assert r.json()["exists"] is True and r.json()["business_name"] == "شركة تجريبية للتطوير"
    r = api.post("/api/wa/check", json={"channel_ids": [c["channel_id"] for c in (c2, c9, c0)]})
    assert r.status_code == 200, r.text
    by_id = {x["channel_id"]: x for x in r.json()["results"]}
    assert by_id[c0["channel_id"]]["exists"] is False and by_id[c2["channel_id"]]["exists"] is True
    assert r.json()["exists"] == 2 and r.json()["not_exists"] == 1
    contact0 = api.get(f"/api/contacts/{c0['contact_id']}").json()
    assert contact0["channels"][0]["wa_exists"] is False and contact0["channels"][0]["wa_checked_at"]
    TIMINGS["verify_s"] = time.monotonic() - t0

    # -- template + campaign to ...1, ...2, ...9 (...0 is excluded: not on WhatsApp)
    tpl = api.post(
        "/api/templates",
        json={
            "name": "افتتاحية",
            "body": "{مرحباً|أهلاً} {{ contact.honorific }} {{ contact.first_name }}، "
            "معكم {{ sender.company }} "
            "بخصوص مشاريع {{ company.name }}. للإيقاف أرسل «توقف».",
        },
    ).json()
    camp = api.post(
        "/api/campaigns",
        json={
            "name": "حملة تكامل",
            "template_id": tpl["id"],
            "wa_account_ids": [account["id"]],
            "min_gap_seconds": 2,
            "jitter_pct": 20,
            "business_hours_json": ALL_HOURS,
        },
    ).json()
    r = api.post(
        f"/api/campaigns/{camp['id']}/audience",
        json={
            "filter": {
                "company_ids": [c1["company_id"], c2["company_id"], c9["company_id"], c0["company_id"]]
            }
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["included"] == 3 and r.json()["by_reason"] == {"no_mobile": 1}
    # a tiny window is refused with the smallest sufficient end
    now = now_utc()
    r = api.post(
        f"/api/campaigns/{camp['id']}/plan",
        json={"window_start": now.isoformat(), "window_end": (now + timedelta(seconds=3)).isoformat()},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "window_too_small", r.text
    assert r.json()["error"]["detail"]["needed"] == 3 and r.json()["error"]["detail"]["suggested_window_end"]
    now = now_utc()
    r = api.post(
        f"/api/campaigns/{camp['id']}/plan",
        json={"window_start": now.isoformat(), "window_end": (now + timedelta(seconds=10)).isoformat()},
    )
    assert r.status_code == 200, r.text
    assert r.json()["planned"] == 3 and r.json()["buckets"]["hours"]
    r = api.post(f"/api/campaigns/{camp['id']}/render")
    assert r.status_code == 200, r.text
    assert r.json()["green"] == 3, api.get(f"/api/campaigns/{camp['id']}/recipients").json()
    assert api.post(f"/api/campaigns/{camp['id']}/approve-all-green").json()["approved"] == 3
    texts = [
        x["rendered_text"]
        for x in api.get(f"/api/campaigns/{camp['id']}/recipients?status=approved").json()["items"]
    ]
    assert all("خالد" in t and "معمار" in t and "{" not in t for t in texts)

    # -- a sequence for ...1 and ...2 (stops on their replies)
    seq = api.post(
        "/api/sequences",
        json={
            "name": "متابعة",
            "steps": [{"delay_days": 3, "relative_to": "send", "template_id": tpl["id"]}],
        },
    ).json()
    r = api.post(
        f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [c1["company_id"], c2["company_id"]]}
    )
    assert r.status_code == 200 and r.json()["enrolled"] == 2, r.text

    r = api.post(f"/api/campaigns/{camp['id']}/launch")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "running"
    launched = time.monotonic()

    # -- the dispatcher sends; receipts and the fake replies (...1, ...2, ...9) arrive through the webhook
    def finished() -> dict[str, Any] | None:
        res = api.get(f"/api/campaigns/{camp['id']}/results").json()
        f = res["funnel"]
        ok = f["sent"] == 3 and f["read"] == 3 and f["replied"] == 3 and f["opted_out"] == 1
        return res if ok and res["campaign"]["status"] == "completed" else None

    results = wait_for(finished, 60, 0.3, "campaign funnel")
    TIMINGS["launch_to_funnel_s"] = time.monotonic() - launched
    funnel = results["funnel"]
    assert funnel["delivered"] == 3 and funnel["failed"] == 0 and funnel["reply_rate"] == 1.0
    assert sum(v["sent"] for v in results["by_variant"]) == 3

    recipients = {
        x["company_id"]: x for x in api.get(f"/api/campaigns/{camp['id']}/recipients").json()["items"]
    }
    assert recipients[c1["company_id"]]["status"] == "replied"
    assert recipients[c2["company_id"]]["status"] == "replied"
    assert recipients[c9["company_id"]]["status"] == "opted_out"
    assert recipients[c0["company_id"]]["status"] == "excluded"
    assert all(recipients[c["company_id"]]["message_status"] == "read" for c in (c1, c2, c9))

    # sends kept the min gap (2 s)
    outs = []
    for c in (c1, c2, c9):
        conv = api.get(f"/api/conversations?company_id={c['company_id']}").json()["items"][0]
        msgs = api.get(f"/api/conversations/{conv['id']}").json()["messages"]
        outs.append(next(m["occurred_at"] for m in msgs if m["direction"] == "outbound" and m["campaign_id"]))
    times = sorted(datetime.fromisoformat(t) for t in outs)
    assert all((b - a).total_seconds() >= 1.9 for a, b in zip(times, times[1:], strict=False)), times

    # the reply from ...1 stopped its enrollment; ...9's «توقف» blocklisted the number
    enrollments = {
        e["company_id"]: e for e in api.get(f"/api/enrollments?sequence_id={seq['id']}").json()["items"]
    }
    assert enrollments[c1["company_id"]]["state"] == "stopped_reply"
    assert enrollments[c2["company_id"]]["state"] == "stopped_reply"
    blocked = api.get("/api/blocklist").json()["items"]
    assert any(b["value_e164"] == "+966500000009" and b["source"] == "opt_out_keyword" for b in blocked)
    assert api.get(f"/api/contacts/{c9['contact_id']}").json()["consent_status"] == "opted_out"
    conv9 = api.get(f"/api/conversations?company_id={c9['company_id']}").json()["items"][0]
    assert conv9["state"] == "opted_out"
    conv1 = api.get(f"/api/conversations?company_id={c1['company_id']}").json()["items"][0]
    assert conv1["state"] == "replied" and conv1["unread_count"] == 1
    assert conv1["last_message"]["body"] == "مهتم، أرسلوا التفاصيل والأسعار"
    kinds = {n["kind"] for n in api.get("/api/notifications?page_size=100").json()["items"]}
    assert {"campaign.launched", "campaign.completed", "inbox.reply", "inbox.opt_out"} <= kinds
    timeline = api.get(f"/api/campaigns/{camp['id']}/monitor").json()
    assert timeline["counts"]["replied"] == 2 and sum(h["sent"] for h in timeline["timeline"]) == 3

    # -- manual reply in the inbox; opted-out numbers are refused
    r = api.post(f"/api/conversations/{conv1['id']}/messages", json={"text": "شكراً لكم، نرسل التفاصيل الآن"})
    assert r.status_code == 201, r.text
    manual = r.json()["message"]
    assert manual["status"] in ("sent", "delivered", "read") and manual["wa_message_id"].startswith("FAKE-")
    wait_for(
        lambda: any(
            m["id"] == manual["id"] and m["status"] == "read"
            for m in api.get(f"/api/conversations/{conv1['id']}").json()["messages"]
        ),
        15,
        what="manual message read",
    )
    assert api.get(f"/api/conversations/{conv1['id']}").json()["conversation"]["state"] == "engaged"
    r = api.post(f"/api/conversations/{conv9['id']}/messages", json={"text": "هل يمكن؟"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "opted_out"
    r = api.post(f"/api/conversations/{conv1['id']}/read")
    assert r.status_code == 200 and r.json()["unread_count"] == 0

    # -- unknown number lane, then attach it to a company
    with stack.gateway() as gw:
        r = gw.post(
            f"/accounts/{account['id']}/fake/inbound",
            json={"jid": "966511112222@s.whatsapp.net", "text": "السلام عليكم، من معي؟", "push_name": "سعد"},
        )
        assert r.status_code == 200, r.text
    unknown = wait_for(lambda: api.get("/api/conversations/unknown").json()["items"], 15, what="unknown lane")
    assert unknown[0]["push_name"] == "سعد" and unknown[0]["phone"] == "+966511112222"
    r = api.post(f"/api/conversations/{unknown[0]['id']}/attach", json={"company_id": c0["company_id"]})
    assert r.status_code == 200, r.text
    assert r.json()["company_id"] == c0["company_id"] and not r.json()["is_unknown"]
    assert api.get("/api/conversations/unknown").json()["total"] == 0

    today = api.get("/api/today/inbox").json()
    assert today["sent_today"] >= 4 and today["reply_rate_7d"] is not None

    # -- disconnect: status follows the gateway event
    r = api.post(f"/api/wa/accounts/{account['id']}/disconnect")
    assert r.status_code == 200, r.text
    assert api.get(f"/api/wa/accounts/{account['id']}").json()["status"] == "disconnected"
    # /health is a cached snapshot refreshed in the background ( run: under load the first "ok"
    # could predate the account): wait for a snapshot that lists it
    health = wait_for(
        lambda: (
            (g := api.get("/api/health").json()["components"].get("gateway", {})).get("status") == "ok"
            and g.get("accounts")
            and g
        ),
        30,
        0.5,
        "gateway health ok with the account",
    )
    assert health["reachable"] and health["fake"] and health["accounts"][0]["id"] == account["id"]
    TIMINGS["total_test_s"] = time.monotonic() - t0


def test_failed_receipt_then_logout_pauses_the_running_campaign(stack: Stack, api: httpx.Client) -> None:
    t0 = time.monotonic()
    account = api.get("/api/wa/accounts").json()[0]
    assert api.post(f"/api/wa/accounts/{account['id']}/connect", json={}).status_code == 200
    wait_for(
        lambda: api.get(f"/api/wa/accounts/{account['id']}").json()["status"] == "connected",
        15,
        what="reconnected",
    )
    # numbers ending in 7: the fake gateway accepts the send, then reports `failed`
    people = [_company(api, f"شركة الفشل {i}7", f"+9665000001{i}7") for i in (1, 2)]
    r = api.post("/api/wa/check", json={"channel_ids": [p["channel_id"] for p in people]})
    assert r.json()["exists"] == 2
    tpl = api.post("/api/templates", json={"name": "قصيرة", "body": "مرحباً {{ company.name }}"}).json()
    camp = api.post(
        "/api/campaigns",
        json={
            "name": "حملة الإيقاف",
            "template_id": tpl["id"],
            "wa_account_ids": [account["id"]],
            "min_gap_seconds": 20,
            "jitter_pct": 0,
            "business_hours_json": ALL_HOURS,
        },
    ).json()
    api.post(
        f"/api/campaigns/{camp['id']}/audience",
        json={"filter": {"company_ids": [p["company_id"] for p in people]}},
    )
    now = now_utc()
    r = api.post(
        f"/api/campaigns/{camp['id']}/plan",
        json={"window_start": now.isoformat(), "window_end": (now + timedelta(seconds=40)).isoformat()},
    )
    assert r.status_code == 200, r.text
    api.post(f"/api/campaigns/{camp['id']}/render")
    assert api.post(f"/api/campaigns/{camp['id']}/approve-all-green").json()["approved"] == 2
    assert api.post(f"/api/campaigns/{camp['id']}/launch").json()["status"] == "running"
    # the first send goes out after ~10 s (the second ~20 s later) and its `failed` receipt arrives
    failed = wait_for(
        lambda: [
            x
            for x in api.get(f"/api/campaigns/{camp['id']}/recipients").json()["items"]
            if x["status"] == "failed"
        ],
        45,
        0.3,
        "a failed receipt",
    )
    assert failed[0]["message_status"] == "failed"
    monitor = api.get(f"/api/campaigns/{camp['id']}/monitor").json()
    assert monitor["accounts"][0]["consecutive_failures"] == 1 and monitor["remaining"] == 1
    # logging out pauses the campaign; the remaining send is kept for a resume
    assert api.post(f"/api/wa/accounts/{account['id']}/logout").status_code == 200
    camp_now = wait_for(
        lambda: (c := api.get(f"/api/campaigns/{camp['id']}").json())["status"] == "paused" and c,
        15,
        what="paused",
    )
    assert camp_now["stats_json"]["pause_reason"] in ("logged_out", "disconnected")
    assert camp_now["counts"]["scheduled"] == 1
    kinds = [n["kind"] for n in api.get("/api/notifications?page_size=100").json()["items"]]
    assert "campaign.paused" in kinds and "wa.logged_out" in kinds
    TIMINGS["failure_and_pause_s"] = time.monotonic() - t0
