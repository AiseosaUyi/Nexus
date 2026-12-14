import type { ReactNode } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { getUserBusinessesCached } from '@/lib/data/queries';
import { lagosDate } from '@/lib/calendar/dates';
import {
  formatCount,
  formatRate,
  summarise,
  type PostResult,
  type PostSummary,
  type ResultEntry,
} from '@/lib/calendar/results';
import {
  formatDuration,
  medianApprovalHours,
  monthBounds,
  planCounts,
  resolveReportMonth,
  shiftMonth,
} from '@/lib/calendar/report';
import { RESULT_COLUMNS } from '@/lib/calendar/results-store';
import PrintButton from './PrintButton';

export const metadata = { title: 'Content report' };

type EntryRow = {
  id: string;
  node_id: string | null;
  publish_date: string | null;
  platform: string | null;
  status: string;
  created_at: string | null;
  approved_at?: string | null;
  node: { title?: string | null } | { title?: string | null }[] | null;
};

const titleOf = (e: EntryRow) => (Array.isArray(e.node) ? e.node[0]?.title : e.node?.title) ?? null;

function shortDate(d: string | null): string {
  if (!d) return '—';
  const [y, m, day] = d.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, day)),
  );
}

// Print: drop the app chrome and let the report run across pages in black on white.
const PRINT_CSS = `
@media print {
  @page { margin: 14mm; }
  aside, [data-print-hide] { display: none !important; }
  html, body, .h-screen, .h-full, .overflow-hidden, .overflow-y-auto, .overflow-auto {
    height: auto !important; overflow: visible !important;
  }
  #content-report { max-width: none !important; padding: 0 !important; }
  #content-report, #content-report * {
    color: #000 !important; background: transparent !important; border-color: #000 !important; box-shadow: none !important;
  }
  #content-report a { text-decoration: none !important; }
  #content-report section, #content-report tr { break-inside: avoid; }
}`;

export default async function CalendarReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace_slug: string }>;
  searchParams: Promise<{ month?: string | string[] }>;
}) {
  const [{ workspace_slug }, sp] = await Promise.all([params, searchParams]);
  const businesses = await getUserBusinessesCached();
  const business = businesses.find((b: any) => b.slug === workspace_slug);
  if (!business) redirect('/');

  const today = lagosDate();
  const month = resolveReportMonth(sp.month, today);
  const bounds = monthBounds(month);
  const next = monthBounds(shiftMonth(month, 1));
  const prevMonth = shiftMonth(month, -1);
  const nextMonth = shiftMonth(month, 1);
  const canGoNext = nextMonth <= today.slice(0, 7);

  const supabase = await createClient();
  const [{ data: entryData, error: entryError }, { count: nextPlanned }] = await Promise.all([
    supabase
      .from('calendar_entries')
      .select('*, node:nodes(id, title)')
      .eq('business_id', business.id)
      .gte('publish_date', bounds.start)
      .lte('publish_date', bounds.end)
      .order('publish_date', { ascending: true }),
    supabase
      .from('calendar_entries')
      .select('id', { count: 'exact', head: true })
      .eq('business_id', business.id)
      .gte('publish_date', next.start)
      .lte('publish_date', next.end)
      .neq('status', 'cancelled'),
  ]);
  if (entryError) console.error('[calendar-report] entries failed:', entryError);
  const entries = (entryData ?? []) as EntryRow[];

  let results: PostResult[] = [];
  if (entries.length) {
    const { data, error } = await supabase
      .from('calendar_post_results')
      .select(RESULT_COLUMNS)
      .eq('business_id', business.id)
      .in('entry_id', entries.map((e) => e.id));
    if (error) console.error('[calendar-report] results failed:', error);
    results = (data ?? []) as unknown as PostResult[];
  }

  const resultEntries: ResultEntry[] = entries.map((e) => ({
    id: e.id,
    node_id: e.node_id,
    publish_date: e.publish_date,
    platform: e.platform,
    title: titleOf(e),
  }));
  const summary = summarise(results, resultEntries);
  const plan = planCounts(entries);
  const turnaround = medianApprovalHours(entries);
  const hasResults = summary.posts.length > 0;
  const top = summary.posts.slice(0, 3);
  const bestTag = summary.byTag[0] ?? null;
  const bestDay = summary.byWeekday[0] ?? null;
  const base = `/w/${workspace_slug}`;
  const postHref = (p: PostSummary) => (p.nodeId ? `${base}/n/${p.nodeId}` : `${base}/calendar`);

  const headline = hasResults
    ? `${summary.best?.title} led ${bounds.label.split(' ')[0]}`
    : plan.published
      ? `${plan.published} ${plan.published === 1 ? 'post' : 'posts'} went out in ${bounds.label.split(' ')[0]}`
      : `A quiet ${bounds.label.split(' ')[0]}`;
  const subhead = hasResults
    ? `${summary.totals.posts} ${summary.totals.posts === 1 ? 'post' : 'posts'} with results, ${formatCount(summary.totals.engagement)} engagements at ${formatRate(summary.totals.rate)}.`
    : `${plan.published} of ${plan.planned} planned ${plan.planned === 1 ? 'post' : 'posts'} published. No results recorded yet.`;

  return (
    <div className="h-full overflow-y-auto custom-scrollbar bg-background">
      <style>{PRINT_CSS}</style>

      {/* Toolbar (not printed) */}
      <div
        data-print-hide
        className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-border/40 bg-background/95 backdrop-blur px-4 md:px-8 py-2.5"
      >
        <div className="flex items-center gap-2 text-[13px]">
          <Link href={`${base}/calendar`} className="text-muted hover:text-foreground">
            Calendar
          </Link>
          <span className="text-muted">/</span>
          <span className="font-semibold text-foreground">Report</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Link
            href={`${base}/calendar/report?month=${prevMonth}`}
            aria-label="Previous month"
            className="rounded-md p-1.5 text-foreground/70 hover:bg-hover hover:text-foreground"
          >
            <ChevronLeft className="w-4 h-4" />
          </Link>
          <form method="get" className="flex items-center gap-1.5">
            <label className="sr-only" htmlFor="report-month">
              Month
            </label>
            <input
              id="report-month"
              type="month"
              name="month"
              defaultValue={month}
              max={today.slice(0, 7)}
              className="rounded-md border border-border/40 bg-transparent px-2 py-1 text-[12px] text-foreground"
            />
            <button type="submit" className="rounded-md border border-border/40 px-2 py-1 text-[12px] text-foreground/80 hover:bg-hover">
              Go
            </button>
          </form>
          {canGoNext ? (
            <Link
              href={`${base}/calendar/report?month=${nextMonth}`}
              aria-label="Next month"
              className="rounded-md p-1.5 text-foreground/70 hover:bg-hover hover:text-foreground"
            >
              <ChevronRight className="w-4 h-4" />
            </Link>
          ) : (
            <span className="p-1.5 text-foreground/20" aria-hidden>
              <ChevronRight className="w-4 h-4" />
            </span>
          )}
          <span className="ml-1">
            <PrintButton />
          </span>
        </div>
      </div>

      <article id="content-report" className="mx-auto max-w-[1000px] px-4 md:px-8 py-8 text-foreground">
        {/* Masthead */}
        <div className="border-b-[3px] border-double border-foreground pb-2 text-center">
          <div className="flex justify-between border-b border-foreground pb-2 mb-3 text-[11px] uppercase tracking-[0.14em] text-muted">
            <span>{business.name}</span>
            <span>Content report</span>
          </div>
          <h1 className="font-serif text-[clamp(36px,7vw,72px)] font-black leading-none tracking-tight">The Monthly Report</h1>
          <p className="font-serif italic text-[14px] text-foreground/70 mt-2">What went out, how it did, and what comes next</p>
          <div className="mt-3 flex justify-between border-t border-foreground pt-2 text-[11px] uppercase tracking-[0.14em]">
            <span>{bounds.label}</span>
            <span>
              {plan.published} published · {plan.planned} planned
            </span>
          </div>
        </div>

        {/* Lead */}
        <section className="grid md:grid-cols-[2.2fr_1fr] border-b-2 border-foreground">
          <div className="py-6 md:pr-7 md:border-r-2 border-foreground">
            <p className="text-center text-[11px] uppercase tracking-[0.2em] text-accent border-b border-foreground/60 pb-2 mb-4">
              {hasResults ? 'Top story' : 'This month'}
            </p>
            <h2 className="font-serif text-center text-[clamp(28px,4.6vw,48px)] font-black leading-[1.02]">{headline}</h2>
            <p className="font-serif italic text-center text-[16px] text-foreground/75 border-y border-foreground/60 py-2 my-4">
              {subhead}
            </p>

            {hasResults ? (
              <ol className="space-y-4">
                {top.map((p, i) => (
                  <li key={p.entryId} className="flex gap-4 border-b border-foreground/20 pb-4 last:border-0">
                    <span className="font-serif text-[40px] font-black leading-none text-accent w-8 shrink-0">{i + 1}</span>
                    <div className="min-w-0">
                      <Link href={postHref(p)} className="font-serif text-[20px] font-bold leading-tight hover:underline">
                        {p.title}
                      </Link>
                      <p className="mt-0.5 text-[11px] uppercase tracking-[0.12em] text-muted">
                        {shortDate(p.publishDate)}
                        {p.tags.length > 0 && ` · ${p.tags.join(', ')}`}
                      </p>
                      <p className="mt-1.5 text-[14px] text-foreground/80">
                        {formatCount(p.engagement)} engagements · {formatRate(p.rate)} rate
                        {p.metrics.reach !== null && ` · ${formatCount(p.metrics.reach)} reach`}
                        {p.metrics.clicks !== null && ` · ${formatCount(p.metrics.clicks)} clicks`}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyResults month={bounds.label} calendarHref={`${base}/calendar`} />
            )}
          </div>

          <aside className="py-6 md:pl-6 space-y-5 text-[14px]">
            <Brief label="Best tag">
              {bestTag ? (
                <>
                  <b className="font-serif text-[18px]">{bestTag.key}</b>
                  <span className="block text-foreground/70">
                    {formatCount(bestTag.avgEngagement)} avg engagements over {bestTag.posts}{' '}
                    {bestTag.posts === 1 ? 'post' : 'posts'}, {formatRate(bestTag.avgRate)} rate
                  </span>
                </>
              ) : (
                <span className="text-muted">Needs results</span>
              )}
            </Brief>
            <Brief label="Best day to post">
              {bestDay ? (
                <>
                  <b className="font-serif text-[18px]">{bestDay.key}</b>
                  <span className="block text-foreground/70">
                    {formatCount(bestDay.avgEngagement)} avg engagements over {bestDay.posts}{' '}
                    {bestDay.posts === 1 ? 'post' : 'posts'}
                  </span>
                </>
              ) : (
                <span className="text-muted">Needs results</span>
              )}
            </Brief>
            <Brief label="Plan vs actual">
              <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 tabular-nums">
                <dt className="text-foreground/70">Planned</dt>
                <dd className="text-right font-semibold">{plan.planned}</dd>
                <dt className="text-foreground/70">Published</dt>
                <dd className="text-right font-semibold">{plan.published}</dd>
                <dt className="text-foreground/70">Cancelled</dt>
                <dd className="text-right font-semibold">{plan.cancelled}</dd>
                <dt className="text-foreground/70">Not out yet</dt>
                <dd className="text-right font-semibold">{plan.open}</dd>
              </dl>
            </Brief>
            <Brief label="Approval turnaround">
              <b className="font-serif text-[18px]">{formatDuration(turnaround)}</b>
              <span className="block text-foreground/70">
                {turnaround === null ? 'No approvals recorded this month' : 'Median, from created to approved'}
              </span>
            </Brief>
            <Brief label={`Coming in ${next.label.split(' ')[0]}`}>
              <b className="font-serif text-[18px]">
                {nextPlanned ?? 0} {nextPlanned === 1 ? 'post' : 'posts'}
              </b>
              <span className="block text-foreground/70">planned so far</span>
            </Brief>
          </aside>
        </section>

        {hasResults && (
          <>
            {/* Totals */}
            <SectionHead title="By the numbers" edition={bounds.label} />
            <section className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 border-y-2 border-foreground">
              {[
                ['Reach', formatCount(summary.totals.reach)],
                ['Impressions', formatCount(summary.totals.impressions)],
                ['Engagements', formatCount(summary.totals.engagement)],
                ['Rate', formatRate(summary.totals.rate)],
                ['Clicks', formatCount(summary.totals.clicks)],
                ['Video views', formatCount(summary.totals.video_views)],
              ].map(([label, value]) => (
                <div key={label} className="px-3 py-4 text-center border-foreground/30 [&:not(:last-child)]:border-r">
                  <div className="font-serif text-[26px] font-black tabular-nums leading-none">{value}</div>
                  <div className="mt-1.5 text-[10px] uppercase tracking-[0.16em] text-muted">{label}</div>
                </div>
              ))}
            </section>

            {/* All posts */}
            <SectionHead title="Every post" edition={`${summary.posts.length} with results`} />
            <section className="border-2 border-foreground">
              <div className="bg-foreground text-background text-center text-[11px] uppercase tracking-[0.2em] py-2">
                Ranked by engagements
              </div>
              <table className="w-full text-[14px]">
                <thead>
                  <tr className="text-[10px] uppercase tracking-[0.14em] text-muted text-left">
                    <th className="px-4 py-2 font-normal">Date</th>
                    <th className="px-2 py-2 font-normal">Post</th>
                    <th className="px-2 py-2 font-normal text-right">Reach</th>
                    <th className="px-2 py-2 font-normal text-right">Engagements</th>
                    <th className="px-4 py-2 font-normal text-right">Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.posts.map((p) => (
                    <tr key={p.entryId} className="border-t border-foreground/20 align-top">
                      <td className="px-4 py-2.5 font-serif font-bold text-accent whitespace-nowrap">{shortDate(p.publishDate)}</td>
                      <td className="px-2 py-2.5">
                        <Link href={postHref(p)} className="hover:underline">
                          {p.title}
                        </Link>
                        {p.tags.length > 0 && <span className="block text-[11px] text-muted">{p.tags.join(', ')}</span>}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{formatCount(p.metrics.reach)}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{formatCount(p.engagement)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{formatRate(p.rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            {/* Tags and weekdays */}
            <section className="grid md:grid-cols-2 gap-8 mt-8">
              <GroupTable title="By tag" rows={summary.byTag.map((g) => ({ ...g, label: g.key }))} />
              <GroupTable title="By weekday" rows={summary.byWeekday.map((g) => ({ ...g, label: g.key }))} />
            </section>

            {summary.worst && (
              <p className="mt-8 font-serif italic text-[15px] text-foreground/75 border-t border-foreground/40 pt-3">
                Quietest post: {summary.worst.title} ({shortDate(summary.worst.publishDate)}),{' '}
                {formatCount(summary.worst.engagement)} engagements.
              </p>
            )}
          </>
        )}

        <footer className="mt-10 border-t-2 border-foreground pt-3 text-center text-[11px] uppercase tracking-[0.12em] text-muted">
          Engagements are likes, comments, shares and saves. Rate is engagements over reach, or impressions when reach is missing.
        </footer>
      </article>
    </div>
  );
}

function SectionHead({ title, edition }: { title: string; edition: string }) {
  return (
    <div className="flex items-center gap-4 mt-10 mb-4">
      <h2 className="font-serif text-[clamp(22px,3vw,32px)] font-black whitespace-nowrap">{title}</h2>
      <div className="flex-1 border-t-[3px] border-double border-foreground" />
      <span className="text-[11px] uppercase tracking-[0.12em] text-muted whitespace-nowrap">{edition}</span>
    </div>
  );
}

function Brief({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-b border-dotted border-foreground/50 pb-3">
      <span className="block text-[10px] uppercase tracking-[0.16em] text-accent mb-1">{label}</span>
      {children}
    </div>
  );
}

function GroupTable({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; posts: number; avgEngagement: number; avgRate: number | null }[];
}) {
  return (
    <div>
      <h3 className="font-serif text-[20px] font-bold border-b border-foreground pb-1 mb-2">{title}</h3>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-[10px] uppercase tracking-[0.14em] text-muted text-left">
            <th className="py-1 font-normal" />
            <th className="py-1 font-normal text-right">Posts</th>
            <th className="py-1 font-normal text-right">Avg eng.</th>
            <th className="py-1 font-normal text-right">Avg rate</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-t border-dotted border-foreground/40">
              <td className="py-1.5">{r.label}</td>
              <td className="py-1.5 text-right tabular-nums">{r.posts}</td>
              <td className="py-1.5 text-right tabular-nums">{formatCount(r.avgEngagement)}</td>
              <td className="py-1.5 text-right tabular-nums">{formatRate(r.avgRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EmptyResults({ month, calendarHref }: { month: string; calendarHref: string }) {
  return (
    <div className="border-[3px] border-double border-foreground p-6 text-center">
      <h3 className="font-serif text-[22px] font-black">No results for {month} yet</h3>
      <p className="font-serif italic text-[15px] text-foreground/75 mt-2 max-w-[48ch] mx-auto">
        Results fill this page: reach, likes, comments, shares and saves for each post.
      </p>
      <ul className="mt-4 text-left text-[14px] space-y-2 max-w-[52ch] mx-auto">
        <li>
          <b>In the calendar:</b> open a published post and fill in its Results section. Numbers save as you go.
        </li>
        <li>
          <b>From an agent:</b> connect an analytics agent to the Nexus MCP and have it call{' '}
          <code className="text-[12px]">nexus_record_post_results</code> with the post and its numbers.
        </li>
      </ul>
      <Link
        href={calendarHref}
        data-print-hide
        className="mt-5 inline-flex items-center rounded-md bg-cta text-cta-foreground px-3 py-1.5 text-[12px] font-semibold"
      >
        Open the calendar
      </Link>
    </div>
  );
}
