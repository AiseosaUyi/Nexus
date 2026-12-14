import { redirect } from 'next/navigation';
import { getCalendarEntries } from '../actions';
import ContentCalendar from '@/components/dashboard/ContentCalendar';
import { getCalendarInbox } from '../inbox-actions';
import { getCurrentUser, getTeamspacesCached, getUserBusinessesCached } from '@/lib/data/queries';

export default async function CalendarPage({
  params,
}: {
  params: Promise<{ workspace_slug: string }>;
}) {
  const { workspace_slug } = await params;
  // Cached: the layout already loaded these for this request.
  const businesses = await getUserBusinessesCached();
  const activeBusiness = businesses.find((b: any) => b.slug === workspace_slug);
  if (!activeBusiness) redirect('/');

  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 1-12

  const [teamspaces, { data: initialEntries }, inbox, user] = await Promise.all([
    getTeamspacesCached(activeBusiness.id),
    getCalendarEntries(activeBusiness.id, year, month),
    getCalendarInbox(activeBusiness.id),
    getCurrentUser(),
  ]);

  return (
    <ContentCalendar
      businessId={activeBusiness.id}
      workspaceSlug={workspace_slug}
      teamspaces={teamspaces}
      initialEntries={initialEntries ?? []}
      initialYear={year}
      initialMonth={month}
      currentUserId={user?.id ?? null}
      inbox={inbox}
    />
  );
}
