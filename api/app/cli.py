"""Command line: ``uv run python -m app.cli <command>``.

create-admin --name NAME --email EMAIL --password PASSWORD
export-openapi [PATH]          (default: api/openapi.json)
migrate                        (alembic upgrade head)
reset-login-throttle           (clears the running API's in-memory login throttle)
reindex                        (rebuild the FTS tables from the base tables)
import-leads XLSX [--tag T] [--mode append|update_and_append|review] [--no-audit-sheets]
backup [--reason R]            (zip: database, attachments, knowledge, gateway auth)
restore ZIP | --prepared       (swap the database while the server is stopped; safety backup first)
seed-demo                      (fill an EMPTY database with a fictional sales team)
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from app.core.config import get_settings


def _utf8_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
        except (AttributeError, ValueError):
            pass


def cmd_migrate(_: argparse.Namespace) -> int:
    from app.db import session as db_session

    settings = get_settings()
    settings.ensure_dirs()
    db_session.configure(settings)
    db_session.run_migrations(settings)
    print(f"database migrated to head: {settings.db_path} (revision {db_session.current_revision()})")
    return 0


def cmd_create_admin(args: argparse.Namespace) -> int:
    from pydantic import ValidationError

    from app.core.errors import AppError
    from app.db import session as db_session
    from app.models.enums import Role
    from app.schemas.auth import UserCreateIn
    from app.services import users
    from app.services.seed import seed_reference_data

    settings = get_settings()
    settings.ensure_dirs()
    db_session.configure(settings)
    db_session.run_migrations(settings)
    try:
        data = UserCreateIn(name=args.name, email=args.email, password=args.password, role=Role.admin)
    except ValidationError as exc:
        for err in exc.errors():
            print(f"error: {'.'.join(str(x) for x in err['loc'])}: {err['msg']}", file=sys.stderr)
        return 2
    try:
        with db_session.write_session() as session:
            seed_reference_data(session, settings.model)
            user = users.create_user(session, None, data)
            user_id, email = user.id, user.email
    except AppError as exc:
        print(f"error: {exc.code}: {exc.message_ar}", file=sys.stderr)
        return 1
    print(f"admin created: {email} ({user_id})")
    return 0


def cmd_export_openapi(args: argparse.Namespace) -> int:
    from app.main import create_app, write_openapi

    settings = get_settings()
    settings.log_to_stdout = False
    path = Path(args.path) if args.path else settings.openapi_path
    app = create_app(settings)
    changed = write_openapi(app, path)
    print(f"{'wrote' if changed else 'unchanged'}: {path}")
    return 0


def cmd_reset_login_throttle(_: argparse.Namespace) -> int:
    settings = get_settings()
    marker = settings.throttle_reset_path
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text("reset\n", encoding="utf-8")
    import os
    import time

    now = time.time()
    os.utime(marker, (now, now))
    settings.throttle_state_path.unlink(missing_ok=True)  # the persisted counters (API stopped or running)
    print("login throttle reset requested (the running API clears its counters on the next login attempt)")
    return 0


def cmd_reindex(_: argparse.Namespace) -> int:
    from app.db import fts
    from app.db import session as db_session

    settings = get_settings()
    db_session.configure(settings)
    db_session.run_migrations(settings)
    with db_session.write_session() as session:
        counts = fts.rebuild_all(session)
    print(f"reindexed: {counts}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="AI Sales CRM API tools")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("create-admin", help="create an admin account")
    p.add_argument("--name", required=True)
    p.add_argument("--email", required=True)
    p.add_argument("--password", required=True)
    p.set_defaults(func=cmd_create_admin)

    p = sub.add_parser("export-openapi", help="write the OpenAPI document")
    p.add_argument("path", nargs="?")
    p.set_defaults(func=cmd_export_openapi)

    p = sub.add_parser("migrate", help="alembic upgrade head")
    p.set_defaults(func=cmd_migrate)

    p = sub.add_parser("reset-login-throttle", help="clear login throttling in the running API")
    p.set_defaults(func=cmd_reset_login_throttle)

    p = sub.add_parser("reindex", help="rebuild the full-text search tables")
    p.set_defaults(func=cmd_reindex)
    _add_data_commands(sub)
    return parser


# --------------------------------------------------------------------------------------------------------
# import-leads, backup, restore
# --------------------------------------------------------------------------------------------------------
def _cli_ctx(session):  # type: ignore[no-untyped-def]
    """Act as the first active admin when there is one (audit shows a name), else as the system."""

    from sqlalchemy import select

    from app.core.deps import Ctx
    from app.models.identity import User

    admin = session.scalar(
        select(User).where(User.role == "admin", User.is_active.is_(True)).order_by(User.created_at)
    )
    return Ctx(user_id=admin.id if admin else None, ip="cli", role="admin")


def cmd_import_leads(args: argparse.Namespace) -> int:
    import json

    from sqlalchemy import func, select

    from app.core.errors import AppError
    from app.db import session as db_session
    from app.models import Company, Contact, ContactChannel, EntityTag, Tag
    from app.schemas.imports import CommitIn
    from app.services import imports, pipelines
    from app.services.seed import seed_reference_data

    settings = get_settings()
    settings.ensure_dirs()
    source = Path(args.xlsx)
    if not source.is_file():
        print(f"error: file not found: {source}", file=sys.stderr)
        return 2
    db_session.configure(settings)
    db_session.run_migrations(settings)
    with db_session.write_session() as session:
        seed_reference_data(session, settings.model)
        pipelines.seed_sales_reference(session)
    try:
        with db_session.write_session() as session:
            ctx = _cli_ctx(session)
            imp, analysis = imports.register_file(session, ctx, source, source.name)
            import_id = imp.id
        print(f"analysed: sheet={analysis.suggested_sheet} header_row={analysis.suggested_header_row}")
        print(f"mapping: {json.dumps(analysis.suggested_mapping, ensure_ascii=False)}")
        body = CommitIn(
            mode=args.mode,
            tag=args.tag,
            merge_audit_sheets=False if args.no_audit_sheets else None,
        )
        try:
            from app.services import backups

            backup = backups.create("pre-import")  # before the write lock
            with db_session.write_session() as session:
                out = imports.commit(
                    session, _cli_ctx(session), import_id, body, backup_path=str(backup.path)
                )
        except Exception as exc:
            with db_session.write_session() as session:
                imports.mark_failed(session, import_id, f"{type(exc).__name__}: {exc}")
            raise
    except AppError as exc:
        print(f"error: {exc.code}: {exc.message_ar} {exc.detail or ''}", file=sys.stderr)
        return 1
    summary = out.model_dump(exclude={"warnings"})
    print("import: " + json.dumps(summary, ensure_ascii=False))
    for w in out.warnings[:40]:
        print(f"  warning row {w.row} [{w.code}] {w.field or ''}: {w.message_ar}")
    if len(out.warnings) > 40:
        print(f"  ... {len(out.warnings) - 40} more warnings")
    with db_session.read_session() as s:
        total = s.scalar(select(func.count(Company.id)).where(Company.is_archived.is_(False)))
        with_phone = s.scalar(
            select(func.count(Company.id)).where(
                Company.general_phone.is_not(None), Company.general_phone != ""
            )
        )
        general = s.scalar(
            select(func.count(Contact.id)).where(Contact.full_name == imports.GENERAL_CONTACT_NAME)
        )
        kinds = dict(
            s.execute(
                select(ContactChannel.kind, func.count(ContactChannel.id))
                .where(ContactChannel.source == "import")
                .group_by(ContactChannel.kind)
            ).all()
        )
        tag = s.scalar(select(Tag).where(Tag.name == imports.FIRST_CAMPAIGN_TAG))
        tagged = (
            s.scalar(
                select(func.count(EntityTag.id)).where(
                    EntityTag.tag_id == tag.id, EntityTag.entity_type == "company"
                )
            )
            if tag
            else 0
        )
        print(f"companies (active): {total}")
        print(f"audit classes: {json.dumps(imports.class_counts(s), ensure_ascii=False)}")
        print(f"companies with a general phone: {with_phone}")
        print(f"«{imports.GENERAL_CONTACT_NAME}» contacts: {general}; imported channels by kind: {kinds}")
        print(f"«{imports.FIRST_CAMPAIGN_TAG}» tagged companies: {tagged}")
    return 0


def cmd_backup(args: argparse.Namespace) -> int:
    from app.core.errors import AppError
    from app.db import session as db_session
    from app.services import backups

    settings = get_settings()
    settings.ensure_dirs()
    db_session.configure(settings)
    db_session.run_migrations(settings)
    try:
        result = backups.create(args.reason, settings=settings)
    except AppError as exc:
        print(f"error: {exc.code}: {exc.message_ar}", file=sys.stderr)
        return 1
    print(f"backup: {result.path} ({result.path.stat().st_size} bytes) {result.manifest['db']['counts']}")
    if result.mirror_error:
        print(f"warning: mirror copy failed: {result.mirror_error}", file=sys.stderr)
    return 0


def cmd_restore(args: argparse.Namespace) -> int:
    import json

    from app.core.errors import AppError
    from app.services import backups

    if not args.zip and not args.prepared:
        print("error: give a backup zip or --prepared", file=sys.stderr)
        return 2
    settings = get_settings()
    settings.ensure_dirs()
    zip_path = Path(args.zip) if args.zip else None
    if zip_path is not None and not zip_path.is_absolute() and not zip_path.exists():
        candidate = Path(settings.backups_dir) / zip_path
        zip_path = candidate if candidate.exists() else zip_path
    try:
        out = backups.apply_restore(zip_path, settings, prepared=args.prepared, force=args.force)
    except AppError as exc:
        print(f"error: {exc.code}: {exc.message_ar} {exc.detail or ''}", file=sys.stderr)
        return 1
    print("restored: " + json.dumps(out, ensure_ascii=False, default=str))
    return 0


def cmd_seed_demo(_: argparse.Namespace) -> int:
    from app import demo
    from app.db import session as db_session
    from app.services import pipelines
    from app.services.seed import seed_reference_data

    settings = get_settings()
    settings.ensure_dirs()
    db_session.configure(settings)
    db_session.run_migrations(settings)
    try:
        with db_session.write_session() as session:
            seed_reference_data(session, settings.model)
            pipelines.seed_sales_reference(session)
            counts = demo.seed_demo(session, root=settings.root)
    except demo.DemoError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print("demo data: " + ", ".join(f"{n} {name}" for name, n in counts.items()))
    print(f"sign in: {demo.ADMIN_EMAIL} or {demo.OPERATOR_EMAIL}, password {demo.DEMO_PASSWORD}")
    return 0


def _add_data_commands(sub: argparse._SubParsersAction) -> None:  # type: ignore[type-arg]
    p = sub.add_parser("import-leads", help="import a leads workbook with the default mapping")
    p.add_argument("xlsx")
    p.add_argument("--tag", default=None, help="tag every created company")
    p.add_argument("--mode", default="append", choices=["append", "update_and_append", "review"])
    p.add_argument(
        "--no-audit-sheets", action="store_true", help="do not merge التدقيق_النهائي / الحملة_الأولى"
    )
    p.set_defaults(func=cmd_import_leads)

    p = sub.add_parser("backup", help="create a backup zip now")
    p.add_argument("--reason", default="manual")
    p.set_defaults(func=cmd_backup)

    p = sub.add_parser("restore", help="restore a backup zip (server stopped); safety backup first")
    p.add_argument("zip", nargs="?", help="backup zip (path or name in data\\backups)")
    p.add_argument(
        "--prepared", action="store_true", help="use data\\crm.restored.sqlite prepared by the API"
    )
    p.add_argument("--force", action="store_true", help="skip the running-server check")
    p.set_defaults(func=cmd_restore)

    p = sub.add_parser("seed-demo", help="fill an empty database with a fictional sales team")
    p.set_defaults(func=cmd_seed_demo)


def main(argv: list[str] | None = None) -> int:
    _utf8_stdout()
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
