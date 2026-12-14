import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { requireToolScope, mcpToolResult, mcpToolError, type ToolHandlerExtra } from '@/lib/mcp/context';
import { registerAuditedTool } from '@/lib/mcp/audit';
import { entryTags } from '@/lib/calendar/view';
import { cleanMetrics, engagement, engagementRate, summarise, type PostResult } from '@/lib/calendar/results';
import { normaliseChannel, normaliseUrl, RESULT_COLUMNS, writePostResult } from '@/lib/calendar/results-store';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const count = z.number().int().min(0).max(2_147_483_647).nullable().optional();

const METRIC_ARGS = [
  ['impressions', 'impressions'],
  ['reach', 'reach'],
  ['likes', 'likes'],
  ['comments', 'comments'],
  ['shares', 'shares'],
  ['saves', 'saves'],
  ['clicks', 'clicks'],
  ['videoViews', 'video_views'],
] as const;

interface RecordArgs {
  entryId?: string;
  nodeId?: string;
  channel?: string;
  url?: string;
  notes?: string;
  impressions?: number | null;
  reach?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  clicks?: number | null;
  videoViews?: number | null;
}

export function registerResultsTools(server: McpServer) {
  registerAuditedTool(
    server,
    {
      name: 'nexus_record_post_results',
      scope: 'calendar:write',
      mutates: true,
      description: 'Records results (reach, likes, ...) for a published calendar post, per channel.',
    },
    {
      title: 'Record post results',
      description:
        'Creates or updates the results for one calendar post and channel. Identify the post by entryId (calendar entry id) or nodeId (its document). channel is one of the post\'s tags (e.g. "Instagram"); leave it out for a combined all-channels total. Only the numbers you pass change; pass null to clear one. Use it to push numbers in from an analytics tool. Mutates data.',
      inputSchema: {
        entryId: z.string().optional(),
        nodeId: z.string().optional(),
        channel: z.string().optional(),
        url: z.string().optional(),
        notes: z.string().max(2000).optional(),
        impressions: count,
        reach: count,
        likes: count,
        comments: count,
        shares: count,
        saves: count,
        clicks: count,
        videoViews: count,
      },
    },
    async (args: RecordArgs, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, 'calendar:write');
      if (!gate.ok) return gate.error;
      const { businessId, db } = gate.context;
      if (!args.entryId && !args.nodeId) return mcpToolError('Pass entryId or nodeId.');
      try {
        let q = db.from('calendar_entries').select('id, node_id, platform, status, publish_date').eq('business_id', businessId);
        q = args.entryId ? q.eq('id', args.entryId) : q.eq('node_id', args.nodeId as string);
        const { data: entry, error: entryError } = await q.maybeSingle();
        if (entryError) return mcpToolError(entryError.message);
        if (!entry) return mcpToolError('Calendar entry not found');

        const url = normaliseUrl(args.url);
        if (args.url !== undefined && url === undefined) return mcpToolError('url must be an http(s) link');

        // Use the post's own spelling of a tag when the channel matches one.
        let channel = normaliseChannel(args.channel);
        if (channel) {
          const tag = entryTags(entry.platform as string | null).find((t) => t.toLowerCase() === channel!.toLowerCase());
          if (tag) channel = tag;
        }

        const { notes } = args;
        const raw: Record<string, unknown> = {};
        for (const [arg, col] of METRIC_ARGS) if (args[arg] !== undefined) raw[col] = args[arg];
        const metrics = cleanMetrics(raw);

        const res = await writePostResult(db, {
          businessId,
          entryId: entry.id as string,
          channel,
          metrics,
          url,
          notes: notes === undefined ? undefined : notes.trim() || null,
          source: 'mcp',
          recordedBy: null,
        });
        if (!res.ok) return mcpToolError(res.error.message ?? 'Could not save results');
        const row = res.row as unknown as PostResult;
        return mcpToolResult({
          result: row,
          engagement: engagement(row),
          engagementRate: engagementRate(row),
          entryStatus: entry.status,
          note:
            entry.status === 'published'
              ? undefined
              : `This post's status is ${entry.status}, not published. Results were saved anyway.`,
        });
      } catch (e) {
        return mcpToolError(e instanceof Error ? e.message : String(e));
      }
    },
  );

  registerAuditedTool(
    server,
    {
      name: 'nexus_post_results',
      scope: 'calendar:read',
      mutates: false,
      description: 'Post results in a date range, with totals, best and worst posts, and per-tag and per-weekday averages.',
    },
    {
      title: 'Post results',
      description:
        'Results for calendar posts with publish_date in [from, to] (YYYY-MM-DD), plus a summary: totals, engagement rate (likes+comments+shares+saves over reach, or impressions), best and worst posts, and averages per tag and per weekday. Read-only.',
      inputSchema: { from: z.string(), to: z.string() },
    },
    async ({ from, to }: { from: string; to: string }, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, 'calendar:read');
      if (!gate.ok) return gate.error;
      const { businessId, db } = gate.context;
      if (!DATE_RE.test(from) || !DATE_RE.test(to)) return mcpToolError('from and to must be YYYY-MM-DD');
      try {
        const { data: entries, error } = await db
          .from('calendar_entries')
          .select('id, node_id, publish_date, platform, status, node:nodes(title)')
          .eq('business_id', businessId)
          .gte('publish_date', from)
          .lte('publish_date', to)
          .order('publish_date', { ascending: true });
        if (error) return mcpToolError(error.message);
        const list = entries ?? [];
        const ids = list.map((e) => e.id as string);

        let results: PostResult[] = [];
        if (ids.length) {
          const { data, error: rErr } = await db
            .from('calendar_post_results')
            .select(RESULT_COLUMNS)
            .eq('business_id', businessId)
            .in('entry_id', ids);
          if (rErr) return mcpToolError(rErr.message);
          results = (data ?? []) as unknown as PostResult[];
        }

        const summary = summarise(
          results,
          list.map((e) => ({
            id: e.id as string,
            node_id: e.node_id as string,
            publish_date: e.publish_date as string | null,
            platform: e.platform as string | null,
            title: ((Array.isArray(e.node) ? e.node[0] : e.node) as { title?: string } | null)?.title ?? null,
          })),
        );
        const published = list.filter((e) => e.status === 'published');
        const withResults = new Set(results.map((r) => r.entry_id));
        return mcpToolResult({
          from,
          to,
          summary,
          results,
          publishedWithoutResults: published
            .filter((e) => !withResults.has(e.id as string))
            .map((e) => ({ entryId: e.id, nodeId: e.node_id, publishDate: e.publish_date, tags: entryTags(e.platform as string | null) })),
        });
      } catch (e) {
        return mcpToolError(e instanceof Error ? e.message : String(e));
      }
    },
  );
}
