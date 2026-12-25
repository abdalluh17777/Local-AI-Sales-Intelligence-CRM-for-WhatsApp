"""Demo data: ``uv run python -m app.cli seed-demo``.

Fills an EMPTY database with a fictional sales team, so the CRM can be explored (and photographed) without real
customers. Every company, person, number and e-mail address here is invented: names are made up, the numbers
are in the unassigned-looking ``05 0000 1xxx`` block and the addresses use the reserved ``.example`` domain.

Dates are relative to today, so lanes such as «متأخر» and «اليوم» always have content. The content is
deterministic (fixed seed). A database that already has companies is refused.
"""

from __future__ import annotations

import json
import random
from datetime import datetime, time, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.normalize import normalize_company_name, normalize_person_name
from app.core.security import hash_password
from app.core.time import RIYADH, ensure_utc, is_business_day, now_utc, riyadh_today
from app.db import fts
from app.models import Company, Contact, ContactChannel, EntityTag, Tag
from app.models.ai import AiJob, AiSuggestion
from app.models.campaigns import (
    Campaign,
    CampaignRecipient,
    Sequence,
    SequenceStep,
    Template,
    TemplateVariant,
)
from app.models.deals import Deal, Pipeline, PipelineStage
from app.models.identity import Shift, User
from app.models.system import Notification
from app.models.timeline import Activity, Note, Task
from app.models.whatsapp import Blocklist, Conversation, Message, WaAccount

ADMIN_EMAIL = "admin@salesai.example"
OPERATOR_EMAIL = "operator@salesai.example"
DEMO_PASSWORD = "Demo#2026"

# name, city, audit class, project, units, phase
COMPANIES = [
    ("شركة نوران الوادي للتطوير العقاري", "الرياض", "A1", "حي نوران السكني", 180, "التشطيبات النهائية"),
    ("شركة سنابل المدى العقارية", "جدة", "A1", "أبراج سنابل", 240, "قبل التسليم"),
    ("شركة رمال الأفق للتطوير", "الخبر", "A1", "فلل رمال الشاطئ", 64, "تسليم المرحلة الأولى"),
    ("مؤسسة ضفاف البيان للمقاولات", "الرياض", "A2", "مجمع ضفاف", 48, "الهيكل الإنشائي"),
    ("شركة غيمة للاستثمار العقاري", "المدينة المنورة", "A2", "غيمة رزيدنس", 72, "التشطيب"),
    ("شركة مدارج النخيل العقارية", "بريدة", "A1", "روضة المدارج", 110, "التسليم"),
    ("شركة أروقة الساحل للتطوير", "الدمام", "A1", "أروقة ستي", 156, "التشطيبات النهائية"),
    ("شركة بيت السدرة العقارية", "الرياض", "B", "سدرة تاون", 36, "أعمال الأساسات"),
    ("شركة لؤلؤة الربيع للتطوير", "جدة", "A2", "ربيع هايتس", 90, "الهيكل الإنشائي"),
    ("مجموعة وتد العمرانية", "الرياض", "E", "وتد بارك", 620, "عدة مراحل"),
    ("شركة خيوط الشمس العقارية", "أبها", "B", "شمس الجبل", 28, "التشطيب"),
    ("شركة مرافئ الحلم للإسكان", "ينبع", "A2", "مرافئ بلازا", 84, "قبل التسليم"),
    ("شركة تلال الزمرد للتطوير", "الطائف", "A2", "تلال الورد", 58, "التشطيب"),
    ("شركة نبض العمارة الحديثة", "الرياض", "A1", "نبض 14", 132, "التسليم"),
    ("شركة ظلال الواحة العقارية", "الأحساء", "B", "ظلال فيلج", 40, "أعمال الأساسات"),
    ("شركة قناديل الشرق للتطوير", "الدمام", "A1", "قناديل البحر", 118, "التشطيبات النهائية"),
    ("مؤسسة ركن البناء الأنيق", "حائل", "C", "", 0, ""),
    ("شركة أشرعة المدينة العقارية", "جدة", "A1", "أشرعة 7", 204, "تسليم المرحلة الثانية"),
    ("شركة سحابة الإعمار", "تبوك", "C", "", 0, ""),
    ("شركة بصمة المسكن للتطوير", "الرياض", "A2", "بصمة ليفنج", 76, "الهيكل الإنشائي"),
    ("شركة فجر الديار العقارية", "مكة المكرمة", "A1", "ديار الفجر", 144, "التشطيب"),
    ("شركة نقوش الرخام للاستثمار", "الخبر", "B", "نقوش تاور", 52, "التشطيب"),
    ("شركة مسارات الغد العمرانية", "الرياض", "A1", "مسارات ووك", 168, "قبل التسليم"),
    ("شركة زهر اللوتس العقارية", "جازان", "X", "", 0, "متوقف"),
    ("شركة وادي الخزامى للتطوير", "الرياض", "A1", "خزامى ريزيدنس", 126, "التشطيبات النهائية"),
    ("شركة منارة السواحل العقارية", "جدة", "A1", "منارة البحر", 98, "قبل التسليم"),
    ("شركة أفنان الروضة للإسكان", "الدمام", "A2", "أفنان فيلاز", 66, "التشطيب"),
    ("شركة دروب الحجاز للتطوير", "المدينة المنورة", "A2", "دروب هايتس", 54, "الهيكل الإنشائي"),
]
REGIONS = {
    "الرياض": "الرياض",
    "بريدة": "القصيم",
    "حائل": "حائل",
    "تبوك": "تبوك",
    "أبها": "عسير",
    "جازان": "جازان",
    **dict.fromkeys(("جدة", "الطائف", "مكة المكرمة"), "مكة المكرمة"),
    **dict.fromkeys(("الخبر", "الدمام", "الأحساء"), "الشرقية"),
    **dict.fromkeys(("المدينة المنورة", "ينبع"), "المدينة المنورة"),
}
NEXT_STEP = {
    "A1": "رسالة أولى إلى مدير المشاريع، ثم عرض توضيحي على المشروع نفسه",
    "A2": "رسالة أولى، ثم سؤال عن موعد التسليم",
    "B": "تأهيل هاتفي قبل أي رسالة",
    "C": "متابعة ربع سنوية",
    "E": "لقاء مع الإدارة لترتيب حساب مؤسسي",
    "X": "لا تواصل",
}
REASON = {
    "A1": "مشروع قائم قريب من التسليم وجهة اتصال مباشرة",
    "A2": "مشروع قائم، وموعد التسليم بعد أشهر",
    "B": "مشروع في مراحله الأولى",
    "C": "لا يوجد مشروع قائم",
    "E": "حجم كبير وعدة مشاريع متزامنة",
    "X": "المشروع متوقف",
}
DECISION = {
    "A1": "استهداف فوري",
    "A2": "استهداف",
    "B": "تأهيل أولًا",
    "C": "انتظار",
    "E": "حساب مؤسسي",
    "X": "استبعاد",
}
PEOPLE = [
    ("م. فهد الراشدي", "مدير المشاريع"),
    ("أ. نورة الهاشم", "مديرة خدمة العملاء"),
    ("م. ماجد السلمان", "مدير الإنشاءات"),
    ("م. ريم الناصر", "مديرة الجودة"),
    ("أ. خالد العمري", "المدير العام"),
    ("م. سلطان البدر", "مدير المشاريع"),
    ("أ. هند الفارس", "مديرة ما بعد البيع"),
    ("م. تركي الجابر", "مدير الموقع"),
    ("أ. لمى الصالح", "مديرة العمليات"),
    ("م. بندر الخالد", "مدير التطوير"),
]

# company index -> (state, intent, thread). Outbound lines without a body use the campaign's opening message.
Line = tuple[str, float, str]  # direction, hours after the opening, text
THREADS: dict[int, tuple[str, str | None, list[Line]]] = {
    0: (
        "engaged",
        "wants_demo",
        [
            (
                "in",
                1.2,
                "وعليكم السلام، حياك الله. عندنا مشروع حي نوران في التشطيبات النهائية، ونتابع الملاحظات على إكسل",
            ),
            (
                "out",
                1.6,
                "حياك الله مهندس فهد. في معمار لكل ملاحظة مسؤول وموعد، ولا تُغلق إلا بدليل إصلاح. كم مقاولًا يعمل معكم في المشروع؟",
            ),
            (
                "in",
                2.4,
                "أربعة مقاولين و180 وحدة. ممكن نشوف عرض على المشروع نفسه؟ يناسبني الأربعاء الساعة 11",
            ),
        ],
    ),
    1: (
        "engaged",
        "wants_price",
        [
            ("in", 3.0, "أهلًا، كم تكلفة الاشتراك لـ 240 وحدة؟"),
            (
                "out",
                3.5,
                "أهلًا بك أستاذة نورة. الخطة المحترفة حتى 400 وحدة نشطة: 2,750 ر.س شهريًا، أي 33,000 ر.س سنويًا، والسعر النهائي ما يُتفق عليه في العقد.",
            ),
            ("in", 5.0, "ممتاز، أرسل لي عرض سعر رسمي وأعرضه على الإدارة"),
        ],
    ),
    2: (
        "replied",
        "redirect_to",
        [("in", 4.1, "السلام عليكم، المسؤول عن التسليم زميلتي م. ريم الناصر مديرة الجودة، رقمها 0500001299")],
    ),
    5: (
        "replied",
        "question",
        [("in", 2.2, "هل يستطيع المقاول رفع صور الإصلاح بنفسه؟")],
    ),
    6: (
        "engaged",
        "interested",
        [
            ("in", 6.0, "الموضوع مهم لنا، التسليم بعد شهرين"),
            (
                "out",
                6.4,
                "مبارك مقدمًا مهندس ماجد. هل يناسبكم اتصال قصير هذا الأسبوع لنفهم طريقة الاستلام الحالية؟",
            ),
        ],
    ),
    8: (
        "replied",
        "not_now",
        [("in", 20.0, "شكرًا لكم، المشروع ما زال في الهيكل. تواصلوا معنا بعد ثلاثة أشهر")],
    ),
    13: (
        "engaged",
        "wants_details",
        [
            ("in", 1.0, "ممكن تفاصيل عن محاضر الاستلام؟"),
            (
                "out",
                1.4,
                "بكل سرور. لكل مرحلة قائمة فحص ومحضر PDF بهوية شركتكم ورمز QR للتحقق، ولا يُعتمد إلا بمسار تحددونه أنتم.",
            ),
            ("in", 1.9, "جميل، أرسلوا لي نموذج محضر"),
        ],
    ),
    12: ("opted_out", "opt_out", [("in", 9.0, "توقف")]),
    15: ("replied", "wants_details", [("in", 7.5, "أرسل لي نبذة مختصرة على الإيميل لو تكرمت")]),
    17: ("replied", "interested", [("in", 2.8, "حياكم الله، أنا الشخص المناسب. تفضلوا")]),
}
SILENT = (4, 11, 19, 22)  # campaign recipients who have not answered
SECOND_BATCH = (0, 1, 2, 5, 13, 17, 19, 22)  # companies of the second campaign (last business day)

OPENING = (
    "السلام عليكم ورحمة الله وبركاته،\nتحية طيبة لفريق {name}، وحياكم الله.\n\n"
    "معكم سارة من منصة «معمار» لتنظيم تسليم الوحدات ومتابعة ملاحظات العملاء وطلبات الصيانة والضمان.\n\n"
    "هل أنتم الشخص المناسب للحديث عن الاستلام في مشروع {project}؟\n"
    "وإن لم يناسبكم الموضوع، يكفي الرد بكلمة «توقف»."
)

# company index, stage name, plan, age in days, expected close (days from now), lost reason
DEALS = [
    (0, "عرض/ديمو", "professional", 9, 12, None),
    (1, "عرض سعر", "professional", 12, 6, None),
    (5, "تأهيل", "basic", 8, 25, None),
    (6, "رد مهتم", "professional", 6, 40, None),
    (13, "عرض/ديمو", "professional", 24, 18, None),
    (15, "رد مهتم", "basic", 5, 45, None),
    (17, "تأهيل", "professional", 4, 30, None),
    (22, "تم التواصل", "professional", 3, 50, None),
    (20, "تفاوض", "trial", 30, 20, None),
    (9, "تفاوض", "professional", 26, 8, None),
    (3, "تأهيل", "basic", 14, 35, None),
    (10, "مكسوبة", "basic", 48, None, None),
    (21, "مكسوبة", "professional", 40, None, None),
    (7, "مفقودة", "basic", 35, None, "الوقت غير مناسب"),
    (14, "مفقودة", "basic", 28, None, "السعر مرتفع"),
]
STAGE_LIFECYCLE = {"مكسوبة": "customer", "مفقودة": "lost"}

TASKS = [  # title, kind, priority, company index, days from today, hour
    ("إرسال عرض سعر رسمي للخطة المحترفة", "send", "high", 1, 0, 11),
    ("تجهيز العرض التوضيحي على مشروع حي نوران", "demo", "high", 0, 0, 14),
    ("التواصل مع م. ريم بعد الإحالة", "followup", "high", 2, 0, 15),
    ("مكالمة تأهيل: عدد الوحدات والمقاولين", "call", "medium", 17, 1, 10),
    ("إرسال نموذج محضر استلام", "send", "medium", 13, 1, 12),
    ("متابعة بعد عدم الرد", "followup", "medium", 4, -1, 10),
    ("إرسال نبذة بالبريد", "send", "medium", 15, -1, 12),
    ("مراجعة بنود العقد مع العميل", "other", "high", 13, 2, 13),
    ("معاودة التواصل بعد ثلاثة أشهر", "followup", "low", 8, 80, 10),
    ("اجتماع متابعة التجربة", "demo", "medium", 20, 4, 11),
]


class DemoError(RuntimeError):
    """The database is not empty."""


def _templates_file(root: Path) -> Path:
    return root / "docs" / "templates" / "opening_templates_v1.json"


def seed_demo(session: Session, *, root: Path) -> dict[str, int]:
    """Insert the demo data set (reference data must exist); returns the row counts."""

    if session.scalar(select(func.count(Company.id))):
        raise DemoError("the database already has companies; demo data goes into an empty database only")

    rng = random.Random(7)
    today = riyadh_today()

    def at(days: int, hour: int, minute: int = 0) -> datetime:
        return ensure_utc(datetime.combine(today + timedelta(days=days), time(hour, minute), RIYADH))

    def business_days_ago(n: int) -> int:
        """Offset of the n-th last business day (today excluded)."""
        offset = 0
        while n:
            offset -= 1
            n -= is_business_day(today + timedelta(days=offset))
        return offset

    def add(row: Any) -> Any:
        session.add(row)
        session.flush()
        return row

    # --- team ------------------------------------------------------------------------------------------
    users = {u.email: u for u in session.scalars(select(User))}
    password = hash_password(DEMO_PASSWORD)
    admin = users.get(ADMIN_EMAIL) or add(
        User(name="سارة المشرفة", email=ADMIN_EMAIL, password_hash=password, role="admin")
    )
    operator = users.get(OPERATOR_EMAIL) or add(
        User(name="ياسر المشغّل", email=OPERATOR_EMAIL, password_hash=password, role="operator")
    )
    for days in range(1, 6):
        d = business_days_ago(days)
        who = operator if days % 2 else admin
        add(
            Shift(
                user_id=who.id,
                started_at=at(d, 9, 30),
                ended_at=at(d, 16, 20),
                handover_note="ردّت سنابل المدى وتنتظر عرض السعر، ونوران الوادي طلبت عرضًا يوم الأربعاء."
                if days == 1
                else "لا أمور معلّقة.",
            )
        )

    # --- companies and contacts ------------------------------------------------------------------------
    tag_now = add(Tag(name="فرصة فورية", color="#0f766e"))
    tag_ref = add(Tag(name="بيانات عرض", color="#6366f1"))
    companies: list[Company] = []
    contacts: list[Contact] = []
    for i, (name, city, audit_class, project, units, phase) in enumerate(COMPANIES):
        created = at(-60 + i, 10, i)
        research = {
            "المشروع/الحالة المختصرة": f"{project}: {units} وحدة، {phase}"
            if project
            else "لا يوجد مشروع معلن",
            "دليل النشاط/المشروع الحديث": f"إعلان على موقع الشركة عن {phase} في {project}"
            if project
            else None,
            "الإجراء البيعي المقترح": NEXT_STEP[audit_class],
            "سبب التصنيف المدقق": REASON[audit_class],
            "المخاطر/النواقص": None if audit_class == "A1" else "موعد التسليم غير معلن",
            "عدد الوحدات": units or None,
            "المرحلة": phase or None,
        }
        c = add(
            Company(
                name=name,
                name_normalized=normalize_company_name(name),
                type="مطور عقاري",
                city=city,
                region=REGIONS.get(city),
                targeting_decision=DECISION[audit_class],
                website=f"https://company{i + 1:02d}.example",
                general_phone=f"01100001{i:02d}",
                general_email=f"info@company{i + 1:02d}.example",
                lifecycle_stage="excluded" if audit_class == "X" else "lead",
                audit_class=audit_class,
                fit_score=float(
                    {"A1": 90, "A2": 76, "B": 61, "C": 40, "E": 70, "X": 10}[audit_class] - i % 7
                ),
                owner_user_id=(admin if i % 2 else operator).id,
                source="بيانات عرض",
                research_json={k: v for k, v in research.items() if v is not None},
                created_at=created,
                created_by=admin.id,
            )
        )
        companies.append(c)
        person, role = PEOPLE[i % len(PEOPLE)]
        mobile = f"0500001{i:03d}"
        k = add(
            Contact(
                company_id=c.id,
                full_name=person,
                name_normalized=normalize_person_name(person),
                role=role,
                is_decision_maker=i % 3 != 1,
                consent_status="implied_b2b",
                preferred_channel="whatsapp",
                source="demo",
                created_at=created,
            )
        )
        contacts.append(k)
        e164 = f"+966{mobile[1:]}"
        add(
            ContactChannel(
                contact_id=k.id,
                kind="mobile",
                value_raw=mobile,
                value_e164=e164,
                value_normalized=e164,
                is_primary=True,
                wa_jid=f"{e164[1:]}@s.whatsapp.net",
                wa_exists=True,
                wa_checked_at=at(-20, 9),
                source="demo",
            )
        )
        mail = f"contact{i + 1:02d}@company{i + 1:02d}.example"
        add(
            ContactChannel(
                contact_id=k.id, kind="email", value_raw=mail, value_normalized=mail, source="demo"
            )
        )
        for tag in [tag_ref, *([tag_now] if audit_class == "A1" else [])]:
            add(EntityTag(tag_id=tag.id, entity_type="company", entity_id=c.id))

    # --- WhatsApp account, templates and campaigns ------------------------------------------------------
    account = add(
        WaAccount(
            label="حساب المبيعات",
            phone_e164="+966500001999",
            status="disconnected",
            daily_cap=50,
            warmup_started_on=today - timedelta(days=30),
            is_default=True,
        )
    )
    templates: list[tuple[Template, list[TemplateVariant]]] = []
    path = _templates_file(root)
    if path.is_file():
        for spec in json.loads(path.read_text(encoding="utf-8"))["templates"]:
            body = spec["variants"][0]["body"]
            t = add(
                Template(
                    name=spec["name"],
                    purpose=spec["purpose"],
                    audience_class=spec["audience_class"],
                    body=body,
                    requires_ai_hook="ai_hook" in body,
                )
            )
            rows = [
                add(TemplateVariant(template_id=t.id, label=v["label"], body=v["body"]))
                for v in spec["variants"]
            ]
            templates.append((t, rows))
    follow_up = add(
        Template(
            name="متابعة قصيرة",
            purpose="followup",
            body="السلام عليكم، أرسلت لكم قبل أيام عن تنظيم الاستلام. متى موعد التسليم القادم في مشروعكم؟",
        )
    )
    if not templates:
        body = "السلام عليكم، معكم فريق معمار. وإن لم يناسبكم الموضوع، يكفي الرد بكلمة «توقف»."
        t = add(Template(name="الرسالة الأولى", purpose="opening", body=body))
        templates.append(
            (t, [add(TemplateVariant(template_id=t.id, label=x, body=body)) for x in ("A", "B")])
        )
    opening, variants = templates[0]

    launch, launch_2 = business_days_ago(4), business_days_ago(1)

    def launched(name: str, day: int) -> Campaign:
        return add(
            Campaign(
                name=name,
                status="completed",
                template_id=opening.id,
                window_start=at(day, 9, 30),
                window_end=at(day, 16, 30),
                wa_account_ids_json=[account.id],
                daily_cap=50,
                min_gap_seconds=90,
                jitter_pct=40,
                dedupe_days=14,
                seed=7,
                launched_at=at(day, 9, 25),
                launched_by=admin.id,
                created_at=at(day - 1, 13),
                created_by=admin.id,
            )
        )

    first_campaign = launched("الحملة الأولى: مشاريع في التشطيب", launch)
    second_campaign = launched("الحملة الثانية: مشاريع قبل التسليم", launch_2)
    add(
        Campaign(
            name="متابعة مشاريع جدة والدمام",
            status="draft",
            template_id=templates[-1][0].id,
            created_at=at(-1, 12),
            created_by=operator.id,
        )
    )
    sequence = add(
        Sequence(name="متابعة من لم يرد", description="خطوتان بعد الرسالة الأولى، وتتوقف عند أي رد.")
    )
    for order, days in enumerate((3, 5)):
        add(
            SequenceStep(sequence_id=sequence.id, step_order=order, delay_days=days, template_id=follow_up.id)
        )

    # --- campaign recipients, conversations and messages ------------------------------------------------
    conversations: dict[int, Conversation] = {}
    now = now_utc()
    targets = sorted([*THREADS, *SILENT], key=lambda i: (i in SECOND_BATCH, i))
    for n, i in enumerate(targets):
        campaign, day = (second_campaign, launch_2) if i in SECOND_BATCH else (first_campaign, launch)
        company, contact = companies[i], contacts[i]
        jid = contact.channels[0].wa_jid or ""
        sent_at = at(day, 9, 32) + timedelta(minutes=23 * (n % 8) + rng.randint(0, 6))
        state, intent, lines = THREADS.get(i, ("awaiting_reply", None, []))
        conversation = add(
            Conversation(
                wa_account_id=account.id,
                contact_channel_id=contact.channels[0].id,
                company_id=company.id,
                contact_id=contact.id,
                wa_jid=jid,
                state=state,
                ai_intent_latest=intent,
                assigned_user_id=company.owner_user_id,
                last_outbound_at=sent_at,
                created_at=sent_at,
            )
        )
        conversations[i] = conversation
        variant = variants[n % len(variants)]
        text = OPENING.format(name=company.name, project=COMPANIES[i][3] or "شركتكم")
        status = "read" if lines or n % 3 else "delivered"
        first = add(
            Message(
                conversation_id=conversation.id,
                direction="outbound",
                wa_message_id=f"DEMO-{i:02d}-0",
                body=text,
                status=status,
                status_at=sent_at + timedelta(minutes=9),
                template_id=opening.id,
                template_variant_id=variant.id,
                campaign_id=campaign.id,
                occurred_at=sent_at,
            )
        )
        add(
            CampaignRecipient(
                campaign_id=campaign.id,
                company_id=company.id,
                contact_id=contact.id,
                contact_channel_id=contact.channels[0].id,
                variant_id=variant.id,
                rendered_text=text,
                preflight_json={"color": "green", "reasons": []},
                status="opted_out" if state == "opted_out" else ("replied" if lines else status),
                send_at=sent_at,
                message_id=first.id,
            )
        )
        add(
            Activity(
                kind="campaign_send",
                company_id=company.id,
                contact_id=contact.id,
                summary=f"رسالة حملة «{campaign.name}»",
                ref_table="messages",
                ref_id=first.id,
                occurred_at=sent_at,
                actor_user_id=admin.id,
            )
        )
        company.lifecycle_stage = "contacted"
        for j, (direction, hours, body) in enumerate(lines, start=1):
            when = min(sent_at + timedelta(hours=hours), now - timedelta(minutes=5 * (len(lines) - j + 1)))
            inbound = direction == "in"
            add(
                Message(
                    conversation_id=conversation.id,
                    direction="inbound" if inbound else "outbound",
                    wa_message_id=f"DEMO-{i:02d}-{j}",
                    body=body,
                    status="read",
                    status_at=when,
                    sent_by_user_id=None if inbound else company.owner_user_id,
                    occurred_at=when,
                )
            )
            add(
                Activity(
                    kind="wa_message",
                    company_id=company.id,
                    contact_id=contact.id,
                    summary=body[:120],
                    payload_json={"direction": "inbound" if inbound else "outbound"},
                    occurred_at=when,
                    actor_user_id=None if inbound else company.owner_user_id,
                )
            )
            if inbound:
                conversation.last_inbound_at = when
            else:
                conversation.last_outbound_at = when
        if lines and lines[-1][0] == "in" and state != "opted_out":
            conversation.unread_count = 1 if i not in (8,) else 0
        if state == "opted_out":
            contact.consent_status = "opted_out"
            contact.opted_out_at = conversation.last_inbound_at
            add(
                Blocklist(
                    value_e164=contact.channels[0].value_e164,
                    wa_jid=jid,
                    reason="رد بكلمة «توقف»",
                    source="opt_out_keyword",
                )
            )
        last = max(t for t in (conversation.last_inbound_at, conversation.last_outbound_at) if t)
        company.research_json = {**(company.research_json or {}), "_last_contact_at": last.isoformat()}
    opening.sent_count = len(targets)
    opening.replied_count = len(THREADS)
    opening.reply_rate = round(len(THREADS) / len(targets), 4)

    # --- AI suggestions waiting for a decision ----------------------------------------------------------
    def suggestions(index: int, rows: list[tuple[str, dict[str, Any]]]) -> None:
        conversation = conversations[index]
        when = conversation.last_inbound_at or now
        job = add(
            AiJob(
                kind="reply_triage",
                status="done",
                model="demo",
                prompt_version="demo",
                latency_ms=2400,
                input_ref_json={"conversation_id": conversation.id},
                output_json={"demo": True},
                started_at=when,
                finished_at=when,
            )
        )
        for kind, payload in rows:
            add(
                AiSuggestion(
                    job_id=job.id,
                    kind=kind,
                    conversation_id=conversation.id,
                    company_id=conversation.company_id,
                    contact_id=conversation.contact_id,
                    payload_json=payload,
                )
            )

    def reply(intent: str, score: int, label: str, text: str) -> tuple[str, dict[str, Any]]:
        return "reply", {
            "source": "reply_triage",
            "intent": intent,
            "interest_score": score,
            "label": label,
            "text": text,
            "flags": [],
        }

    summary = "لديهم 180 وحدة وأربعة مقاولين في مرحلة التشطيبات النهائية، ويطلبون عرضًا على المشروع نفسه يوم الأربعاء."
    conversations[0].ai_summary = summary
    suggestions(
        0,
        [
            reply(
                "wants_demo",
                92,
                "تأكيد الموعد",
                "أبشر مهندس فهد. نؤكد العرض التوضيحي يوم الأربعاء الساعة 11 على مشروع حي نوران. من يحضر معكم من فريق الجودة؟",
            ),
            reply(
                "wants_demo",
                92,
                "تأكيد مع سؤال تحضيري",
                "حياك الله، الأربعاء الساعة 11 مناسب. هل ترسلون لنا قائمة الملاحظات الحالية لنجهز العرض عليها؟",
            ),
            (
                "update",
                {
                    "intent": "wants_demo",
                    "interest_score": 92,
                    "summary": summary,
                    "lifecycle_stage": "opportunity",
                    "deal_stage_hint": "عرض/ديمو",
                    "next_followup_days": 2,
                    "tasks": [{"title": "تجهيز العرض التوضيحي على مشروع حي نوران", "due_in_days": 1}],
                    "new_contact": None,
                    "opt_out": False,
                },
            ),
        ],
    )
    suggestions(
        2,
        [
            reply(
                "redirect_to",
                70,
                "شكر وتحويل",
                "وعليكم السلام، شكرًا جزيلًا على التوجيه. سنتواصل مع المهندسة ريم بخصوص الاستلام. يعطيكم العافية.",
            ),
            (
                "contact",
                {
                    "source": "reply_triage",
                    "new_contact": {
                        "name": "م. ريم الناصر",
                        "role": "مديرة الجودة",
                        "phone": "0500001299",
                        "email": "",
                    },
                    "confidence": 0.8,
                    "existing": [],
                    "interest_score": 70,
                },
            ),
        ],
    )

    for n, i in enumerate((1, 5, 6, 8, 13, 15, 17)):  # already decided: the acceptance report has numbers
        decision = "edited" if n in (1, 4) else ("rejected" if n == 3 else "accepted")
        when = conversations[i].last_inbound_at or now
        add(
            AiSuggestion(
                kind="update",
                conversation_id=conversations[i].id,
                company_id=companies[i].id,
                contact_id=contacts[i].id,
                payload_json={"intent": conversations[i].ai_intent_latest, "interest_score": 60 + 4 * n},
                decision=decision,
                decided_by=companies[i].owner_user_id,
                decided_at=min(when + timedelta(minutes=6 + n), now),
                created_at=when,
            )
        )

    # --- deals, tasks, notes and calls ------------------------------------------------------------------
    pipeline = session.scalar(select(Pipeline).where(Pipeline.is_default.is_(True)))
    stages: dict[str, PipelineStage] = {}
    if pipeline is not None:
        for stage in session.scalars(select(PipelineStage).where(PipelineStage.pipeline_id == pipeline.id)):
            stages[stage.name] = stage
    fallback = sorted(
        (s for s in stages.values() if not s.is_won and not s.is_lost), key=lambda s: s.sort_order
    )
    values = {"basic": 15000.0, "professional": 33000.0, "trial": 8250.0}
    for i, stage_name, plan, age, close_in, lost_reason in DEALS:
        stage = stages.get(stage_name) or fallback[min(len(fallback) - 1, 2)]
        company = companies[i]
        closed = at(-age + 18, 13) if (stage.is_won or stage.is_lost) else None
        talk = conversations.get(i)
        created = at(-age, 11)
        if talk is not None:  # the deal starts from the conversation
            created = min((talk.last_inbound_at or talk.last_outbound_at) + timedelta(minutes=20), now)
        deal = add(
            Deal(
                company_id=company.id,
                primary_contact_id=contacts[i].id,
                pipeline_id=stage.pipeline_id,
                stage_id=stage.id,
                title=f"اشتراك معمار — {company.name}",
                plan=plan,
                value_sar=values[plan],
                probability=stage.probability,
                expected_close_on=today + timedelta(days=close_in) if close_in else None,
                lost_reason=lost_reason,
                won_at=closed if stage.is_won else None,
                lost_at=closed if stage.is_lost else None,
                owner_user_id=company.owner_user_id,
                created_at=created,
                created_by=company.owner_user_id,
            )
        )
        company.lifecycle_stage = STAGE_LIFECYCLE.get(stage_name, "opportunity")
        add(
            Activity(
                kind="stage_change",
                company_id=company.id,
                deal_id=deal.id,
                summary=f"انتقلت الصفقة إلى «{stage.name}»",
                occurred_at=closed or min(created + timedelta(minutes=10), now),
                actor_user_id=company.owner_user_id,
            )
        )
    end_of_day = at(0, 23, 55)
    for k, (title, kind, priority, i, days, hour) in enumerate(TASKS):
        add(
            Task(
                title=title,
                kind=kind,
                priority=priority,
                company_id=companies[i].id,
                contact_id=contacts[i].id,
                due_at=at(days, hour)
                if days
                else min(max(at(0, hour), now + timedelta(hours=k + 1)), end_of_day),
                assignee_user_id=(admin if days <= 0 else operator).id,
                created_by=admin.id,
            )
        )
    for i, days, text in (
        (9, -5, "مكالمة: القرار عند الإدارة المالية، والاجتماع القادم بحضورها."),
        (20, -6, "مكالمة: يفضّلون البدء بتجربة على مبنى واحد."),
        (3, -8, "مكالمة قصيرة: 48 وحدة وثلاثة مقاولين، والمتابعة الحالية على إكسل."),
        (21, -24, "مكالمة: اتفاق على موعد بدء الاشتراك."),
    ):
        add(
            Activity(
                kind="call",
                company_id=companies[i].id,
                contact_id=contacts[i].id,
                summary=text,
                payload_json={"outcome": "answered", "duration_min": rng.randint(3, 12)},
                occurred_at=at(days, 12),
                actor_user_id=companies[i].owner_user_id,
            )
        )
    add(
        Note(
            entity_type="company",
            entity_id=companies[0].id,
            body_md="يهتمون بـ**سرعة إغلاق الملاحظات** قبل موعد التسليم. صاحب القرار: المهندس فهد.",
            is_pinned=True,
            created_by=admin.id,
        )
    )
    add(
        Notification(
            user_id=admin.id,
            kind="reply",
            title="رد جديد من شركة نوران الوادي",
            body="ممكن نشوف عرض على المشروع نفسه؟",
        )
    )

    session.flush()
    fts.rebuild_all(session)
    return {
        "companies": len(companies),
        "contacts": len(contacts),
        "conversations": len(conversations),
        "deals": len(DEALS),
        "tasks": len(TASKS),
    }
