-- Edge Ledger sync: one-time setup for your own Supabase project.
-- In Supabase open SQL Editor, choose New query, paste all of this, press Run.
-- It is safe to run more than once.

-- 1) One table holds trades, screenshot details and app settings. Each row belongs to one signed-in user.
create table if not exists public.el_items (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind in ('trade', 'shot', 'kv')),
  id         text        not null,
  data       jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, kind, id)
);
create index if not exists el_items_user_updated on public.el_items (user_id, updated_at);

-- The server stamps every change, so devices can ask "what changed since I last looked".
create or replace function public.el_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists el_items_touch on public.el_items;
create trigger el_items_touch before insert or update on public.el_items
  for each row execute function public.el_touch();

-- Row level security: you can only read and write your own rows.
alter table public.el_items enable row level security;
drop policy if exists "el_items own rows" on public.el_items;
create policy "el_items own rows" on public.el_items
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.el_items from anon;
grant select, insert, update, delete on public.el_items to authenticated;

-- 2) A private storage bucket for chart screenshots. Files live in a folder named after your user id.
insert into storage.buckets (id, name, public)
values ('edge-ledger', 'edge-ledger', false)
on conflict (id) do nothing;

drop policy if exists "edge-ledger read own" on storage.objects;
create policy "edge-ledger read own" on storage.objects
  for select to authenticated
  using (bucket_id = 'edge-ledger' and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub'));

drop policy if exists "edge-ledger add own" on storage.objects;
create policy "edge-ledger add own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'edge-ledger' and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub'));

drop policy if exists "edge-ledger change own" on storage.objects;
create policy "edge-ledger change own" on storage.objects
  for update to authenticated
  using (bucket_id = 'edge-ledger' and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub'))
  with check (bucket_id = 'edge-ledger' and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub'));

drop policy if exists "edge-ledger remove own" on storage.objects;
create policy "edge-ledger remove own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'edge-ledger' and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub'));
