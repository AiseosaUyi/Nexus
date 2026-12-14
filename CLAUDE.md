# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

---

## Commands

All commands run from the repo root unless noted.

```bash
# Development
pnpm dev                          # Start all apps (Turborepo)
cd apps/web && pnpm dev           # Start only the web app

# Build & lint
pnpm build                        # Build all packages
pnpm lint                         # Lint all packages

# Unit tests (Vitest) — run from apps/web
pnpm test                         # Run all unit tests
pnpm test src/lib/tree.test.ts    # Run a single test file

# E2E tests (Playwright) — run from apps/web
pnpm e2e                          # Run all E2E tests (requires dev server)
pnpm e2e --grep "import"          # Run tests matching a string
pnpm e2e:ui                       # Open Playwright UI mode

# Type-check
cd apps/web && npx tsc --noEmit

# Test coverage
cd apps/web && pnpm test:coverage   # Generate coverage report

# Supabase local (from repo root)
pnpm supabase start               # Start local Supabase stack
pnpm supabase db reset            # Reset DB and replay migrations
```

### E2E setup
Copy `.env.example` → `.env.local` in `apps/web` and set:
```
E2E_TEST_EMAIL=your@email.com
E2E_TEST_PASSWORD=yourpassword
```
The `setup` Playwright project runs `e2e/auth.setup.ts` to store session cookies in `playwright/.auth/user.json` before authenticated tests run.

### CI (`.github/workflows/ci.yml`)
On every push/PR to `main`: install → `tsc --noEmit` (apps/web) → `pnpm lint` → `pnpm test` (apps/web, Vitest) → `pnpm build`. E2E only runs if `E2E_TEST_EMAIL` is set as a repo secret, and even then `continue-on-error: true` — it never blocks the merge. Match this order locally before pushing.

---

## Monorepo structure

```
apps/web/               Next.js 16 application (primary codebase)
packages/api/           Shared TypeScript types (schema.ts — no runtime code)
packages/editor/        Tiptap editor package (unused at runtime — types only)
packages/ui/            Shared UI primitives
services/command-mcp/   Legacy local MCP for the (opt-in, per-workspace) Command Center /
                        freelance-hub feature — predates and is separate from the Nexus
                        Brain MCP in apps/web/src/app/api/[transport]/; see its own README.
database/migrations/    Ordered SQL files applied to Supabase
supabase/               Supabase local config
```

**Package manager**: pnpm 10 with workspaces (`apps/*`, `packages/*`, `services/*`). **Build orchestration**: Turborepo. **Node**: 20.x (see root `package.json` `engines`).

---

## Next.js 16 — critical differences

`apps/web/AGENTS.md` flags this explicitly: **this is not the Next.js from training data**. Key breaking changes in use throughout this codebase:

- **`params` is a `Promise`** — always `await params` before destructuring:
  ```ts
  export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
    const { slug } = await params;
  }
  ```
- Route groups: `(auth)`, `(dashboard)`, `(public)` — these are layout boundaries, not URL segments.
- Server Actions require `'use server'` at the top of the file, not just the function.

---

## Architecture

### Data model

The central entity is the **Node** (`packages/api/schema.ts`):
- A node is either a `document`, `folder`, or `calendar` entry
- Nodes belong to a **Business** (workspace) and optionally a **Teamspace** (section)
- `parent_id` enables recursive nesting; `position` controls ordering
- `title` = page H1; `name` = sidebar label (decoupled when `is_name_custom = true`)
- `yjs_snapshot` (bytea) is the canonical content store — see below

Hierarchy: `Business → Teamspace → Node (tree via parent_id)`

### Document persistence — Yjs binary snapshots

**This is the most important pattern to understand.** The editor does NOT use a traditional JSON column for content at rest. Instead:

1. `NexusEditor` initializes a `Y.Doc` from `node.yjs_snapshot` via `Y.applyUpdate(doc, snapshot)`
2. Tiptap's `Collaboration` extension keeps the `Y.Doc` in sync with ProseMirror
3. On change, `updateYjsSnapshot(nodeId, Array.from(Y.encodeStateAsUpdate(ydoc)))` persists back (debounced 10s)
4. Real-time sync between browser tabs uses `SupabaseYjsProvider` — it broadcasts Yjs binary updates over Supabase Realtime channels (`node:<nodeId>`)
5. `blocks` (the JSONB fallback) only matter when there is no `yjs_snapshot`

When creating a node programmatically with content (e.g., import), generate the snapshot client-side via `src/lib/generateYjsSnapshot.ts`, then save via `updateYjsSnapshot`.

**Snapshot serialization details:**
- `generateYjsSnapshot(tiptapJson)` returns `number[]` — binary bytes
- `updateYjsSnapshot(nodeId, snapshot)` converts to hex string and calls RPC: `save_yjs_snapshot(nodeId, Buffer.from(snapshot).toString('hex'))`
- PostgreSQL `decode(hex_string, 'hex')` converts hex back to bytea in the database
- NexusEditor's `initialSnapshot` comes from Supabase as `\xHEXDATA` string — decoded back to `Uint8Array` before `Y.applyUpdate()`
- If snapshot is null/empty, NexusEditor falls back to `initialContent` (reconstructed from blocks table)

**Common issues:**
- **Missing `yjs_snapshot` column**: When `ALTER TABLE nodes ADD COLUMN yjs_snapshot bytea` hasn't been run, imports appear to succeed but content is never saved (no error thrown). Check DB schema.
- **BlockType mismatch**: Tiptap produces `bulletList`, `orderedList`, `blockquote`, `codeBlock`, etc. but DB enum expects `list`, `quote`, `code`. Import normalizes these types before syncing to blocks table.
- **Schema mismatch in snapshots**: `generateYjsSnapshot` uses subset of extensions (StarterKit, TaskList, TaskItem, Link, Tables). Custom extensions like YouTube, Callout, Details won't survive snapshot roundtrip. Content survives via blocks fallback if snapshot fails.

### Server actions

All server-side mutations live in **`actions.ts` files co-located with the route**:
- `apps/web/src/app/(auth)/actions.ts` — auth (signIn, signUp, signOut, createBusiness, getUserBusinesses)
- `apps/web/src/app/(dashboard)/w/[workspace_slug]/actions.ts` — node/document mutations (CRUD, import, calendar, comments, sharing)
- `apps/web/src/app/(dashboard)/w/[workspace_slug]/team-actions.ts` — team/workspace mutations (members, invitations, roles)

Each action creates a fresh Supabase server client via `createClient()` (from `@/lib/supabase/server`). Client components use `createClient()` from `@/lib/supabase/client`.

### Middleware and auth flow

`middleware.ts` refreshes the Supabase session on every request (fails open on auth errors). Unauthenticated users hitting `/w/*` or `/dashboard` are redirected to `/login`; authenticated users on `/login` or `/signup` are redirected to `/dashboard`. The landing page (`/`) is unprotected. `/forgot-password` sends a reset link via `supabase.auth.resetPasswordForEmail()`.

**Input validation** — `signUp` validates email format and password length (6+), `signIn` validates non-empty, `inviteMember` validates email format. All normalize email to lowercase/trimmed.

**Signup auto-confirms users** — the `signUp` action uses the Supabase admin API (`SUPABASE_SERVICE_ROLE_KEY`) to auto-confirm the user's email when Supabase doesn't return a session, then signs them in immediately. No email verification step.

**Invitation flow** — team invitations use token-based acceptance:
1. Admin invites via `TeamSettingsModal` → `inviteMember()` creates an `invitations` row with a unique token (7-day expiry)
2. Invite link (`/invite/{token}`) is shown in the UI for the admin to copy and share manually
3. Email is also sent via Resend if configured (optional — requires verified domain)
4. Recipient visits `/invite/{token}` → `AcceptInviteClient` → `acceptInvitation()` calls the `accept_invitation` PostgreSQL function → creates `business_members` row

`/dashboard` redirects to `/w/<slug>/dashboard` (the first business the user belongs to).

`(dashboard)/w/[workspace_slug]/layout.tsx` is the shell — it server-renders the sidebar with initial nodes/teamspaces and passes them to `DashboardLayoutWrapper`. The layout also mounts `NavigationProgress` (a thin top-of-screen progress bar that listens for internal `<a>` clicks globally and completes when `usePathname` changes).

**Mobile responsive layout** — `DashboardLayoutWrapper` orchestrates the desktop/mobile split:
- Desktop: renders the sidebar `<aside>` inline with a `<main>` content area
- Mobile (`md:` breakpoint): hides the sidebar, shows `MobileHeader` (sticky top bar with hamburger menu + workspace breadcrumb) and `MobileSidebar` (Radix Dialog slide-in drawer with the full `SidebarTree`)
- Mobile-safe CSS utilities in `globals.css`: `.mobile-safe-top` / `.mobile-safe-bottom` use `env(safe-area-inset-*)` for notch support

**Dashboard routes under `/w/[workspace_slug]/`:**
- `dashboard/` — workspace home
- `n/[node_id]/` — document/folder editor page
- `t/[teamspace_id]/` — teamspace overview (card grid of root pages)
- `calendar/` — content calendar
- `updates/` — activity feed

### Design tokens

Button colors MUST use design tokens, never hardcoded `text-white`. Use `bg-cta text-cta-foreground` for primary CTAs and `bg-accent text-accent-foreground` for accent buttons. In dark mode `bg-cta` is white, so `text-white` on `bg-cta` produces invisible text.

### Component patterns

- **Server page → Client component** split is standard: pages fetch data, pass it as props to `*Client.tsx` components
- Modals manage their own open/close state in the parent; they are never portaled to a separate route
- `SidebarTree` owns sidebar state (nodes, teamspaces) and passes callbacks to children
- All Radix UI dropdown items that trigger server actions use `onSelect`, not `onClick`

**Breadcrumb prop chain** — `PageHeader` shows a contextual breadcrumb but has no direct DB access. The server page (`n/[node_id]/page.tsx`) fetches the node's teamspace and passes `teamspace: { id, name }`, `workspaceSlug`, and `isCalendarEntry` down through `NodePageClient` → `PageHeader`. When `isCalendarEntry` is true the breadcrumb shows `Home / Calendar / Page`; otherwise `Home / [Teamspace] / Page`.

**Cross-component communication via custom events** — use `window.dispatchEvent` for decoupled updates rather than prop drilling:
- `nexus:saving` — triggers save indicator in `PageHeader`
- `nexus:node-created` — optimistically adds a node to `SidebarTree` state (avoids the `router.push` + `router.refresh` conflict where refresh cancels navigation)
- `nexus:node-deleted` — removes a node from `SidebarTree` state. Calendar create/duplicate/delete use these two events instead of `revalidatePath(..., 'layout')`, which re-rendered the whole shell (~10 DB round trips) inside the action
- `nexus:apply-comment` / `nexus:open-comment` — wires editor comment marks to `CommentSidebar`
- `nexus:suggestion-created` / `nexus:focus-suggestion` — the editor's Suggest toolbar and underlined suggestions (`SuggestionHighlight` extension) talk to `SuggestionsPanel` in the calendar post panel

**`router.push` + `router.refresh` conflict** — calling both in the same tick causes the refresh to override the push in Next.js App Router's action queue. Pattern: dispatch `nexus:node-created` for optimistic sidebar update instead of `router.refresh()` after `router.push()`.

### Editor extensions

Custom Tiptap extensions in `src/components/editor/extensions/`:
- `SlashCommand` — `/` command menu (uses Tiptap `Suggestion`)
- `Callout`, `Audio`, `File`, `PageLink` — custom block nodes
- `Comment` — inline comment marks tied to `comment_threads`
- `Mention` — `@mention` with user autocomplete

### Import system (`src/lib/`)

Three client-side utilities for the import feature:
- `markdownToTiptap.ts` — pure string parser: Markdown → Tiptap JSON
- `htmlToTiptap.ts` — browser DOMParser: cleaned HTML → Tiptap JSON
- `generateYjsSnapshot.ts` — DOM-free: uses `getSchema` + `Node.fromJSON` (from `@tiptap/pm/model`) + `prosemirrorToYDoc` (from `y-prosemirror`) to convert Tiptap JSON → Yjs binary snapshot

Server action `importFromURL` in `actions.ts` fetches URLs server-side (avoids CORS) and has special handling for `notion.site` / `notion.so` URLs via `src/lib/notion-parser.ts`.

**Import pipeline data flow:**
1. ImportModal converts content to Tiptap JSON via markdown/HTML parsers
2. `generateYjsSnapshot()` converts JSON → binary snapshot
3. `updateYjsSnapshot()` saves snapshot via RPC `save_yjs_snapshot(node_id, hex_string)`
4. `syncBlocks()` also saves blocks with type normalization (e.g., `bulletList` → `list`)
5. On page load, NexusEditor reads snapshot from `node.yjs_snapshot` and applies it to Y.Doc
6. If snapshot is missing/null, NexusEditor falls back to reconstructing from blocks via `initialContent`

**BlockType normalization:** Tiptap produces node types like `bulletList`, `orderedList`, `blockquote`, `codeBlock`, but the DB `block_type` enum only accepts `list`, `quote`, `code`, etc. ImportModal and NexusEditor both normalize types during block sync.

### Cover images

`PageHeader` supports cover images via `node.cover_url`. Three sources: curated gallery (gradients + Unsplash URLs in `COVER_GALLERY`), device upload (Supabase Storage `covers` bucket, falls back to compressed data URL), or remove. `cover_url` is persisted via `updateNode(nodeId, { cover_url })`. Covers render as `<img object-cover>` for URLs/data URIs, or `<div style={{ background }}>` for CSS gradients. Icon and cover work independently.

### RLS patterns

The users table RLS allows workspace members to see each other via a `business_members` join (migration 20). Comment tables RLS checks workspace membership through `nodes → business_members` chain (migration 21). When adding new tables with user data, always gate SELECT policies on workspace membership, not just `auth.uid()`.

### Nexus Brain MCP (`src/app/api/[transport]/route.ts`)

The remote MCP server — full details in `docs/MCP.md`. The essentials for working in this area:

- **Route location gotcha:** the file lives at `api/[transport]/route.ts`, not `api/mcp/route.ts`.
  `[transport]` is a literal dynamic segment `mcp-handler` resolves itself; combined with
  `basePath: '/api'` this produces the public URL `/api/mcp`. Next.js prefers a static route over a
  dynamic segment for the same path, so a static `api/mcp/route.ts` sitting alongside this one
  would silently win and the dynamic route would never actually serve traffic — that file was
  deleted, not left in place, when this route was added.
- **Tools never accept a workspace, business, tenant, or slug argument.** The bearer token (a
  `nexus_key_...` static token, an OAuth access token, or — temporarily, behind
  `MCP_LEGACY_COMMAND_TOKEN=1` — the legacy `COMMAND_CENTER_TOKEN`) is the only source of tenant
  identity, resolved once via `requireToolScope()` (`lib/mcp/context.ts`). This is a breaking
  change from the old `cc_*` tools' `workspace` argument, and it's intentional.
  `nexus_manifest`'s registry (`lib/mcp/manifest.ts`) is keyed by tool name (a `Map`), not
  appended to with `Array.push()` — `mcp-handler` re-runs the whole tool-registration callback on
  every request, so an append-only array would duplicate entries in a warm serverless instance.
- **`memories`/`agent_sessions`/`blocks` full-text search go through Postgres RPCs**
  (`remember_memory`, `recall_memories`, `search_blocks` in `30_memory.sql`), not
  `.upsert()`/`.select()` — PostgREST can't target a partial unique index or an expression index
  as a plain "column."
- **`appendToNode`'s Yjs diff is real, verified CRDT machinery, not a rebuild-from-scratch.**
  `prosemirrorToYXmlFragment(pmDoc, fragment)` makes the fragment match `pmDoc` exactly (a
  sync-to-target diff) — callers compose the full next document (existing + appended) before
  calling it, they never pass just the new content. See `lib/docs/content.diff.test.ts`.
- No delete tools anywhere on this surface — memories, docs, and calendar entries are
  archived/resolved/cancelled, never deleted.

### Email (`src/lib/email.ts`)

Uses **Brevo**'s transactional REST API directly (no SDK). Two functions: `sendTeamInviteEmail()` and `sendPageShareEmail()`. Both are fire-and-forget — failures are caught and logged but don't block the invitation/share creation. If `BREVO_API_KEY` / `BREVO_SENDER_EMAIL` aren't set, sending is skipped with a warning and invites still work via the shareable link. Signup does **not** send a confirmation email (the `signUp` action auto-confirms) — wiring signup confirmation through this sender is a known open item.

---

## Database migrations

Migrations are plain SQL files in `database/migrations/` and must be applied in order. When adding a column:
1. Create `database/migrations/NN_description.sql`
2. Apply via `pnpm supabase db reset` (local) or Supabase dashboard SQL editor (production)
3. Update `packages/api/schema.ts` to match
4. Update RLS policies if needed (check `11_fix_nodes_rls.sql` for the pattern)

**All migrations through `45_sync_user_profile.sql` must be applied for the current codebase** (34 and 35 were applied to production on 2026-11-18; 37 and 38 on 2026-12-14).

> **Production can drift from this folder.** In Nov 2026 the live `blocks` table was found with only SELECT policies (and a `check_is_business_member()` helper that isn't in any migration) — every app write was silently refused. Before trusting a policy from the repo, check the live one: `select policyname, cmd from pg_policies where tablename = '<table>';`

**Critical migrations:**
- `08_realtime.sql` — adds `yjs_snapshot bytea` column to nodes (required for snapshot storage)
- `11_fix_nodes_rls.sql` / `23_fix_business_members_rls.sql` — fix the recurring "unqualified `business_id` in a `business_members` correlation" bug for `nodes` and for `business_members` itself (see the RLS patterns note below — `32`/`33` are the same bug class, fixed for the remaining tables)
- `16_save_snapshot_rpc.sql` — adds `save_yjs_snapshot(p_node_id uuid, p_snapshot_hex text)` RPC function that uses `decode(p_snapshot_hex, 'hex')` to bypass PostgREST JSON encoding issues with bytea columns
- `17_node_shares.sql` — adds `node_shares` and `access_requests` tables with RLS policies for per-node sharing and access request workflow
- `20_users_workspace_visibility.sql` — allows workspace members to see each other's profiles (required for member list display)
- `21_fix_comments_rls.sql` — locks comment threads/comments to workspace members only (security fix)
- `29_mcp_auth.sql` — Nexus Brain MCP auth: `workspace_api_tokens` (static `nexus_key_` tokens) and the OAuth 2.1 authorization server tables (`oauth_clients`, `oauth_authorization_codes`, `oauth_refresh_tokens`)
- `30_memory.sql` — the memory model (`memories`, `agent_sessions`, `mcp_audit_log`), the `remember_memory()`/`recall_memories()`/`search_blocks()` RPCs (PostgREST can't target a partial unique index or an expression index directly), and the `blocks_content_search` GIN expression index
- `31_integrations.sql` — `business_integrations` (Gruve key, encrypted at rest; Pulse tenant slug)
- `32_fix_businesses_select_rls.sql` — **security fix**: `02_businesses.sql`'s SELECT policy on `businesses` never actually granted access to anyone (a `bm.business_id = id` correlation bug — `id` bound to `business_members.id`, not `businesses.id`), blocking `getUserBusinesses()`/`/dashboard` and the MCP OAuth consent page
- `33_fix_business_scoped_rls_policies.sql` — **security fix**: the mirror-image bug (unqualified `business_id` binding to `business_members.business_id` instead of the outer table's) made `assets`, `calendar_entries`, `opportunities`, `platform_health`, and `command_action_log`'s policies cross-tenant — any signed-up user could read/write another workspace's rows via a direct PostgREST call, independent of app code. `business_members` itself is unaffected (already fixed correctly in `23_fix_business_members_rls.sql`, which needs a `SECURITY DEFINER` helper rather than a qualified column, since it's self-referential). See `.claude/security/REVIEW-2026-09-22.md` for the full writeup.
- `34_security_and_data_integrity.sql` — Nov 2026 audit: owner can SELECT their own `businesses` row (fixes "new row violates row-level security policy" on Create workspace), closes the `comments` FOR ALL insert hole, binds `accept_invitation` to the invited email, limits `node_shares` writes to editors/admins, adds the `nodes_guard_protected_columns` trigger (shared guests can edit content only), makes `save_yjs_snapshot` raise on an RLS-blocked write, adds the atomic `replace_node_blocks()` RPC, and `realtime.messages` policies for private `node:<id>` channels
- `35_restore_blocks_write_policies.sql` — restores the INSERT/UPDATE/DELETE policies on `blocks` that were missing in production (drift)
- `37_calendar_review_links.sql` — client review links (token stored hashed; advisory approve/comment from `/review/[token]`, never changes a post's status)
- `38_calendar_schedule_changes.sql` — records reschedules of in-review/approved/scheduled posts (status is kept), one open row per post per mover; sent to approvers as one digest via the calendar's "Done, notify approvers" button, a page-leave beacon (`/api/calendar/schedule-changes`), or the daily cron after 30 minutes
- `39_calendar_notification_reads.sql` — `read_at` on `calendar_notifications` + `mark_calendar_notifications_read()` (SECURITY DEFINER; only the caller's own rows) for the sidebar notification bell
- `40_calendar_templates_and_series.sql` / `41_calendar_entry_variants.sql` — post templates, repeating posts (`calendar_series`, `calendar_entries.series_id`; the daily cron tops each series up 8 weeks ahead via `extendSeries`), and per-channel caption versions
- `42_calendar_post_results.sql` — per-post results (manual or MCP `nexus_record_post_results`); feeds `/w/<slug>/calendar/report`
- `43_calendar_feeds.sql` — hashed tokens for the iCal feed (`/api/calendar/ical/<token>`) and the read-only share page (`/share/calendar/<token>`)
- `44_calendar_suggestions.sql` — suggested edits on a post's text; accepting applies a Yjs diff via `lib/docs/write-doc.ts`
- `45_sync_user_profile.sql` — keeps `public.users.full_name`/`email` in step with `auth.users` on update (signUp sets the name after the row is created) and backfills missing names

> **RLS pattern, learned three times now (`11`, `23`, `32`/`33`):** in a `using (exists (select 1 from business_members bm where bm.business_id = business_id and bm.user_id = auth.uid()))` policy, the unqualified `business_id` binds to whichever table in scope has that column *closest in* — usually `bm.business_id` (a silent wrong bind, not an ambiguity error), never the outer row. Always qualify explicitly: `bm.business_id = <table>.business_id`. Exception: a policy on `business_members` checking `business_members` itself is self-referential and even the qualified form recurses (`infinite recursion detected in policy for relation business_members`) — that case needs a `SECURITY DEFINER` helper function (`is_business_member()`/`is_business_admin()`) instead, which bypasses RLS internally and breaks the cycle.

> When querying nullable FK columns in Supabase (e.g. `parent_id`, `teamspace_id`), use `.is('col', null)` not `.eq('col', null)` — the latter silently returns no rows.

> **Bytea column serialization**: PostgREST cannot serialize `Uint8Array` to bytea correctly (JSON.stringify produces `{"0":1,"1":2,...}` which the database rejects). Always use the RPC function with hex encoding instead of direct `.update()`.

---

## Testing

**Unit tests** (Vitest): co-located with source files as `*.test.ts`. Mock Supabase via `vi.mock('@/lib/supabase/server', ...)` — see `actions.test.ts` for the chained mock pattern.

**Import pipeline tests** (`src/lib/import-pipeline.test.ts`): End-to-end tests validating:
- Markdown parsing and Tiptap JSON structure
- `generateYjsSnapshot` produces valid binary snapshots
- Snapshots survive hex round-trip (encode/decode via `updateYjsSnapshot` and `NexusEditor`)
- Snapshots survive base64 round-trip (if Supabase returns base64 format)
- Yjs snapshots reconstruct Y.Doc with correct content at `'default'` fragment

**E2E tests** (Playwright): in `apps/web/e2e/`. Three Playwright projects:
- `setup` — auth only (runs once)
- `chromium-public` — unauthenticated flows (`smoke`, `auth` specs)
- `chromium-auth` — authenticated flows (`create-page`, `sidebar`, `import`, `cover-image`, etc.)

New E2E spec files must be added to the `testMatch` regex in `apps/web/playwright.config.ts`.

---

## Deployment

Vercel auto-detects Next.js from `apps/web/package.json`. Set **Root Directory** to `apps/web` in Vercel project settings and leave all Framework Settings at defaults (no overrides). `apps/web/vercel.json` only pins functions to **`dub1` (Dublin)**, next to the Supabase database in AWS eu-west-1 — keep them co-located; every page render makes several sequential DB round trips. Environment variables must be configured in Vercel dashboard (see below). The Vercel team scope is `aiseosauyiidahorgmailcoms-projects` (the CLI may default to another team — pass `--scope`).

---

## Environment variables

Copy `apps/web/.env.example` → `apps/web/.env.local` and fill in values.

**Required:**
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
OPENAI_API_KEY=                # AI bubble menu
```

**Optional — email (Brevo):**
```
BREVO_API_KEY=                  # Team invites & page sharing emails
BREVO_SENDER_EMAIL=             # Verified Brevo sender address
BREVO_SENDER_NAME=              # Defaults to "Nexus"
```

**Realtime:**
```
NEXT_PUBLIC_REALTIME_PRIVATE=1  # Private, RLS-authorised editor channels (needs migration 34). Set in Vercel Production.
```

**Optional — monitoring:**
```
SENTRY_DSN=
NEXT_PUBLIC_POSTHOG_KEY=
NEXT_PUBLIC_POSTHOG_HOST=       # Defaults to https://app.posthog.com
```

**Nexus Brain MCP** (see `docs/MCP.md`):
```
NEXUS_MCP_OAUTH_JWT_SECRET=     # required for OAuth; 32+ random bytes, base64
NEXUS_INTEGRATION_KEY=          # required to save a Gruve key; 32 bytes, base64
MCP_LEGACY_COMMAND_TOKEN=       # optional "1" during migration off ?key= auth; delete afterwards
```

**Playwright only:**
```
E2E_TEST_EMAIL=
E2E_TEST_PASSWORD=
```

## Skill routing

When the user's request matches an available skill, ALWAYS invoke it using the Skill
tool as your FIRST action. Do NOT answer directly, do NOT use other tools first.
The skill has specialized workflows that produce better results than ad-hoc answers.

Key routing rules:
- Product ideas, "is this worth building", brainstorming → invoke office-hours
- Bugs, errors, "why is this broken", 500 errors → invoke investigate
- Ship, deploy, push, create PR → invoke ship
- QA, test the site, find bugs → invoke qa
- Code review, check my diff → invoke review
- Update docs after shipping → invoke document-release
- Weekly retro → invoke retro
- Design system, brand → invoke design-consultation
- Visual audit, design polish → invoke design-review
- Architecture review → invoke plan-eng-review
- Save progress, checkpoint, resume → invoke checkpoint
- Code quality, health check → invoke health
