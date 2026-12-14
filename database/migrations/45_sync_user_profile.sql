-- 45_sync_user_profile.sql
-- public.users.full_name was only copied from auth metadata on INSERT (01_users.sql).
-- signUp sets `full_name` afterwards through the admin API, so the copy was null and
-- history, comments and suggestions showed the email's local part instead of a name.
-- Keep full_name and email in step with auth.users on UPDATE, and backfill.
-- Idempotent. Run in the Supabase SQL editor.

begin;

create or replace function public.sync_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  meta_name text := nullif(trim(new.raw_user_meta_data ->> 'full_name'), '');
begin
  update public.users u
     set full_name = coalesce(meta_name, u.full_name),
         email     = coalesce(new.email, u.email)
   where u.id = new.id
     and (u.full_name is distinct from coalesce(meta_name, u.full_name)
          or u.email is distinct from coalesce(new.email, u.email));
  return new;
end;
$$;

revoke execute on function public.sync_user_profile() from public, anon, authenticated;

drop trigger if exists on_auth_user_profile_updated on auth.users;
create trigger on_auth_user_profile_updated
  after update of raw_user_meta_data, email on auth.users
  for each row execute function public.sync_user_profile();

-- Backfill names that exist in auth metadata but never reached public.users.
update public.users u
   set full_name = nullif(trim(a.raw_user_meta_data ->> 'full_name'), '')
  from auth.users a
 where a.id = u.id
   and (u.full_name is null or trim(u.full_name) = '')
   and nullif(trim(a.raw_user_meta_data ->> 'full_name'), '') is not null;

commit;
