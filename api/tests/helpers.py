"""Shared helpers for the tests (no tests here)."""

from __future__ import annotations

import io
from typing import Any

from fastapi.testclient import TestClient
from openpyxl import Workbook


def company(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/companies", json={"name": "شركة اختبار", **fields})
    assert r.status_code == 201, r.text
    return r.json()


def contact(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/contacts", json={"full_name": "محمد أحمد", **fields})
    assert r.status_code == 201, r.text
    return r.json()


def deal(client: TestClient, company_id: str, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/deals", json={"company_id": company_id, **fields})
    assert r.status_code == 201, r.text
    return r.json()


def task(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/tasks", json={"title": "اتصال متابعة", **fields})
    assert r.status_code == 201, r.text
    return r.json()


def pipeline(client: TestClient) -> dict[str, Any]:
    pipelines = client.get("/api/pipelines").json()
    return next(p for p in pipelines if p["is_default"])


def stage(client: TestClient, name: str) -> dict[str, Any]:
    return next(s for s in pipeline(client)["stages"] if s["name"] == name)


def workbook_bytes(
    headers: list[Any],
    rows: list[list[Any]],
    *,
    sheet: str = "Leads",
    preamble: list[list[Any]] | None = None,
    extra_sheets: dict[str, list[list[Any]]] | None = None,
) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet
    for row in preamble or []:
        ws.append(row)
    ws.append(headers)
    for row in rows:
        ws.append(row)
    notes = wb.create_sheet("Notes")
    notes["A1"] = "Methodology"
    notes["A2"] = "No company data here"
    for name, sheet_rows in (extra_sheets or {}).items():
        extra = wb.create_sheet(name)
        for row in sheet_rows:
            extra.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def upload_workbook(client: TestClient, data: bytes, name: str = "leads.xlsx") -> dict[str, Any]:
    r = client.post("/api/imports/upload", files={"file": (name, data, XLSX_MIME)})
    assert r.status_code == 201, r.text
    return r.json()
