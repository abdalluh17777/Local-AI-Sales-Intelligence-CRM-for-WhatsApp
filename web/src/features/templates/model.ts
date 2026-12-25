// Non-component helpers of the templates screens: the variable list, text insertion at the cursor, the editor draft.

import type { AiResult, AuditClass, Template, TemplatePatch, TemplatePurpose } from "@/features/shared-wa/types";

export interface VariableDef {
  token: string;
  /** Arabic meaning, shown in the chip's tooltip. */
  label: string;
}

/** Variables offered by the chip bar (render context of app.campaigns.render). */
export const VARIABLES: VariableDef[] = [
  { token: "{{company.display_name}}", label: "اسم الشركة كما يُكتب في الرسالة (دون «شركة شخص واحد» وأمثالها)" },
  { token: "{{company.name}}", label: "الاسم القانوني للشركة كما في السجل" },
  { token: "{{company.city}}", label: "مدينة الشركة" },
  { token: "{{contact.first_name}}", label: "الاسم الأول لجهة الاتصال" },
  { token: "{{contact.full_name}}", label: "الاسم الكامل لجهة الاتصال" },
  { token: "{{contact.honorific}}", label: "اللقب: الأستاذ أو المهندس أو الدكتور" },
  { token: "{{contact.role}}", label: "المسمى الوظيفي لجهة الاتصال" },
  { token: '{{research["المشروع/الحالة المختصرة"]}}', label: "ملخص المشروع أو الحالة من بحث الشركة" },
  { token: "{{sender.sender_name}}", label: "اسم المرسل (من إعدادات العلامة)" },
  { token: "{{sender.company}}", label: "اسم شركتنا" },
  { token: "{{sender.signature}}", label: "توقيع المرسل" },
  { token: "{{ai_hook}}", label: "جملة افتتاحية مخصصة يكتبها الذكاء الاصطناعي لكل مستلم" },
];

export const PURPOSES: TemplatePurpose[] = ["opening", "followup", "value", "breakup", "reply", "quick"];
export const CLASSES: AuditClass[] = ["A1", "A2", "B", "C", "E", "X"];

/** Text after an edit plus the selection to restore in the textarea. */
export interface TextEdit {
  text: string;
  selStart: number;
  selEnd: number;
}

/** Replaces the selection [start, end) with `snippet`; the cursor lands after it. */
export function insertAt(text: string, start: number, end: number, snippet: string): TextEdit {
  const next = text.slice(0, start) + snippet + text.slice(end);
  const pos = start + snippet.length;
  return { text: next, selStart: pos, selEnd: pos };
}

/** Wraps the selection in `{% if cond %}…{% endif %}` (cursor between the tags when nothing is selected). */
export function wrapCondition(text: string, start: number, end: number, cond = "contact.first_name"): TextEdit {
  const open = `{% if ${cond} %}`;
  const close = "{% endif %}";
  const selected = text.slice(start, end);
  const next = text.slice(0, start) + open + selected + close + text.slice(end);
  const from = start + open.length;
  return { text: next, selStart: from, selEnd: from + selected.length };
}

/** Inserts a spin group `{أ|ب}` (options selected) or turns the selection into the first option `{…|}`. */
export function wrapSpin(text: string, start: number, end: number): TextEdit {
  const selected = text.slice(start, end);
  if (!selected) {
    const next = `${text.slice(0, start)}{أ|ب}${text.slice(end)}`;
    return { text: next, selStart: start + 1, selEnd: start + 4 };
  }
  const next = `${text.slice(0, start)}{${selected}|}${text.slice(end)}`;
  const pos = start + selected.length + 2;
  return { text: next, selStart: pos, selEnd: pos };
}

/** One validation error of POST /api/templates/validate or a 422 invalid_template. */
export interface TemplateError {
  code?: string;
  message_ar?: string;
  message?: string;
  line?: number;
  variable?: string;
}

export function asErrors(raw: unknown): TemplateError[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is TemplateError => Boolean(e) && typeof e === "object");
}

export function errorText(e: TemplateError): string {
  return e.message_ar || e.message || e.code || "";
}

/** The editable fields of a template. */
export interface TemplateDraft {
  name: string;
  purpose: TemplatePurpose;
  audience_class: AuditClass | null;
  requires_ai_hook: boolean;
  is_active: boolean;
  body: string;
}

export const EMPTY_DRAFT: TemplateDraft = {
  name: "",
  purpose: "opening",
  audience_class: null,
  requires_ai_hook: false,
  is_active: true,
  body: "",
};

export function draftOf(t: Template): TemplateDraft {
  return {
    name: t.name,
    purpose: (PURPOSES as string[]).includes(t.purpose) ? (t.purpose as TemplatePurpose) : "opening",
    audience_class: (CLASSES as string[]).includes(t.audience_class ?? "") ? (t.audience_class as AuditClass) : null,
    requires_ai_hook: t.requires_ai_hook,
    is_active: t.is_active,
    body: t.body,
  };
}

/** Changed fields only (PATCH body). */
export function draftPatch(draft: TemplateDraft, base: TemplateDraft): TemplatePatch {
  const patch: TemplatePatch = {};
  if (draft.name.trim() !== base.name) patch.name = draft.name.trim();
  if (draft.purpose !== base.purpose) patch.purpose = draft.purpose;
  if (draft.audience_class !== base.audience_class) patch.audience_class = draft.audience_class;
  if (draft.requires_ai_hook !== base.requires_ai_hook) patch.requires_ai_hook = draft.requires_ai_hook;
  if (draft.is_active !== base.is_active) patch.is_active = draft.is_active;
  if (draft.body !== base.body) patch.body = draft.body;
  return patch;
}

export function sameDraft(a: TemplateDraft, b: TemplateDraft): boolean {
  return (
    a.name === b.name &&
    a.purpose === b.purpose &&
    a.audience_class === b.audience_class &&
    a.requires_ai_hook === b.requires_ai_hook &&
    a.is_active === b.is_active &&
    a.body === b.body
  );
}

/** One variant proposed by POST /api/ai/template-variants. */
export interface AiVariant {
  label?: string;
  body?: string;
  note?: string;
  lost_placeholders?: string[];
  flags?: string[];
}

export function aiVariantsOf(result: AiResult | undefined): AiVariant[] {
  const raw = (result?.output as { variants?: unknown } | undefined)?.variants;
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is AiVariant => Boolean(v) && typeof v === "object" && typeof (v as AiVariant).body === "string");
}

/** A weight input → positive integer or null. */
export function parseWeight(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
}
