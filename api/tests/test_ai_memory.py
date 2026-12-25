"""the knowledge importer (seed, versions on reload), memory CRUD, company notes and the ask box."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

import shutil
from pathlib import Path

from fastapi.testclient import TestClient

from app.ai.memory import FRONTMATTER_RE, META_RE
from app.core.config import Settings, set_settings
from app.main import create_app
from tests.conftest import bootstrap, err, make_settings
from tests.fixtures.fake_ollama import (  # noqa: F401
    KNOWLEDGE_DIR,
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_operator,
    ai_settings,
    create_company,
    fake,
    fake_ollama_server,
    frontmatter_files,
)


def by_key(client: TestClient, **params: object) -> dict[str, dict]:
    r = client.get("/api/memory", params={"include_inactive": True, **params})
    assert r.status_code == 200, r.text
    return {d["key"]: d for d in r.json()["items"]}


def test_startup_imports_every_frontmatter_file(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    files = frontmatter_files()
    assert len(files) >= 19  # product 11, style 4, faq, objections, 3 playbooks
    r = ai_admin.get("/api/memory")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == len(files)
    keys = {d["key"] for d in body["items"]}
    assert keys == {p.relative_to(KNOWLEDGE_DIR).as_posix() for p in files}
    assert "README.md" not in keys
    assert all(d["version"] == 1 and d["is_active"] and d["origin"] == "knowledge" for d in body["items"])


def test_seed_metadata_is_parsed(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    docs = by_key(ai_admin)
    pricing = docs["product/20-plans-and-pricing.md"]
    assert pricing["kind"] == "product" and pricing["priority"] == 1 and "pricing" in pricing["tags"]
    assert pricing["verified_on"] == "2026-01-01" and pricing["source_url"] == "https://memar.example/pricing"
    assert not FRONTMATTER_RE.match(pricing["body_md"]) and not META_RE.match(pricing["body_md"])
    assert pricing["body_md"].startswith("# الخطط والأسعار")
    assert docs["style/forbidden.md"]["source_url"] is None and docs["style/forbidden.md"]["kind"] == "style"
    assert docs["objections/objections.md"]["kind"] == "objection"
    assert (
        docs["playbooks/call-script.md"]["kind"] == "playbook"
        and docs["product/50-glossary.md"]["priority"] == 4
    )
    assert ai_admin.get("/api/memory", params={"kind": "style"}).json()["total"] == 4
    assert ai_admin.get("/api/memory", params={"q": "منصة إيجار"}).json()["total"] >= 2


def test_reload_creates_versions_for_changed_removed_and_new_files(
    tmp_path: Path, template_db: Path, fake: FakeOllama
) -> None:
    knowledge = tmp_path / "knowledge_copy"
    shutil.copytree(KNOWLEDGE_DIR, knowledge)
    settings = make_settings(tmp_path / "root", ollama_url=fake.url, knowledge_dir=knowledge)
    settings.ensure_dirs()
    shutil.copyfile(template_db, settings.db_path)
    with TestClient(create_app(settings)) as c:
        bootstrap(c)
        n = len(by_key(c))
        first = c.post("/api/memory/reload").json()
        assert first["unchanged"] == n and not first["created"] and not first["updated"]
        changed = knowledge / "product" / "40-proof-points.md"
        changed.write_text(changed.read_text(encoding="utf-8") + "\n## إضافة\nسطر جديد.\n", encoding="utf-8")
        (knowledge / "product" / "50-glossary.md").unlink()
        (knowledge / "faq" / "new.md").write_text(
            '---\nkind: faq\ntitle: سؤال جديد\nsource_url: ""\nverified_on: 2026-10-04\npriority: 2\n'
            "tags: [question]\n---\n\n# سؤال\nجواب.\n",
            encoding="utf-8",
        )
        (knowledge / "notes.md").write_text("بلا ترويسة\n", encoding="utf-8")
        report = c.post("/api/memory/reload").json()
        assert report["updated"] == ["product/40-proof-points.md"]
        assert report["deactivated"] == ["product/50-glossary.md"]
        assert report["created"] == ["faq/new.md"] and "notes.md" in report["skipped"]
        assert report["unchanged"] == n - 2
        docs = by_key(c)
        proof = docs["product/40-proof-points.md"]
        assert proof["version"] == 2 and proof["is_active"] and "سطر جديد" in proof["body_md"]
        detail = c.get(f"/api/memory/{proof['id']}").json()
        assert [(v["version"], v["is_active"]) for v in detail["versions"]] == [(2, True), (1, False)]
        assert docs["product/50-glossary.md"]["is_active"] is False
        assert docs["faq/new.md"]["verified_on"] == "2026-10-04"
        again = c.post("/api/memory/reload").json()
        assert not again["updated"] and not again["created"] and not again["deactivated"]
        shutil.copyfile(
            KNOWLEDGE_DIR / "product" / "50-glossary.md", knowledge / "product" / "50-glossary.md"
        )
        back = c.post("/api/memory/reload").json()
        assert back["reactivated"] == ["product/50-glossary.md"]
        assert by_key(c)["product/50-glossary.md"]["is_active"] is True
    set_settings(Settings())


def test_memory_crud_creates_versions(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    r = ai_admin.post(
        "/api/memory",
        json={
            "kind": "faq",
            "title": "سؤال عن الدعم",
            "body_md": "## الدعم\nمجموعة واتساب مخصصة.",
            "tags": ["support", "question"],
            "priority": 2,
        },
    )
    assert r.status_code == 201, r.text
    doc = r.json()
    assert doc["version"] == 1 and doc["tags"] == ["support", "question"] and doc["origin"] == "user"
    r = ai_admin.patch(f"/api/memory/{doc['id']}", json={"body_md": "## الدعم\nنص معدّل.", "priority": 3})
    assert r.status_code == 200, r.text
    v2 = r.json()
    assert (
        v2["version"] == 2 and v2["key"] == doc["key"] and v2["priority"] == 3 and v2["tags"] == doc["tags"]
    )
    detail = ai_admin.get(f"/api/memory/{doc['id']}").json()
    assert [(v["version"], v["is_active"]) for v in detail["versions"]] == [(2, True), (1, False)]
    listed = ai_admin.get("/api/memory", params={"kind": "faq"}).json()["items"]
    assert [d["version"] for d in listed if d["key"] == doc["key"]] == [2]
    r = ai_admin.delete(f"/api/memory/{v2['id']}")
    assert r.status_code == 200 and r.json()["is_active"] is False
    assert doc["key"] not in {d["key"] for d in ai_admin.get("/api/memory").json()["items"]}
    assert doc["key"] in by_key(ai_admin)
    audit = ai_admin.get("/api/audit", params={"entity_type": "memory_document"})
    if audit.status_code == 200:
        actions = {row["action"] for row in audit.json()["items"]}
        assert {"memory.create", "memory.update", "memory.delete"} <= actions


def test_editing_a_seed_document_survives_an_unchanged_reload(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    doc = by_key(ai_admin)["product/00-overview.md"]
    ai_admin.patch(f"/api/memory/{doc['id']}", json={"body_md": "# نظرة عامة\nنص الفريق."})
    report = ai_admin.post("/api/memory/reload").json()
    assert "product/00-overview.md" not in report["updated"]
    assert by_key(ai_admin)["product/00-overview.md"]["body_md"] == "# نظرة عامة\nنص الفريق."


def test_company_notes_routes_and_validation(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    r = ai_admin.post(
        f"/api/companies/{company['id']}/memory",
        json={"title": "من المكالمة", "body_md": "مدير المشاريع يفضل التواصل بعد العصر."},
    )
    assert r.status_code == 201, r.text
    note = r.json()
    assert note["kind"] == "company_note" and note["company_id"] == company["id"] and note["priority"] == 2
    listed = ai_admin.get(f"/api/companies/{company['id']}/memory").json()
    assert listed["total"] == 1 and listed["items"][0]["id"] == note["id"]
    bundle = ai_admin.get("/api/memory/bundle", params={"job": "opening_drafts", "company_id": company["id"]})
    assert bundle.status_code == 200 and "يفضل التواصل بعد العصر" in bundle.json()["text"]
    bad = ai_admin.post("/api/memory", json={"kind": "company_note", "title": "x", "body_md": "y"})
    assert bad.status_code == 422 and err(bad) == "company_required"
    bad = ai_admin.post(
        "/api/memory", json={"kind": "product", "title": "x", "body_md": "y", "company_id": company["id"]}
    )
    assert bad.status_code == 422 and err(bad) == "company_not_allowed"
    assert ai_admin.get("/api/companies/nope/memory").status_code == 404


def test_memory_auth_and_admin_only_reload(ai_operator, ai_app, fake: FakeOllama) -> None:  # noqa: ANN001
    anon = TestClient(ai_app)
    assert anon.get("/api/memory").status_code == 401
    assert anon.post("/api/memory/ask", json={"question": "هل تربطون بمنصة إيجار؟"}).status_code == 401
    assert ai_operator.get("/api/memory").status_code == 200
    r = ai_operator.post("/api/memory/reload")
    assert r.status_code == 403 and err(r) == "forbidden"


def test_ask_memory_answers_from_boundaries(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    r = ai_admin.post("/api/memory/ask", json={"question": "هل تربطون بمنصة إيجار؟"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["job"]["kind"] == "objection_answer" and body["job"]["status"] == "done"
    out = body["output"]
    assert out["answer"].startswith("لا") and out["needs_team"] is False
    assert out["cited_facts"] and all(f["supported"] for f in out["cited_facts"])
    assert "uncited" not in body["flags"]
    assert body["suggestions"][0]["kind"] == "reply"
    system = fake.chats("objection_answer")[-1]["messages"][0]["content"]
    assert "لا ترتبط معمار بمنصة إيجار" in system
