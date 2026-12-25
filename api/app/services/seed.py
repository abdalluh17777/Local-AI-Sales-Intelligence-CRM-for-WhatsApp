"""First-start reference data: default settings and the product catalogue (demo prices)."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.deals import Product
from app.services import settings as settings_service

PRODUCTS = [
    {
        "plan": "basic",
        "name": "الأساسية",
        "monthly_sar": 1250.0,
        "annual_sar": 15000.0,
        "limits_json": {
            "active_units": 100,
            "users": 10,
            "rental_units": 50,
            "maintenance_requests_per_month": 100,
            "storage_gb": 500,
            "projects": "unlimited",
        },
    },
    {
        "plan": "professional",
        "name": "المحترفة",
        "monthly_sar": 2750.0,
        "annual_sar": 33000.0,
        "limits_json": {
            "active_units": 400,
            "users": 20,
            "rental_units": 200,
            "maintenance_requests_per_month": 400,
            "storage_gb": 1000,
            "projects": "unlimited",
        },
    },
    {
        "plan": "enterprise",
        "name": "المؤسسات",
        "monthly_sar": None,
        "annual_sar": None,
        "limits_json": {"pricing": "on_request", "projects": "unlimited"},
    },
    {
        "plan": "trial",
        "name": "تجربة مدفوعة 3 أشهر",
        "monthly_sar": None,
        "annual_sar": None,
        "limits_json": {
            "months": 3,
            "priced_as": "monthly_price_of_chosen_plan",
            "deducted_from_annual_contract": True,
        },
    },
]


def seed_products(session: Session) -> int:
    existing = set(session.scalars(select(Product.plan)))
    added = 0
    for item in PRODUCTS:
        if item["plan"] not in existing:
            session.add(Product(**item, is_active=True))
            added += 1
    return added


def seed_reference_data(session: Session, model_name: str | None = None) -> None:
    settings_service.seed_defaults(session, model_name)
    settings_service.upgrade_defaults(session)
    seed_products(session)
