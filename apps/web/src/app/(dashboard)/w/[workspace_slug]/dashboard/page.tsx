import { redirect } from 'next/navigation';
import { getUserBusinessesCached, getTreeNodesCached, getTeamspacesCached } from '@/lib/data/queries';
import WorkspaceDashboardClient from '@/components/dashboard/WorkspaceDashboardClient';
import { getCalendarInbox } from '../inbox-actions';

export default async function WorkspaceDashboardPage({
  params,
}: {
  params: Promise<{ workspace_slug: string }>;
}) {
  const { workspace_slug } = await params;
  const businesses = await getUserBusinessesCached(); // deduped with the layout
  const activeBusiness = businesses.find((b: any) => b.slug === workspace_slug);
  if (!activeBusiness) redirect('/');

  const [teamspaces, allNodes, calendarInbox] = await Promise.all([
    getTeamspacesCached(activeBusiness.id),
    getTreeNodesCached(activeBusiness.id),
    getCalendarInbox(activeBusiness.id),
  ]);
  // The inbox never blocks Home: on error it comes back with empty buckets.

  const recentNodes = [...allNodes]
    .filter((n: any) => n.type === 'document')
    .sort(
      (a: any, b: any) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    )
    .slice(0, 6);

  return (
    <WorkspaceDashboardClient
      businessId={activeBusiness.id}
      workspaceSlug={workspace_slug}
      teamspaces={teamspaces}
      recentNodes={recentNodes}
      calendarInbox={calendarInbox}
    />
  );
}
