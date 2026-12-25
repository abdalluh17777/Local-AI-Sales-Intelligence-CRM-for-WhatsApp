// WhatsApp, campaigns, AI, memory and reports shapes, taken from the generated OpenAPI schema
// (src/lib/api/types.gen.ts, `npm run gen:api`). Screens import these aliases instead of `components["schemas"]`.

import type { components } from "@/lib/api/types.gen";

type S = components["schemas"];

/** Request bodies: fields with a server default are generated as required; keep only the keys K required. */
export type Req<T, K extends keyof T> = Partial<T> & Pick<T, K>;

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

// --- WhatsApp accounts, blocklist -----------------------------------------------------------------------------
export type WaAccount = S["AccountOut"];
export type WaAccountCreate = Req<S["AccountCreateIn"], "label">;
export type WaAccountPatch = Partial<S["AccountPatchIn"]>;
export type WaConnectOut = S["ConnectOut"];
export type WaQr = S["QrOut"];
export type WaPairOut = S["PairOut"];
export type WaAccountStatus = S["AccountStatusOut"];
export type WaStatus = "disconnected" | "qr" | "connecting" | "connected" | "logged_out";
export type BlockEntry = S["BlocklistOut"];
export type BlockCreate = Req<S["BlocklistIn"], "value">;

// --- conversations and messages -------------------------------------------------------------------------------
export type Conversation = S["ConversationItem"];
export type ConversationDetail = S["ConversationDetail"];
export type Message = S["MessageOut"];
export type LastMessage = S["LastMessage"];
export type SendIn = S["SendIn"];
export type SendOut = S["SendOut"];
export type AttachIn = S["AttachIn"];
export type ConversationState = "new" | "awaiting_reply" | "replied" | "engaged" | "closed" | "opted_out";
export type MessageStatus = "queued" | "sent" | "delivered" | "read" | "played" | "failed";
export type Attachment = S["AttachmentOut"];
/** A suspected opt-out waiting for the operator (`ConversationDetail.hold`). */
export type Hold = S["HoldOut"];
export type ReleaseHoldOut = S["ReleaseHoldOut"];

// --- templates ------------------------------------------------------------------------------------------------
export type Template = S["TemplateOut"];
export type TemplateCreate = Req<S["TemplateCreateIn"], "name" | "body">;
export type TemplatePatch = Partial<S["TemplatePatchIn"]>;
export type TemplatePurpose = S["TemplatePurpose"];
export type Variant = S["VariantOut"];
export type VariantCreate = Req<S["VariantIn"], "body">;
export type VariantPatch = Partial<S["VariantPatchIn"]>;
export type ValidateOut = S["ValidateOut"];
export type PreviewIn = Req<S["app__campaigns__schemas__PreviewIn"], "company_id">;
export type PreviewOut = S["app__campaigns__schemas__PreviewOut"];
export type AuditClass = S["AuditClass"];

// --- campaigns ------------------------------------------------------------------------------------------------
export type Campaign = S["CampaignOut"];
export type CampaignCreate = Req<S["CampaignCreateIn"], "name">;
export type CampaignPatch = Partial<S["CampaignPatchIn"]>;
export type CampaignStatus = "draft" | "review" | "scheduled" | "running" | "paused" | "completed" | "aborted";
export type PersonalizationMode = S["PersonalizationMode"];
export type ApprovalMode = S["ApprovalMode"];
export type BusinessHoursIn = S["BusinessHours"];
export type AudienceFilter = S["AudienceFilter"];
export type AudienceOut = S["AudienceOut"];
export type PlanOut = S["PlanOut"];
export type RenderOut = S["RenderOut"];
export type Recipient = S["RecipientOut"];
export type RecipientPatch = Partial<S["RecipientPatchIn"]>;
export type RecipientStatus =
  | "pending"
  | "approved"
  | "excluded"
  | "scheduled"
  | "sent"
  | "delivered"
  | "read"
  | "replied"
  | "failed"
  | "skipped"
  | "opted_out";
export type ApproveOut = S["ApproveOut"];
export type ResumeOut = S["ResumeOut"];
export type SendNowOut = S["SendNowOut"];
/** A pre-flight reason as stored in `preflight.reasons`. */
export interface PreflightReason {
  code: string;
  level?: string;
  message_ar?: string;
}
/** 409 window_too_small detail. */
export interface WindowTooSmall {
  needed?: number;
  capacity?: number;
  suggested_window_end?: string | null;
}

// --- sequences ------------------------------------------------------------------------------------------------
export type Sequence = S["SequenceOut"];
export type SequenceStep = S["StepOut"];
export type SequenceCreate = Req<S["SequenceCreateIn"], "name">;
export type SequencePatch = Partial<S["SequencePatchIn"]>;
export type StepIn = Req<S["StepIn"], "delay_days" | "template_id">;
export type EnrollIn = S["EnrollIn"];
export type EnrollOut = S["EnrollOut"];
export type Enrollment = S["EnrollmentOut"];

// --- AI -------------------------------------------------------------------------------------------------------
export type AiResult = S["AiResultOut"];
export type AiJob = S["AiJobOut"];
export type AiJobDetail = S["AiJobDetailOut"];
export type AiJobs = S["JobsOut"];
export type AiStatus = S["StatusOut"];
export type Suggestion = S["SuggestionOut"];
export type SuggestionList = S["SuggestionList"];
export type AcceptIn = S["AcceptIn"];
export type ApplyIn = S["ApplyIn"];
export type DecisionOut = S["DecisionOut"];
export type ProofreadIn = Req<S["ProofreadIn"], "text">;
export type LifecycleStage = S["LifecycleStage"];

/** Output of the proofread job (`AiResultOut.output`). */
export interface ProofreadOutput {
  corrected_text?: string;
  changes?: { from?: string; to?: string; reason?: string }[];
  tone_flags?: string[];
  structure_ok?: boolean;
  /** op: equal | replace | insert | delete */
  diff?: { op: string; from?: string; to?: string }[];
  changed?: boolean;
  flags?: string[];
  rejected_text?: string;
  lost_placeholders?: string[];
}

// --- memory ---------------------------------------------------------------------------------------------------
export type MemoryDoc = S["MemoryOut"];
export type MemoryDetail = S["MemoryDetailOut"];
export type MemoryVersion = S["MemoryVersionOut"];
export type MemoryCreate = Req<S["MemoryIn"], "kind" | "title" | "body_md">;
export type MemoryPatch = Partial<S["MemoryPatchIn"]>;
export type MemoryKind = S["MemoryKind"];
export type MemoryList = S["MemoryList"];
export type Bundle = S["BundleOut"];
export type ReloadOut = S["ReloadOut"];

// --- reports --------------------------------------------------------------------------------------------------
export type ReportOverview = S["OverviewOut"];
export type ReportFunnel = S["FunnelOut"];
export type ReportFunnelRow = S["FunnelRow"];
export type ReportHeatmap = S["HeatmapOut"];
export type ReportCampaigns = S["CampaignsOut"];
export type ReportTemplates = S["TemplatesOut"];
export type ReportActivity = S["app__reports__schemas__ActivityOut"];
export type ReportPipeline = S["app__reports__schemas__PipelineOut"];
export type ReportResponseTimes = S["ResponseTimesOut"];

// --- CRM records used by the inbox side panel and pickers ---------------------------------------------------
export type CompanyDetail = S["CompanyDetailOut"];
export type Contact = S["ContactOut"];
export type Channel = S["ChannelOut"];
export type Deal = S["DealOut"];
export type Task = S["TaskOut"];
export type SearchOut = S["SearchOut"];
export type SearchCompany = S["SearchCompany"];
export type UserBrief = S["UserOut"];
