import React from 'react';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import {
  Bell,
  Clock,
  MessageSquare,
  FileEdit,
  PlusCircle,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  Inbox,
  ArrowRight,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUser, getUserBusinessesCached } from '@/lib/data/queries';
import { isApprover } from '@/lib/calendar/approval';
import {
  getWorkspaceActivity,
  formatRelativeTime,
  filterActivity,
  groupActivity,
  isActivityFilter,
  type ActivityFilter,
  type ActivityKind,
} from '@/lib/data/activity';
import { CalendarReviewButtons } from '@/components/dashboard/UpdatesFeed';

interface UpdatesProps {
  params: Promise<{
    workspace_slug: string;
  }>;
  searchParams: Promise<{ filter?: string | string[] }>;
}

const KIND_STYLE: Record<ActivityKind, { icon: LucideIcon; color: string; bg: string; fallbackActor: string }> = {
  page_created: { icon: PlusCircle, color: 'text-cta', bg: 'bg-cta/10', fallbackActor: 'Someone' },
  page_edited: { icon: FileEdit, color: 'text-amber-500', bg: 'bg-amber-500/10', fallbackActor: 'Page update' },
  comment: { icon: MessageSquare, color: 'text-emerald-500', bg: 'bg-emerald-500/10', fallbackActor: 'Someone' },
  calendar_approved: { icon: CalendarCheck, color: 'text-accent', bg: 'bg-accent/10', fallbackActor: 'Someone' },
  calendar_status: { icon: CalendarClock, color: 'text-accent', bg: 'bg-accent/10', fallbackActor: 'Content calendar' },
};

const FILTER_LABELS: Record<ActivityFilter, string> = {
  all: 'All',
  calendar: 'Calendar',
  pages: 'Pages',
  comments: 'Comments',
};

const EMPTY_COPY: Record<ActivityFilter, string> = {
  all: 'New pages, edits, comments and content-calendar changes in this workspace will show up here.',
  calendar: 'No content-calendar activity yet.',
  pages: 'No page activity yet.',
  comments: 'No comments yet.',
};

/** Whether the viewer may approve calendar posts in this workspace. */
async function viewerCanApprove(businessId: string): Promise<boolean> {
  try {
    const user = await getCurrentUser();
    if (!user) return false;
    const supabase = await createClient();
    const svc = (await import('@/lib/supabase/service')).createServiceClient();
    const [{ data: member }, { data: biz }] = await Promise.all([
      supabase.from('business_members').select('role').eq('business_id', businessId).eq('user_id', user.id).maybeSingle(),
      svc.from('businesses').select('calendar_approver_ids').eq('id', businessId).single(),
    ]);
    if (!member) return false;
    return isApprover({
      approverIds: (biz?.calendar_approver_ids as string[] | null) ?? [],
      userId: user.id,
      role: member.role as string | null,
    });
  } catch (err) {
    console.error('[updates] approver check failed:', err);
    return false;
  }
}

const linkClass =
  'inline-flex items-center gap-1 text-[12px] font-semibold text-foreground/60 hover:text-foreground transition-colors';

export default async function UpdatesPage({ params, searchParams }: UpdatesProps) {
  const [{ workspace_slug }, sp] = await Promise.all([params, searchParams]);
  const rawFilter = Array.isArray(sp.filter) ? sp.filter[0] : sp.filter;
  const filter: ActivityFilter = isActivityFilter(rawFilter) ? rawFilter : 'all';

  const businesses = await getUserBusinessesCached();
  const activeBusiness = businesses.find((b: { slug?: string }) => b?.slug === workspace_slug);
  if (!activeBusiness) redirect('/');

  const supabase = await createClient();
  const activities = await getWorkspaceActivity(supabase, activeBusiness.id, workspace_slug, filter === 'all' ? 50 : 150);
  const groups = groupActivity(filterActivity(activities, filter));
  const needsApprover = groups.some((g) => g.calendar?.status === 'in_review');
  const canApprove = needsApprover ? await viewerCanApprove(activeBusiness.id) : false;
  const now = new Date();
  const base = `/w/${workspace_slug}/updates`;

  return (
    <div className="flex flex-col h-full bg-background overflow-y-auto selection:bg-accent/30 custom-scrollbar">
      <div className="w-full max-w-3xl mx-auto px-6 py-8 md:py-20 pb-40">

        {/* Header Section */}
        <div className="space-y-2 mb-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
          <div className="flex items-center gap-2 text-muted mb-4 uppercase tracking-[0.15em] text-[10px] font-bold">
            <Bell className="w-3.5 h-3.5" />
            <span>Activity Feed</span>
          </div>
          <h1 className="text-4xl font-black font-display tracking-tight text-foreground">
            Updates & Activity
          </h1>
          <p className="text-muted/60 text-[15px] font-medium leading-relaxed">
            Stay in sync with your team. See what’s changed and act on what needs you.
          </p>
        </div>

        {/* Filter row */}
        <nav aria-label="Filter updates" className="flex flex-wrap items-center gap-1 mb-8 p-0.5 rounded-lg border border-border w-fit">
          {(Object.keys(FILTER_LABELS) as ActivityFilter[]).map((f) => (
            <Link
              key={f}
              href={f === 'all' ? base : `${base}?filter=${f}`}
              aria-current={filter === f ? 'page' : undefined}
              className={cn(
                'px-3 py-1 text-[12px] font-medium rounded-md transition-colors',
                filter === f ? 'bg-foreground/10 text-foreground' : 'text-foreground/50 hover:text-foreground'
              )}
            >
              {FILTER_LABELS[f]}
            </Link>
          ))}
        </nav>

        {groups.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center gap-3 py-20 rounded-2xl border border-dashed border-border/20 animate-in fade-in duration-700">
            <div className="w-12 h-12 rounded-xl bg-accent/10 text-accent flex items-center justify-center">
              <Inbox className="w-6 h-6" />
            </div>
            <h2 className="text-sm font-bold text-foreground">No activity yet</h2>
            <p className="text-[13px] text-muted/60 font-medium max-w-xs">{EMPTY_COPY[filter]}</p>
          </div>
        ) : (
          /* Activity Timeline */
          <ol className="space-y-4 animate-in fade-in slide-in-from-bottom-8 duration-1000 delay-300">
            {groups.map((group, idx) => {
              const latest = group.items[0];
              const style = KIND_STYLE[latest.kind];
              const Icon = style.icon;
              const many = group.items.length > 1;
              const showReview = canApprove && group.calendar?.status === 'in_review';
              const calendarHref = group.calendar
                ? `/w/${workspace_slug}/calendar${group.calendar.publishDate ? `?date=${group.calendar.publishDate}` : ''}`
                : null;
              const hasComment = group.items.some((i) => i.kind === 'comment');
              const threadHref = `${group.targetHref}${group.threadId ? `?thread=${group.threadId}` : ''}`;
              return (
                <li key={group.id} className="relative pl-14 pb-8 group last:pb-0">
                  {/* Connector Line */}
                  {idx !== groups.length - 1 && (
                    <div className="absolute left-[19px] top-10 bottom-0 w-[1.5px] bg-border/10 group-hover:bg-border/20 transition-colors" />
                  )}

                  {/* Icon Circle */}
                  <div className={cn('absolute left-0 top-1 w-10 h-10 rounded-full border border-background shadow-xs flex items-center justify-center z-10 transition-transform group-hover:scale-110', style.bg, style.color)}>
                    <Icon className="w-4 h-4" />
                  </div>

                  {/* Content */}
                  <div className="flex flex-col gap-1 pt-1">
                    <Link href={group.targetHref} className="flex flex-col gap-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
                      <div className="flex items-center justify-between">
                        <span className="text-[14px] font-bold text-foreground/80 group-hover:text-foreground">
                          {many ? `${group.items.length} updates to ${group.targetTitle}` : latest.actorName ?? style.fallbackActor}
                        </span>
                        <time
                          dateTime={latest.at}
                          title={new Date(latest.at).toLocaleString('en-US')}
                          className="flex items-center gap-1.5 text-[11px] text-muted/40 font-bold uppercase tracking-widest whitespace-nowrap ml-4"
                        >
                          <Clock className="w-3 h-3" /> {formatRelativeTime(latest.at, now)}
                        </time>
                      </div>
                      {!many && (
                        <p className="text-sm text-muted/60 leading-relaxed font-medium">
                          {latest.title}{' '}
                          <span className="text-cta/60 font-black tracking-tight group-hover:text-cta transition-colors">
                            {latest.targetTitle}
                          </span>
                        </p>
                      )}
                    </Link>

                    {many && (
                      <ul className="flex flex-col gap-0.5 mt-0.5">
                        {group.items.map((item) => (
                          <li key={item.id} className="flex items-center justify-between gap-3 text-[13px] text-muted/70">
                            <span className="truncate">
                              {item.actorName && <span className="font-semibold text-foreground/70">{item.actorName} · </span>}
                              {item.title.replace(/ (on)$/, '')}
                            </span>
                            <span className="text-[11px] text-muted/40 whitespace-nowrap">{formatRelativeTime(item.at, now)}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {(showReview || calendarHref || hasComment) && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-2">
                        {showReview && group.calendar && (
                          <CalendarReviewButtons businessId={activeBusiness.id} entryId={group.calendar.entryId} />
                        )}
                        {hasComment && (
                          <Link href={threadHref} className={linkClass}>
                            <MessageSquare className="w-3.5 h-3.5" /> Open thread
                          </Link>
                        )}
                        {calendarHref && (
                          <Link href={calendarHref} className={linkClass}>
                            <CalendarDays className="w-3.5 h-3.5" /> Open in calendar <ArrowRight className="w-3 h-3" />
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

      </div>
    </div>
  );
}
