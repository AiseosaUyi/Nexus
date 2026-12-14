'use server';

// Post templates for the content calendar (migration 40). Everything runs on
// the caller's RLS-bound client; the role checks here give clean errors and the
// policies enforce the same rules in the database. Templates are configuration,
// not content, so EDITOR/ADMIN may delete them.

import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { isUuid, markdownToProseMirror, readNode } from '@/lib/docs/content';
import { createCalendarEntry } from './actions';

export type CalendarTemplate = {
  id: string;
  business_id: string;
  name: string;
  title: string;
  tags: string | null;
  body_markdown: string;
  properties: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

const TEMPLATE_COLUMNS = 'id, business_id, name, title, tags, body_markdown, properties, created_by, created_at, updated_at';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function roleIn(supabase: Supabase, businessId: string, userId: string): Promise<string | null> {
  const { data } = await supabase
    .from('business_members')
    .select('role')
    .eq('business_id', businessId)
    .eq('user_id', userId)
    .maybeSingle();
  return (data?.role as string | undefined) ?? null;
}

const canManage = (role: string | null) => role === 'ADMIN' || role === 'EDITOR';

function cleanName(name: string): string | null {
  const n = (name ?? '').trim().replace(/\s+/g, ' ');
  return n && n.length <= 80 ? n : null;
}

/** The workspace's templates, by name, and whether the caller may change them. */
export async function listTemplates(businessId: string) {
  if (!isUuid(businessId)) return { ok: false as const, error: 'Unknown workspace' };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: 'Not authenticated' };

  const [{ data, error }, role] = await Promise.all([
    supabase.from('calendar_templates').select(TEMPLATE_COLUMNS).eq('business_id', businessId).order('name').limit(200),
    roleIn(supabase, businessId, user.id),
  ]);
  if (error) {
    console.error('[Templates] list:', error);
    return { ok: false as const, error: toUserError(error, 'Could not load templates.') };
  }
  return { ok: true as const, templates: (data ?? []) as CalendarTemplate[], canManage: canManage(role) };
}

export async function createTemplate(input: {
  business_id: string;
  name: string;
  title?: string;
  tags?: string | null;
  body_markdown?: string;
  properties?: Record<string, unknown>;
}) {
  if (!isUuid(input.business_id)) return { ok: false as const, error: 'Unknown workspace' };
  const name = cleanName(input.name);
  if (!name) return { ok: false as const, error: 'Give the template a name (up to 80 characters).' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: 'Not authenticated' };
  if (!canManage(await roleIn(supabase, input.business_id, user.id))) {
    return { ok: false as const, error: 'Only editors and admins can save templates.' };
  }

  const { data, error } = await supabase
    .from('calendar_templates')
    .insert({
      business_id: input.business_id,
      name,
      title: (input.title ?? '').trim().slice(0, 300),
      tags: input.tags?.trim() || null,
      body_markdown: (input.body_markdown ?? '').slice(0, 50000),
      properties: input.properties ?? {},
      created_by: user.id,
    })
    .select(TEMPLATE_COLUMNS)
    .single();
  if (error || !data) {
    console.error('[Templates] create:', error);
    return { ok: false as const, error: toUserError(error, 'Could not save the template.') };
  }
  return { ok: true as const, template: data as CalendarTemplate };
}

/** Saves an existing post (title, tags, properties and its page's text) as a template. */
export async function saveTemplateFromEntry(entryId: string, name: string) {
  if (!isUuid(entryId)) return { ok: false as const, error: 'Post not found' };
  const supabase = await createClient();
  const { data: entry, error } = await supabase
    .from('calendar_entries')
    .select('business_id, node_id, platform, properties, node:nodes(title)')
    .eq('id', entryId)
    .maybeSingle();
  if (error || !entry) return { ok: false as const, error: 'Post not found' };

  let body = '';
  try {
    body = (await readNode(supabase, entry.business_id as string, entry.node_id as string)).markdown.trim();
  } catch (e) {
    console.error('[Templates] Could not read the post:', e);
    return { ok: false as const, error: 'Could not read the post’s text.' };
  }

  // Keep each property's type and label; values are post-specific, so clear them.
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((entry.properties as Record<string, unknown> | null) ?? {})) {
    if (v && typeof v === 'object' && 'type' in v) {
      const p = v as { type: string; label?: string; value?: unknown };
      props[k] = { type: p.type, label: p.label, value: p.type === 'checkbox' ? false : '' };
    }
  }

  return createTemplate({
    business_id: entry.business_id as string,
    name,
    title: ((entry.node as unknown as { title: string | null } | null)?.title) ?? '',
    tags: entry.platform as string | null,
    body_markdown: body,
    properties: props,
  });
}

export async function deleteTemplate(templateId: string) {
  if (!isUuid(templateId)) return { ok: false as const, error: 'Template not found' };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: 'Not authenticated' };

  const { data: tpl } = await supabase.from('calendar_templates').select('business_id').eq('id', templateId).maybeSingle();
  if (!tpl) return { ok: false as const, error: 'Template not found' };
  if (!canManage(await roleIn(supabase, tpl.business_id as string, user.id))) {
    return { ok: false as const, error: 'Only editors and admins can delete templates.' };
  }
  const { error } = await supabase.from('calendar_templates').delete().eq('id', templateId);
  if (error) {
    console.error('[Templates] delete:', error);
    return { ok: false as const, error: toUserError(error, 'Could not delete the template.') };
  }
  return { ok: true as const };
}

/**
 * A new post from a template, through the normal createCalendarEntry path
 * (approval rules, page body, sidebar node). Returns the same shape:
 * { data: entry, node } or { error }.
 */
export async function createEntryFromTemplate(templateId: string, publishDate: string | null) {
  if (!isUuid(templateId)) return { error: 'Template not found' };
  if (publishDate !== null && !DATE_RE.test(publishDate)) return { error: 'Bad date' };
  const supabase = await createClient();
  const { data: tpl, error } = await supabase
    .from('calendar_templates')
    .select(TEMPLATE_COLUMNS)
    .eq('id', templateId)
    .maybeSingle();
  if (error || !tpl) return { error: 'Template not found' };
  const t = tpl as CalendarTemplate;

  const md = t.body_markdown.trim();
  return createCalendarEntry({
    business_id: t.business_id,
    title: t.title.trim() || t.name,
    publish_date: publishDate,
    platform: t.tags,
    properties: t.properties ?? {},
    body: md ? markdownToProseMirror(md) : null,
  });
}
