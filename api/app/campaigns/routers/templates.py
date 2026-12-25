"""Templates (``/api/templates``): CRUD, A/B variants, validation and live preview on real data."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response

from app.campaigns import templates
from app.campaigns.render import contains_link, extract_placeholders, extract_variables, validate_template
from app.campaigns.schemas import (
    PreviewIn,
    PreviewOut,
    TemplateCreateIn,
    TemplateOut,
    TemplatePage,
    TemplatePatchIn,
    ValidateIn,
    ValidateOut,
    VariantIn,
    VariantOut,
    VariantPatchIn,
)
from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/templates", tags=["templates"], responses=ERROR_RESPONSES)


@router.get("", response_model=TemplatePage)
def list_templates(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    purpose: Annotated[list[str] | None, Query()] = None,
    is_active: bool | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    audience_class: Annotated[
        list[str] | None,
        Query(description="A1|A2|B|C|E|X; `none` = templates without a class (any audience)"),
    ] = None,
) -> dict[str, Any]:
    rows, total = templates.list_templates(
        db,
        purpose=split_multi(purpose),
        is_active=is_active,
        q=q,
        page=paging.page,
        page_size=paging.page_size,
        audience_class=split_multi(audience_class),
    )
    return {
        "items": [templates.template_dict(db, t) for t in rows],
        "total": total,
        "page": paging.page,
        "page_size": paging.page_size,
    }


@router.post("/validate", response_model=ValidateOut)
def validate(body: ValidateIn, user: CurrentUser) -> dict[str, Any]:
    """Check a body while typing: syntax, unknown variables, spin braces, placeholders, links."""

    return {
        "errors": validate_template(body.body),
        "placeholders": extract_placeholders(body.body),
        "variables": extract_variables(body.body),
        "has_link": contains_link(body.body),
    }


@router.post("", response_model=TemplateOut, status_code=201)
def create_template(body: TemplateCreateIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    t = templates.create_template(db, ctx, body.model_dump(mode="json"))
    db.commit()
    return templates.template_dict(db, t)


@router.get("/{template_id}", response_model=TemplateOut)
def get_template(template_id: str, db: DB, user: CurrentUser) -> dict[str, Any]:
    return templates.template_dict(db, templates.get_template(db, template_id))


@router.patch("/{template_id}", response_model=TemplateOut)
def update_template(template_id: str, body: TemplatePatchIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    t = templates.update_template(db, ctx, template_id, body.model_dump(mode="json", exclude_unset=True))
    db.commit()
    return templates.template_dict(db, t)


@router.delete(
    "/{template_id}",
    status_code=204,
    response_class=Response,
    responses={200: {"model": TemplateOut, "description": "archived instead of deleted (archive=1, in use)"}},
)
def delete_template(
    template_id: str,
    db: DB,
    ctx: RequestCtx,
    archive: Annotated[
        bool, Query(description="1 = archive a template in use (inactive, «(مؤرشف)») instead of 409")
    ] = False,
) -> Response:
    """204 = deleted. A template in use: 409 ``template_in_use``, or with ``archive=1`` 200 + the archived
    template."""

    archived = templates.delete_template(db, ctx, template_id, archive=archive)
    db.commit()
    if archived is not None:
        out = TemplateOut.model_validate(templates.template_dict(db, archived))
        return JSONResponse(out.model_dump(mode="json"), status_code=200)
    return Response(status_code=204)


@router.post("/{template_id}/variants", response_model=VariantOut, status_code=201)
def add_variant(template_id: str, body: VariantIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    t = templates.get_template(db, template_id)
    v = templates.add_variant(db, ctx, t, body.model_dump())
    db.commit()
    return next(x for x in templates.template_dict(db, t)["variants"] if x["id"] == v.id)


@router.patch("/{template_id}/variants/{variant_id}", response_model=VariantOut)
def update_variant(
    template_id: str, variant_id: str, body: VariantPatchIn, db: DB, ctx: RequestCtx
) -> dict[str, Any]:
    v = templates.update_variant(db, ctx, template_id, variant_id, body.model_dump(exclude_unset=True))
    db.commit()
    t = templates.get_template(db, template_id)
    return next(x for x in templates.template_dict(db, t)["variants"] if x["id"] == v.id)


@router.delete("/{template_id}/variants/{variant_id}", status_code=204, response_class=Response)
def delete_variant(template_id: str, variant_id: str, db: DB, ctx: RequestCtx) -> Response:
    templates.delete_variant(db, ctx, template_id, variant_id)
    db.commit()
    return Response(status_code=204)


@router.post("/{template_id}/preview", response_model=PreviewOut)
def preview(template_id: str, body: PreviewIn, db: DB, user: CurrentUser) -> dict[str, Any]:
    """Render against a real company (and contact; default: the campaign channel rule's contact)."""

    return templates.preview(db, template_id, body.model_dump())
