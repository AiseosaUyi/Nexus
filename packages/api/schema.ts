// schema.ts
// Shared TypeScript types matching the Nexus database schema.
// These types are used across the monorepo for type-safe data access.

// ─── Enums ────────────────────────────────────────────────────────────────────

export type MemberRole = 'ADMIN' | 'EDITOR' | 'VIEWER';

export type NodeType = 'folder' | 'document' | 'calendar';

export type BlockType =
  | 'paragraph'
  | 'heading'
  | 'list'
  | 'image'
  | 'video'
  | 'file'
  | 'embed'
  | 'divider'
  | 'code'
  | 'quote'
  | 'callout'
  | 'table';

export type CalendarStatus = 'draft' | 'scheduled' | 'published' | 'cancelled';

// ─── Entities ─────────────────────────────────────────────────────────────────

export interface User {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  created_at: string;
}

export interface Business {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  owner_id: string;
  created_at: string;
  updated_at: string;
}

export interface BusinessMember {
  id: string;
  business_id: string;
  user_id: string;
  role: MemberRole;
  joined_at: string;
}

export interface Teamspace {
  id: string;
  business_id: string;
  name: string;
  icon: string | null;
  description: string | null;
  position: number;
  is_private: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface Node {
  id: string;
  business_id: string;
  parent_id: string | null;
  teamspace_id: string | null;
  type: NodeType;
  title: string;
  name: string | null;
  is_name_custom: boolean;
  icon: string | null;
  cover_url: string | null;
  position: number;
  is_archived: boolean;
  is_public: boolean;
  public_slug: string | null;
  yjs_snapshot: Uint8Array | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** A node with its children pre-fetched for the sidebar tree. */
export interface NodeWithChildren extends Node {
  children: NodeWithChildren[];
}

export interface Block {
  id: string;
  node_id: string;
  type: BlockType;
  content: BlockContent;
  position: number;
  created_at: string;
  updated_at: string;
}

/** Generic JSONB content payload for a block. */
export type BlockContent = Record<string, unknown>;

export interface Asset {
  id: string;
  business_id: string;
  node_id: string | null;
  file_url: string;
  storage_path: string;
  file_name: string;
  file_type: string;
  size: number;
  uploaded_by: string | null;
  created_at: string;
}

export interface CalendarEntry {
  id: string;
  node_id: string;
  business_id: string;
  publish_date: string | null;
  platform: string | null;
  status: CalendarStatus;
  notes: string | null;
  assigned_to: string | null;
  created_at: string;
  updated_at: string;
}

/** A client review link for one calendar entry (migration 37). Only the hash
 * of the token is stored; the token itself is shown once, at creation. */
export interface CalendarReviewLink {
  id: string;
  business_id: string;
  entry_id: string;
  token_hash: string;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export type CalendarReviewDecision = 'approved' | 'changes_requested';

/** A comment (optionally with a decision) left by an outside reviewer. */
export interface CalendarReviewComment {
  id: string;
  business_id: string;
  entry_id: string;
  link_id: string;
  reviewer_name: string;
  body: string;
  decision: CalendarReviewDecision | null;
  created_at: string;
}

export type CalendarNotificationKind =
  | 'assigned'
  | 'review_requested'
  | 'approved'
  | 'changes_requested'
  | 'comment'
  | 'due_tomorrow'
  | 'overdue'
  | 'client_review';

export interface CommentThread {
  id: string;
  node_id: string;
  is_resolved: boolean;
  created_by: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Comment {
  id: string;
  thread_id: string;
  user_id: string;
  content: Record<string, unknown>;
  is_edited: boolean;
  edited_at: string | null;
  created_at: string;
  updated_at: string;
}

export type SharePermission = 'view' | 'comment' | 'edit' | 'full';
export type AccessRequestStatus = 'pending' | 'approved' | 'denied';

export interface NodeShare {
  id: string;
  node_id: string;
  email: string;
  permission: SharePermission;
  invited_by: string | null;
  created_at: string;
}

export interface AccessRequest {
  id: string;
  node_id: string;
  requester_email: string;
  requester_name: string | null;
  status: AccessRequestStatus;
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

// ─── API Payloads ─────────────────────────────────────────────────────────────

export interface CreateBusinessPayload {
  name: string;
  slug: string;
}

export interface CreateNodePayload {
  business_id: string;
  parent_id?: string | null;
  teamspace_id?: string | null;
  type: NodeType;
  title?: string;
  icon?: string;
  position?: number;
}

export interface CreateBlockPayload {
  node_id: string;
  type: BlockType;
  content: BlockContent;
  position: number;
}

export interface UpdateBlockPayload {
  type?: BlockType;
  content?: BlockContent;
  position?: number;
}

export interface CreateCalendarEntryPayload {
  node_id: string;
  business_id: string;
  publish_date?: string;
  platform?: string;
  status?: CalendarStatus;
  notes?: string;
}

// ─── Command Center ───────────────────────────────────────────────────────────

export type OpportunityStatus =
  | 'new' | 'drafted' | 'approved' | 'sent' | 'rejected' | 'quarantined';
export type OpportunityType = 'message' | 'comment' | 'job' | 'invite';
export type PlatformKind = 'inbound' | 'content' | 'both';

export interface Opportunity {
  id: string;
  business_id: string;
  platform: string;
  type: OpportunityType;
  status: OpportunityStatus;
  contact: string | null;
  source_url: string | null;
  message: string | null;
  draft_reply: string | null;
  fit_score: number;
  scam_score: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
}

export type PlatformDifficulty = 'easy' | 'medium' | 'hard';

export type PlatformPotential = 'high' | 'very_high' | 'extremely_high';

export type PlatformOnboarding =
  | 'not_started'
  | 'profile_building'
  | 'applied'
  | 'screening'
  | 'active'
  | 'rejected'
  | 'paused';

export interface PlatformHealth {
  id: string;
  business_id: string;
  platform: string;
  kind: PlatformKind;
  handle: string | null;
  health_score: number;
  top_fix: string | null;
  last_checked: string | null;
  /** 0-5 stars. 0 means the platform has not been researched yet. */
  region_friendly: number;
  difficulty: PlatformDifficulty | null;
  potential: PlatformPotential | null;
  onboarding_status: PlatformOnboarding;
  profile_url: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommandActionLog {
  id: string;
  business_id: string;
  platform: string | null;
  kind: string;
  ref_id: string | null;
  detail: string | null;
  created_at: string;
}

// ─── Nexus Brain MCP: auth ─────────────────────────────────────────────────────

export interface WorkspaceApiToken {
  id: string;
  business_id: string;
  name: string;
  token_prefix: string;
  token_hash: string;
  scopes: string;
  created_by: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface OAuthClientRow {
  id: string;
  client_name: string | null;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: string;
  created_at: string;
}

export interface OAuthAuthorizationCode {
  id: string;
  code_hash: string;
  client_id: string;
  user_id: string;
  business_id: string;
  scopes: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface OAuthRefreshToken {
  id: string;
  token_hash: string;
  client_id: string;
  user_id: string;
  business_id: string;
  scopes: string;
  expires_at: string | null;
  revoked_at: string | null;
  rotated_from: string | null;
  created_at: string;
}

// ─── Nexus Brain MCP: memory ────────────────────────────────────────────────────

export type MemoryKind =
  | 'fact'
  | 'decision'
  | 'preference'
  | 'open_loop'
  | 'person'
  | 'project'
  | 'event'
  | 'insight'
  | 'session_summary';

export type MemoryStatus = 'active' | 'resolved' | 'archived' | 'superseded';

export interface MemoryRow {
  id: string;
  business_id: string;
  kind: MemoryKind;
  subject: string;
  content: string;
  tags: string[];
  source: string;
  source_ref: string | null;
  confidence: number;
  status: MemoryStatus;
  supersedes_id: string | null;
  due_at: string | null;
  node_id: string | null;
  dedupe_key: string;
  recall_count: number;
  last_recalled_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentSessionRow {
  id: string;
  business_id: string;
  agent: string;
  client_id: string | null;
  started_at: string;
  finished_at: string | null;
  summary: string | null;
  stats: Record<string, unknown>;
  created_at: string;
}

export interface McpAuditLogRow {
  id: number;
  business_id: string | null;
  token_id: string | null;
  tool: string;
  ok: boolean;
  duration_ms: number | null;
  args_digest: string | null;
  created_at: string;
}

// ─── Nexus Brain MCP: integrations ──────────────────────────────────────────────

export type IntegrationProvider = 'gruve' | 'pulse';

export interface BusinessIntegration {
  id: string;
  business_id: string;
  provider: IntegrationProvider;
  config: Record<string, unknown>;
  /** Never returned by any tool, action, or page — see CLAUDE.md guardrails. */
  secret_enc: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

// ─── API Responses ────────────────────────────────────────────────────────────

export interface ApiError {
  error_code: string;
  message: string;
}
