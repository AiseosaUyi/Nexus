// Page-leave flush for rescheduled posts: the calendar sends a beacon here when
// the person closes the tab or leaves the calendar, which counts as "done
// rearranging". Same work as the "Notify approvers" button.

import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { flushScheduleChanges } from '@/lib/calendar/schedule-changes';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request): Promise<Response> {
  // Beacons are same-origin; refuse anything else.
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin && host && new URL(origin).host !== host) return new Response(null, { status: 403 });

  let businessId = '';
  try {
    const body = JSON.parse(await request.text()) as { businessId?: unknown };
    businessId = typeof body.businessId === 'string' ? body.businessId : '';
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!UUID.test(businessId)) return new Response(null, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new Response(null, { status: 401 });
  const { data: member } = await supabase
    .from('business_members').select('role').eq('business_id', businessId).eq('user_id', user.id).maybeSingle();
  if (!member) return new Response(null, { status: 403 });

  const sent = await flushScheduleChanges(createServiceClient(), businessId, user.id);
  return Response.json({ sent });
}
