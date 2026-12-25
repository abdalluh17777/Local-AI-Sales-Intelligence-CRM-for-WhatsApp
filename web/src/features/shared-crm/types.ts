// CRM record shapes, taken from the generated OpenAPI schema (src/lib/api/types.gen.ts, `npm run gen:api`).
// Screens import these aliases instead of reaching into `components["schemas"]` everywhere.

import type { components } from "@/lib/api/types.gen";

type S = components["schemas"];

/**
 * Request bodies: openapi-typescript makes every field that has a server default non-optional, although the API
 * accepts it missing. `Req<T, K>` keeps only the truly required keys K required.
 */
export type Req<T, K extends keyof T> = Partial<T> & Pick<T, K>;

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export type Company = S["CompanyOut"];
export type CompanyDetail = S["CompanyDetailOut"];
export type CompanyCreate = Req<S["CompanyCreateIn"], "name">;
export type CompanyPatch = Partial<S["CompanyPatchIn"]>;
export type LifecycleStage = S["LifecycleStage"];
export type AuditClass = S["AuditClass"];
export type TagBrief = S["TagBrief"];
export type Tag = S["TagOut"];
export type SavedView = S["ViewOut"];
export type ViewCreate = Req<S["ViewCreateIn"], "entity_type" | "name">;
export type ViewPatch = Partial<S["ViewPatchIn"]>;
export type CustomField = S["CustomFieldOut"];
export type CustomFieldCreate = Req<S["CustomFieldCreateIn"], "entity_type" | "key" | "label_ar" | "type">;
export type CustomFieldPatch = Partial<S["CustomFieldPatchIn"]>;
export type CustomFieldType = S["CustomFieldType"];
export type EntityType = S["EntityType"];
export type BulkAction = S["BulkIn"]["action"];
export type BulkResult = S["BulkOut"];
export type Duplicates = S["DuplicatesOut"];
export type DuplicateGroup = S["DuplicateGroup"];
export type DuplicateCompany = S["DuplicateCompany"];
export type MergeRequest = S["MergeIn"];
export type MergeResult = S["MergeOut"];

export type Contact = S["ContactOut"];
export type ContactCreate = Req<S["ContactCreateIn"], "full_name">;
export type ContactPatch = Partial<S["ContactPatchIn"]>;
export type Channel = S["ChannelOut"];
export type ChannelCreate = Req<S["ChannelIn"], "value_raw">;
export type ChannelPatch = Partial<S["ChannelPatchIn"]>;
export type ChannelKind = S["ChannelKind"];
export type ConsentStatus = S["ConsentStatus"];
export type CheckResult = S["CheckResultOut"];
export type CheckOut = S["CheckOut"];
export type AiResult = S["AiResultOut"];

export type Deal = S["DealOut"];
export type DealCreate = Req<S["DealCreateIn"], "company_id">;
export type DealPatch = Partial<S["DealPatchIn"]>;
export type DealPlan = S["DealPlan"];
export type Board = S["BoardOut"];
export type BoardStage = S["BoardStage"];
export type Forecast = S["ForecastOut"];
// The reports package also has a PipelineOut/ActivityOut, so the generator qualifies both names.
export type Pipeline = S["app__schemas__deals__PipelineOut"];
export type Stage = S["StageOut"];
export type PipelineCreate = Req<S["PipelineCreateIn"], "name">;
export type PipelinePatch = Partial<S["PipelinePatchIn"]>;
export type StageCreate = Req<S["StageCreateIn"], "name">;
export type StagePatch = Partial<S["StagePatchIn"]>;
export type Product = S["ProductOut"];
export type Quote = S["QuoteOut"];
export type QuoteCreate = Req<S["QuoteCreateIn"], "deal_id">;
export type QuotePatch = Partial<S["QuotePatchIn"]>;
export type QuoteItem = Req<S["QuoteItem"], "description" | "unit_price_sar">;
export type QuoteStatus = Quote["status"];

export type Activity = S["app__schemas__timeline__ActivityOut"];
export type ActivityCreate = Req<S["ActivityCreateIn"], "kind" | "summary">;
export type ActivityCreated = S["ActivityCreatedOut"];
export type Note = S["NoteOut"];
export type Attachment = S["AttachmentOut"];
export type AuditEntry = S["AuditOut"];

export type Task = S["TaskOut"];
export type TaskCreate = Req<S["TaskCreateIn"], "title">;
export type TaskPatch = Partial<S["TaskPatchIn"]>;
export type TaskKind = S["TaskKind"];
export type TaskPriority = S["TaskPriority"];
export type TaskStatus = S["TaskStatus"];
export type TaskRecurrence = NonNullable<TaskCreate["recurrence_rule"]>;
export type TaskComplete = S["TaskCompleteOut"];
export type Calendar = S["CalendarOut"];

export type Today = S["TodayOut"];
export type TodayInbox = S["TodayInboxOut"];
export type NewToContact = S["NewToContact"];
export type Conversation = S["ConversationItem"];
export type Digest = S["DigestOut"];
export type MemoryDoc = S["MemoryOut"];
export type MemoryList = S["MemoryList"];

export type Backup = S["BackupOut"];
export type RestoreResult = S["RestoreOut"];
export type ImportAnalysis = S["AnalysisOut"];
export type ImportPreviewRequest = Partial<S["app__schemas__imports__PreviewIn"]>;
export type ImportPreview = S["app__schemas__imports__PreviewOut"];
export type ImportCommitRequest = Partial<S["CommitIn"]>;
export type ImportCommit = S["CommitOut"];
export type ImportRecord = S["ImportOut"];
export type ImportMode = NonNullable<ImportCommitRequest["mode"]>;
export type ImportDecision = "skip" | "update" | "create";

export type SearchResults = S["SearchOut"];
export type UserBrief = S["UserOut"];
