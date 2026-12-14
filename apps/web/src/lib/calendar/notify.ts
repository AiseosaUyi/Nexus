// Content-calendar emails. Each send is claimed in calendar_notifications first
// (unique business/email/kind/dedupe_key), so a retried action or a second
// cron run never sends the same email twice. Never throws: an email failure
// must not fail the calendar change that caused it. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from '@/lib/supabase/service';
import { sendCalendarEmail } from '@/lib/email';

export type CalendarEmailKind =
  | 'assigned'
  | 'review_requested'
  | 'approved'
  | 'changes_requested'
  | 'comment'
  | 'due_tomorrow'
  | 'overdue'
  | 'client_review'
  | 'schedule_changed';

const LABEL: Record<CalendarEmailKind, string> = {
  assigned: 'Assigned to you',
  review_requested: 'Needs your approval',
  approved: 'Approved',
  changes_requested: 'Changes needed',
  comment: 'New comment',
  due_tomorrow: 'Due tomorrow',
  overdue: 'Overdue',
  client_review: 'Client feedback',
  schedule_changed: 'Posts rescheduled',
};

const CTA: Record<CalendarEmailKind, string> = {
  assigned: 'Open the post',
  review_requested: 'Review it',
  approved: 'Open the post',
  changes_requested: 'See what to change',
  comment: 'Read the comment',
  due_tomorrow: 'Open the post',
  overdue: 'Open the post',
  client_review: 'Read the feedback',
  schedule_changed: 'Open the calendar',
};

export interface CalendarEmail {
  kind: CalendarEmailKind;
  businessId: string;
  /** The post this is about; null for a digest about several posts. */
  entryId: string | null;
  nodeId: string;
  /** Link to this workspace path (e.g. '/calendar?date=…') instead of the post's page. */
  ctaPath?: string;
  postTitle: string;
  recipientUserIds: string[];
  excludeUserIds?: string[];
  headline: string;
  facts?: string[];
  quote?: string | null;
  dedupeKey: string;
}

/** The approvers to email: the configured list, else workspace ADMINs. */
export async function calendarApproverIds(svc: SupabaseClient, businessId: string): Promise<string[]> {
  const { data: biz } = await svc.from('businesses').select('calendar_approver_ids').eq('id', businessId).single();
  const configured = (biz?.calendar_approver_ids as string[] | null) ?? [];
  if (configured.length > 0) return configured;
  const { data: admins } = await svc
    .from('business_members')
    .select('user_id')
    .eq('business_id', businessId)
    .eq('role', 'ADMIN');
  return (admins ?? []).map((a) => a.user_id as string);
}

export async function sendCalendarNotification(email: CalendarEmail): Promise<number> {
  try {
    const svc = createServiceClient();
    const exclude = new Set(email.excludeUserIds ?? []);
    const ids = [...new Set(email.recipientUserIds)].filter((id) => id && !exclude.has(id));
    if (ids.length === 0) return 0;

    // Only current members of this workspace get emails.
    const { data: members } = await svc
      .from('business_members')
      .select('user_id')
      .eq('business_id', email.businessId)
      .in('user_id', ids);
    const memberIds = (members ?? []).map((m) => m.user_id as string);
    if (memberIds.length === 0) return 0;

    const [{ data: users }, { data: biz }] = await Promise.all([
      svc.from('users').select('id, email, full_name').in('id', memberIds),
      svc.from('businesses').select('name, slug').eq('id', email.businessId).single(),
    ]);
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') || '';
    const url = email.ctaPath
      ? `${baseUrl}/w/${biz?.slug ?? ''}${email.ctaPath}`
      : `${baseUrl}/w/${biz?.slug ?? ''}/n/${email.nodeId}`;
    const workspaceName = (biz?.name as string) || 'Nexus';

    // Recipients are independent: claim and send for each at the same time.
    const results = await Promise.all((users ?? []).map(async (u) => {
      const to = (u.email as string | null)?.trim().toLowerCase();
      if (!to) return 0;
      const { data: claimed, error: claimErr } = await svc
        .from('calendar_notifications')
        .upsert(
          {
            business_id: email.businessId,
            entry_id: email.entryId,
            recipient_email: to,
            kind: email.kind,
            dedupe_key: email.dedupeKey,
          },
          { onConflict: 'business_id,recipient_email,kind,dedupe_key', ignoreDuplicates: true }
        )
        .select('id');
      if (claimErr || !claimed || claimed.length === 0) return 0;
      const rowId = claimed[0].id as number;

      const result = await sendCalendarEmail({
        to,
        toName: (u.full_name as string) || undefined,
        workspaceName,
        subjectLabel: LABEL[email.kind],
        postTitle: email.postTitle || 'Untitled',
        headline: email.headline,
        facts: email.facts,
        quote: email.quote,
        ctaLabel: CTA[email.kind],
        ctaUrl: url,
      });
      if ('error' in result) {
        await svc.from('calendar_notifications').update({ error: result.error.slice(0, 500) }).eq('id', rowId);
      } else {
        await svc.from('calendar_notifications').update({ sent_at: new Date().toISOString() }).eq('id', rowId);
        return 1;
      }
      return 0;
    }));
    return results.reduce<number>((a, b) => a + b, 0);
  } catch (err) {
    console.error('[calendar notify] failed:', err);
    return 0;
  }
}
