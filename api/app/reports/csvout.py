"""CSV rendering of the reports (``?format=csv``): UTF-8 with BOM so Excel shows Arabic, Arabic headers,
formula-injection-safe cells (``exports.csv_safe``), one table per report (long format where a report has
several sections: the first column names the section)."""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable
from typing import Any

from fastapi.responses import Response

from app.reports import schemas as s
from app.reports.service import ACTIVITY_METRICS, STEPS, Period
from app.services.attachments import content_disposition
from app.services.exports import csv_safe

STEP_AR = {
    "targeted": "المستهدفون",
    "sent": "أُرسل",
    "delivered": "وصل",
    "read": "قُرئ",
    "replied": "رد",
    "interested": "مهتم",
    "demo": "عرض/ديمو",
    "quote": "عرض سعر",
    "won": "مكسوبة",
}
ACTIVITY_AR = {
    "messages_sent": "رسائل يدوية",
    "replies_handled": "ردود على العملاء",
    "tasks_completed": "مهام منجزة",
    "calls_logged": "مكالمات",
    "activities_total": "كل الأنشطة",
    "suggestions_accepted": "اقتراحات مقبولة",
    "suggestions_edited": "اقتراحات معدّلة",
    "suggestions_rejected": "اقتراحات مرفوضة",
}


def csv_response(name: str, period: Period, headers: list[str], rows: Iterable[list[Any]]) -> Response:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([csv_safe(v) for v in row])
    body = "﻿" + buf.getvalue()
    file_name = f"report_{name}_{period.date_from.isoformat()}_{period.date_to.isoformat()}.csv"
    return Response(
        body.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": content_disposition(file_name)},
    )


def overview_table(o: s.OverviewOut) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = [
        ["الشركات النشطة", "companies_total", o.companies_total],
        ["شركات تم التواصل معها", "contacted_companies", o.contacted_companies],
        ["شركات ردّت", "replied_companies", o.replied_companies],
        ["معدل الرد", "reply_rate", o.reply_rate],
        ["متوسط زمن أول رد (دقيقة)", "avg_first_reply_minutes", o.avg_first_reply_minutes],
        ["محادثات مفتوحة", "conversations_open", o.conversations_open],
        ["صفقات مفتوحة", "deals_open", o.deals_open],
        ["قيمة الصفقات المفتوحة (ر.س)", "deals_open_value_sar", o.deals_open_value_sar],
        ["صفقات مكسوبة", "deals_won.count", o.deals_won.count],
        ["قيمة الصفقات المكسوبة (ر.س)", "deals_won.value_sar", o.deals_won.value_sar],
        ["حملات قيد التشغيل", "campaigns_running", o.campaigns_running],
        ["رسائل مرسلة", "messages_sent", o.messages_sent],
        ["رسائل واردة", "messages_received", o.messages_received],
        ["طلبات إلغاء الاشتراك", "opt_outs", o.opt_outs],
        ["اقتراحات مقبولة", "ai_suggestions.accepted", o.ai_suggestions.accepted],
        ["اقتراحات معدّلة", "ai_suggestions.edited", o.ai_suggestions.edited],
        ["اقتراحات مرفوضة", "ai_suggestions.rejected", o.ai_suggestions.rejected],
        ["اقتراحات معلّقة", "ai_suggestions.pending", o.ai_suggestions.pending],
    ]
    rows += [[f"نية: {i.label_ar}", f"intent.{i.intent}", i.count] for i in o.top_intents]
    return ["المؤشر", "المفتاح", "القيمة"], rows


def funnel_table(o: s.FunnelOut) -> tuple[list[str], list[list[Any]]]:
    headers = ["المجموعة", *(STEP_AR[st] for st in STEPS), "مفقودة"]
    headers += [f"% {STEP_AR[st]}" for st in STEPS[1:]]
    rows = []
    for r in [*o.rows, o.total]:
        values = [getattr(r, st) for st in STEPS] + [r.lost]
        rows.append([r.label, *values, *(r.conversion_pct.get(st) for st in STEPS[1:])])
    return headers, rows


def heatmap_table(o: s.HeatmapOut) -> tuple[list[str], list[list[Any]]]:
    rows = [
        [o.weekdays_ar[d], d, h, o.sent[d][h], o.replies[d][h], o.reply_rate[d][h]]
        for d in range(7)
        for h in range(24)
    ]
    return ["اليوم", "رقم اليوم", "الساعة", "أُرسل", "ردود", "معدل الرد"], rows


def campaigns_table(o: s.CampaignsOut) -> tuple[list[str], list[list[Any]]]:
    headers = [
        "الحملة",
        "الحالة",
        "القالب",
        "تاريخ الإطلاق",
        "المستلمون",
        "أُرسل",
        "وصل",
        "قُرئ",
        "رد",
        "ألغى الاشتراك",
        "فشل",
        "معدل الرد",
        "معدل الإلغاء",
        "أفضل نسخة",
        "متوسط أول رد (دقيقة)",
    ]
    rows = [
        [
            c.name,
            c.status,
            c.template_name,
            c.launched_at,
            c.recipients,
            c.sent,
            c.delivered,
            c.read,
            c.replied,
            c.opted_out,
            c.failed,
            c.reply_rate,
            c.opt_out_rate,
            c.best_variant.label if c.best_variant else None,
            c.avg_first_reply_minutes,
        ]
        for c in o.campaigns
    ]
    return headers, rows


def templates_table(o: s.TemplatesOut) -> tuple[list[str], list[list[Any]]]:
    headers = ["القالب", "الغرض", "النسخة", "أُرسل", "رد", "معدل الرد", "ألغى الاشتراك", "آخر استخدام"]
    rows: list[list[Any]] = []
    for t in o.templates:
        rows.append([t.name, t.purpose, "الكل", t.sent, t.replied, t.reply_rate, t.opted_out, t.last_used_at])
        for v in t.variants:
            rows.append(
                [t.name, t.purpose, v.label, v.sent, v.replied, v.reply_rate, v.opted_out, v.last_used_at]
            )
    return headers, rows


def activity_table(o: s.ActivityOut) -> tuple[list[str], list[list[Any]]]:
    headers = ["المجموعة", *(ACTIVITY_AR[k] for k in ACTIVITY_METRICS), "ساعات الوردية"]
    rows = [[r.label, *(getattr(r, k) for k in ACTIVITY_METRICS), r.shift_hours] for r in [*o.rows, o.total]]
    return headers, rows


def pipeline_table(o: s.PipelineOut) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for st in o.stages:
        rows.append(["المراحل", st.name, st.count, st.value_sar, st.weighted_sar])
    for m in o.by_month:
        rows.append(["مكسوبة شهريًا", m.month, m.won_count, m.won_value_sar, None])
        rows.append(["مفقودة شهريًا", m.month, m.lost_count, m.lost_value_sar, None])
    for r in o.lost_reasons:
        rows.append(["أسباب الخسارة", r.reason, r.count, r.value_sar, None])
    for fm in o.forecast.months:
        rows.append(["التوقعات", fm.month, fm.count, fm.value_sar, fm.weighted_sar])
    for label, b in (("متأخرة", o.forecast.overdue), ("دون تاريخ", o.forecast.unscheduled)):
        rows.append(["التوقعات", label, b.count, b.value_sar, b.weighted_sar])
    rows.append(["الملخص", "متوسط أيام الإغلاق", None, o.avg_days_to_win, None])
    rows.append(["الملخص", "معدل الفوز", None, o.win_rate, None])
    return ["القسم", "البند", "العدد", "القيمة (ر.س)", "القيمة المرجحة (ر.س)"], rows


def response_times_table(o: s.ResponseTimesOut) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for title, dist in (("زمن أول رد من العميل", o.first_reply), ("زمن رد الموظف", o.operator_reply)):
        for b in dist.buckets:
            rows.append([title, b.label_ar, b.count])
        rows.append([title, "دون رد", dist.unanswered])
        rows.append([title, "المتوسط (دقيقة)", dist.avg_minutes])
        rows.append([title, "الوسيط (دقيقة)", dist.median_minutes])
    return ["المقياس", "الفئة", "القيمة"], rows
