"""tasks (filters, recurrence, snooze, assign), calendar, ICS export and reminders."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from app.core.time import RIYADH, now_utc
from app.db.session import write_session
from app.models import Notification
from app.services import tasks as tasks_service
from tests.conftest import err
from tests.helpers import company, contact, task


def iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def test_task_crud_defaults_and_validation(admin: TestClient) -> None:
    c = company(admin, name="شركة المدار")
    person = contact(admin, company_id=c["id"])
    t = task(admin, contact_id=person["id"], kind="call", priority="high", due_at="2026-10-05T08:00:00Z")
    assert (
        t["company_id"] == c["id"] and t["company_name"] == "شركة المدار"
    )  # company inferred from the contact
    assert t["assignee_name"] == "المشرف" and t["status"] == "open" and t["kind"] == "call"
    r = admin.patch(
        f"/api/tasks/{t['id']}", json={"title": "اتصال ثانٍ", "priority": "low", "description": "تفاصيل"}
    )
    assert r.json()["title"] == "اتصال ثانٍ" and r.json()["priority"] == "low"
    assert err(admin.post("/api/tasks", json={"title": "x", "kind": "party"})) == "validation"
    assert err(admin.post("/api/tasks", json={"title": "x", "company_id": "nope"})) == "invalid_company"
    assert (
        err(admin.post("/api/tasks", json={"title": "x", "assignee_user_id": "nope"})) == "invalid_assignee"
    )
    assert err(admin.post("/api/tasks", json={"title": "x", "recurrence_rule": "yearly"})) == "validation"
    rows = admin.get(f"/api/audit?entity_type=task&entity_id={t['id']}").json()["items"]
    assert {r["action"] for r in rows} == {"task.create", "task.update"}
    assert admin.delete(f"/api/tasks/{t['id']}").status_code == 204
    assert admin.get(f"/api/tasks/{t['id']}").status_code == 404


def test_task_filters(admin: TestClient, operator: TestClient) -> None:
    now = now_utc()
    c = company(admin)
    late = task(admin, title="متأخرة", due_at=iso(now - timedelta(hours=2)), company_id=c["id"])
    soon = task(admin, title="قريبة", due_at=iso(now + timedelta(hours=2)), kind="demo")
    later = task(admin, title="لاحقة عرض", due_at=iso(now + timedelta(days=3)))
    nodue = task(operator, title="بدون موعد")
    done = task(admin, title="منجزة", due_at=iso(now - timedelta(days=1)))
    admin.post(f"/api/tasks/{done['id']}/complete")

    def ids(query: str) -> list[str]:
        r = admin.get(f"/api/tasks?{query}")
        assert r.status_code == 200, r.text
        return [t["id"] for t in r.json()["items"]]

    assert ids("overdue=1") == [late["id"]]
    assert ids("status=open") == [late["id"], soon["id"], later["id"], nodue["id"]]  # due first, no due last
    assert ids("kind=demo") == [soon["id"]] and ids(f"company_id={c['id']}") == [late["id"]]
    assert ids("q=عرض") == [later["id"]]
    assert set(ids(f"due_from={iso(now)}&due_to={iso(now + timedelta(days=1))}".replace("+", "%2B"))) == {
        soon["id"]
    }
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    assert ids(f"assignee_user_id={op_id}") == [nodue["id"]]
    assert ids("status=done") == [done["id"]]
    items = admin.get("/api/tasks?overdue=1").json()["items"]
    assert items[0]["is_overdue"] is True


def test_complete_daily_recurrence_creates_next_and_activity(admin: TestClient) -> None:
    c = company(admin)
    due = (now_utc() + timedelta(hours=1)).replace(microsecond=0)
    t = task(
        admin,
        company_id=c["id"],
        due_at=iso(due),
        reminder_at=iso(due - timedelta(minutes=30)),
        recurrence_rule="daily",
    )
    r = admin.post(f"/api/tasks/{t['id']}/complete")
    assert r.status_code == 200
    body = r.json()
    assert body["task"]["status"] == "done" and body["task"]["completed_at"]
    nxt = body["next_task"]
    assert nxt["recurrence_rule"] == "daily" and nxt["status"] == "open"
    assert datetime.fromisoformat(nxt["due_at"]) == due + timedelta(days=1)
    assert datetime.fromisoformat(nxt["reminder_at"]) == due + timedelta(days=1) - timedelta(minutes=30)
    acts = admin.get(f"/api/activities?company_id={c['id']}&kind=task_done").json()["items"]
    assert acts and acts[0]["payload_json"]["task_id"] == t["id"]
    # completing twice is a no-op
    assert admin.post(f"/api/tasks/{t['id']}/complete").json()["next_task"] is None
    r = admin.post(f"/api/tasks/{t['id']}/reopen")
    assert r.json()["status"] == "open" and r.json()["completed_at"] is None


def test_next_occurrence_rules() -> None:
    base = datetime(2026, 10, 1, 6, 0, tzinfo=UTC)  # Thursday 09:00 Riyadh
    after = base
    assert tasks_service.next_occurrence(base, "daily", after) == base + timedelta(days=1)
    assert tasks_service.next_occurrence(base, "weekly", after) == base + timedelta(days=7)
    assert tasks_service.next_occurrence(base, "monthly", after) == datetime(2026, 11, 1, 6, 0, tzinfo=UTC)
    jan31 = datetime(2026, 1, 31, 6, 0, tzinfo=UTC)
    assert tasks_service.next_occurrence(jan31, "monthly", jan31) == datetime(2026, 2, 28, 6, 0, tzinfo=UTC)
    # weekdays = Sunday..Thursday: Thursday -> Sunday
    nxt = tasks_service.next_occurrence(base, "weekdays", after)
    assert nxt.astimezone(RIYADH).strftime("%A %H:%M") == "Sunday 09:00"
    # a task far in the past jumps to the first occurrence after now
    old = datetime(2026, 1, 1, 6, 0, tzinfo=UTC)
    now = datetime(2026, 10, 3, 12, 0, tzinfo=UTC)
    assert tasks_service.next_occurrence(old, "daily", now) == datetime(2026, 10, 4, 6, 0, tzinfo=UTC)


def test_snooze_and_assign_with_notification(admin: TestClient, operator: TestClient) -> None:
    t = task(admin, due_at="2026-10-03T08:00:00Z")
    r = admin.post(f"/api/tasks/{t['id']}/snooze", json={"until": "2026-10-04T08:00:00Z"})
    assert r.json()["due_at"].startswith("2026-10-04T08:00") and r.json()["reminder_at"].startswith(
        "2026-10-04T08:00"
    )
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    r = admin.post(f"/api/tasks/{t['id']}/assign", json={"user_id": op_id})
    assert r.json()["assignee_user_id"] == op_id and r.json()["assignee_name"] == "مشغل أول"
    notes = operator.get("/api/notifications").json()["items"]
    assert any(n["kind"] == "task.assigned" and n["link"] == f"/tasks/{t['id']}" for n in notes)
    admin.post(f"/api/tasks/{t['id']}/complete")
    assert (
        err(admin.post(f"/api/tasks/{t['id']}/snooze", json={"until": "2026-10-05T08:00:00Z"}))
        == "task_not_open"
    )
    assert err(admin.post(f"/api/tasks/{t['id']}/assign", json={"user_id": "nope"})) == "invalid_assignee"


def test_calendar_groups_by_riyadh_day(admin: TestClient) -> None:
    # 22:30 UTC on Oct 4 is 01:30 on Oct 5 in Riyadh
    a = task(admin, title="أ", due_at="2026-10-04T22:30:00Z")
    b = task(admin, title="ب", due_at="2026-10-05T06:00:00Z")
    task(admin, title="خارج المدى", due_at="2026-10-09T06:00:00Z")
    task(admin, title="بدون موعد")
    r = admin.get("/api/tasks/calendar?from=2026-10-04&to=2026-10-06")
    assert r.status_code == 200, r.text
    cal = r.json()
    assert cal["from"] == "2026-10-04" and cal["to"] == "2026-10-06"
    days = {d["date"]: [t["id"] for t in d["tasks"]] for d in cal["days"]}
    assert days == {"2026-10-04": [], "2026-10-05": [a["id"], b["id"]], "2026-10-06": []}
    assert admin.get("/api/tasks/calendar?from=2026-10-06&to=2026-10-04").status_code == 422


def test_ics_export_is_valid_icalendar(admin: TestClient) -> None:
    c = company(admin, name="شركة, النخبة; للتطوير")
    long_title = "متابعة عرض السعر مع مدير المشاريع وتأكيد موعد العرض التوضيحي على مشروع الواجهة البحرية"
    t = task(
        admin,
        title=long_title,
        company_id=c["id"],
        due_at="2026-10-05T06:00:00Z",
        reminder_at="2026-10-05T05:30:00Z",
        description="سطر أول\nسطر ثانٍ",
        priority="high",
    )
    task(admin, title="بدون موعد")
    done = task(admin, title="منجزة", due_at="2026-10-05T06:00:00Z")
    admin.post(f"/api/tasks/{done['id']}/complete")
    r = admin.get("/api/tasks/calendar.ics")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    raw = r.content
    text = raw.decode("utf-8")
    assert text.startswith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n") and text.endswith("END:VCALENDAR\r\n")
    assert "\n" not in text.replace("\r\n", "")  # CRLF only
    for line in raw.split(b"\r\n"):
        assert len(line) <= 75  # octets, folded
    unfolded = text.replace("\r\n ", "")
    assert unfolded.count("BEGIN:VEVENT") == 1 and unfolded.count("END:VEVENT") == 1
    assert f"UID:{t['id']}@salesai" in unfolded
    assert "DTSTART:20261005T060000Z" in unfolded and "DTEND:20261005T063000Z" in unfolded
    assert "SUMMARY:" + long_title in unfolded and "PRIORITY:1" in unfolded
    assert "TRIGGER;VALUE=DATE-TIME:20261005T053000Z" in unfolded
    assert "شركة\\, النخبة\\; للتطوير" in unfolded and "سطر أول\\nسطر ثانٍ" in unfolded


def test_ics_fold_never_splits_utf8() -> None:
    line = "SUMMARY:" + "ع" * 100
    folded = tasks_service.ics_fold(line)
    for part in folded.split("\r\n"):
        assert len(part.encode("utf-8")) <= 75
        part.encode("utf-8").decode("utf-8")
    assert folded.replace("\r\n ", "") == line


def test_reminders_and_overdue_notify_once(admin: TestClient, operator: TestClient) -> None:
    now = now_utc()
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    rem = task(
        admin,
        title="تذكير",
        assignee_user_id=op_id,
        due_at=iso(now + timedelta(hours=3)),
        reminder_at=iso(now - timedelta(minutes=1)),
    )
    late = task(admin, title="متأخرة", due_at=iso(now - timedelta(minutes=5)))
    task(
        admin, title="لاحقاً", reminder_at=iso(now + timedelta(hours=1)), due_at=iso(now + timedelta(hours=2))
    )
    with write_session() as s:
        assert tasks_service.run_reminders(s) == {"reminders": 1, "overdue": 1}
    with write_session() as s:
        assert tasks_service.run_reminders(s) == {"reminders": 0, "overdue": 0}
    op_notes = operator.get("/api/notifications").json()["items"]
    assert any(n["kind"] == "task.reminder" and n["link"] == f"/tasks/{rem['id']}" for n in op_notes)
    admin_notes = admin.get("/api/notifications").json()["items"]
    assert any(n["kind"] == "task.overdue" and n["link"] == f"/tasks/{late['id']}" for n in admin_notes)
    # snoozing re-arms the reminder: it fires again once the new time has passed
    admin.post(f"/api/tasks/{rem['id']}/snooze", json={"until": iso(now + timedelta(hours=4))})
    with write_session() as s:
        assert tasks_service.run_reminders(s, now + timedelta(minutes=30)) == {"reminders": 0, "overdue": 0}
    with write_session() as s:
        # rem (re-armed) and the later task: both remind, and both are overdue (rem due moved to +4 h)
        assert tasks_service.run_reminders(s, now + timedelta(hours=4, minutes=1)) == {
            "reminders": 2,
            "overdue": 2,
        }
    with write_session() as s:
        rows = s.query(Notification).filter(Notification.kind == "task.reminder").all()
    assert sorted(n.link for n in rows).count(f"/tasks/{rem['id']}") == 2 and len(rows) == 3
