# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""A 920 / landline number can be a WhatsApp channel once a check says it is on WhatsApp.

User report (14 Oct 2026): adding the company WhatsApp number +966920000210 left it
«اتصال فقط، لا يُستخدم لواتساب»: no «تحقق على واتساب» button, never in a campaign audience, never on Today.
The number's TYPE (mobile / 920 / landline) was used as if it said whether the number is ON WhatsApp, which
only a check can tell; Saudi companies do register WhatsApp Business on 920 numbers. One rule now
(``app.services.wa_eligibility``): every phone number is checkable; a mobile is usable unless a check said no
(unchanged), a 920 / landline number is usable only after a check said yes.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.db.session import read_session
from app.models import ContactChannel
from app.services.wa_eligibility import wa_usable
from tests.conftest import err
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    person,
    wp4_settings,
)

UNIFIED_ON_WA = "920000211"  # the fake gateway answers «exists» unless the number ends in 0
UNIFIED_OFF_WA = "920000210"


@pytest.mark.parametrize(
    ("kind", "wa_exists", "usable"),
    [
        ("mobile", None, True),  # a Saudi mobile is presumed reachable until a check says no (unchanged)
        ("mobile", True, True),
        ("mobile", False, False),
        ("unified920", None, False),  # 920 / landline: only after a check says yes
        ("unified920", True, True),
        ("unified920", False, False),
        ("landline", True, True),
        ("landline", None, False),
        ("email", True, False),
    ],
)
def test_wa_usable_rule(kind: str, wa_exists: bool | None, usable: bool) -> None:
    assert wa_usable(kind, wa_exists) is usable


def test_a_920_number_keeps_its_type_and_can_be_verified(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    p = person(admin, "شركة الرقم الموحد", "+966" + UNIFIED_ON_WA, verified=None)
    with read_session() as s:
        assert s.get(ContactChannel, p["channel_id"]).kind == "unified920"
    connected_account()
    r = admin.post(f"/api/contacts/{p['contact_id']}/channels/{p['channel_id']}/verify")
    assert r.status_code == 200, r.text
    assert r.json()["exists"] is True and r.json()["jid"] == "966920000211@s.whatsapp.net"
    with read_session() as s:
        ch = s.get(ContactChannel, p["channel_id"])
        assert ch.wa_exists is True and ch.wa_jid == "966920000211@s.whatsapp.net"


def test_bulk_check_includes_920_and_rejects_non_phones(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    on = person(admin, "موحد على واتساب", "+966" + UNIFIED_ON_WA, verified=None)
    off = person(admin, "موحد بلا واتساب", "+966" + UNIFIED_OFF_WA, verified=None)
    mail = admin.post(
        "/api/contacts",
        json={
            "full_name": "بريد",
            "company_id": on["company_id"],
            "channels": [{"value_raw": "a@b.example"}],
        },
    ).json()["channels"][0]["id"]
    acc = connected_account()
    body = admin.post(
        "/api/wa/check", json={"channel_ids": [on["channel_id"], off["channel_id"], mail], "account_id": acc}
    ).json()
    by_id = {x["channel_id"]: x for x in body["results"]}
    assert by_id[on["channel_id"]]["exists"] is True
    assert by_id[off["channel_id"]]["exists"] is False
    assert by_id[mail]["error"] == "not_mobile"  # not a phone number at all


def test_email_channel_single_verify_is_refused(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    p = person(admin, "شركة البريد", "0551231239", verified=None)
    contact = admin.post(
        f"/api/contacts/{p['contact_id']}/channels", json={"value_raw": "x@y.example"}
    ).json()
    mail = next(c["id"] for c in contact["channels"] if c["kind"] == "email")
    connected_account()
    r = admin.post(f"/api/contacts/{p['contact_id']}/channels/{mail}/verify")
    assert r.status_code == 400 and err(r) == "not_mobile"


def _audience(admin: TestClient, company_ids: list[str]) -> dict[str, Any]:
    acc = connected_account()
    tpl = admin.post("/api/templates", json={"name": "ت", "body": "أهلًا {{ company.name }}"}).json()
    camp = admin.post(
        "/api/campaigns", json={"name": "ت", "template_id": tpl["id"], "wa_account_ids": [acc]}
    ).json()
    r = admin.post(f"/api/campaigns/{camp['id']}/audience", json={"filter": {"company_ids": company_ids}})
    assert r.status_code == 200, r.text
    return r.json()


def test_a_verified_920_number_joins_a_campaign_audience(admin: TestClient) -> None:
    on = person(admin, "موحد موثق", "+966" + UNIFIED_ON_WA, verified=True)
    unknown = person(admin, "موحد غير مفحوص", "+966920000212", verified=None)
    off = person(admin, "موحد ليس على واتساب", "+966" + UNIFIED_OFF_WA, verified=False)
    out = _audience(admin, [on["company_id"], unknown["company_id"], off["company_id"]])
    assert out["included"] == 1 and out["by_reason"] == {"no_mobile": 2}


def test_preflight_accepts_a_verified_920_channel(admin: TestClient) -> None:
    from app.campaigns.preflight import channel_reasons
    from app.models import Contact

    on = person(admin, "موحد للفحص", "+966" + UNIFIED_ON_WA, verified=True)
    unknown = person(admin, "موحد مجهول", "+966920000213", verified=None)
    with read_session() as s:
        ok = channel_reasons(s, s.get(ContactChannel, on["channel_id"]), s.get(Contact, on["contact_id"]))
        bad = channel_reasons(
            s, s.get(ContactChannel, unknown["channel_id"]), s.get(Contact, unknown["contact_id"])
        )
    assert [r["code"] for r in ok] == []
    assert "not_mobile" in [r["code"] for r in bad]  # an unchecked 920 is not sent to


def test_company_filter_and_today_count_a_verified_920(admin: TestClient) -> None:
    on = person(admin, "موحد في اليوم", "+966" + UNIFIED_ON_WA, verified=True)
    unknown = person(admin, "موحد مجهول اليوم", "+966920000214", verified=None)
    ids = [x["id"] for x in admin.get("/api/companies?has_verified_mobile=true").json()["items"]]
    assert on["company_id"] in ids and unknown["company_id"] not in ids
    lane = admin.get("/api/today").json()["lanes"]["new_to_contact"]
    shown = {x["company_id"]: x["best_channel"] for x in lane}
    assert shown[on["company_id"]]["kind"] == "unified920" and shown[on["company_id"]]["wa_exists"] is True
    assert unknown["company_id"] not in shown
