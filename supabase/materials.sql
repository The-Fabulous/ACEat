begin;
create table if not exists public.material_editors (
  id uuid primary key references auth.users on delete cascade
);
alter table public.material_editors enable row level security;
revoke all on public.material_editors from public, anon, authenticated;
create or replace function public.can_edit_materials() returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.material_editors where id = auth.uid());
$$;
revoke all on function public.can_edit_materials() from public;
grant execute on function public.can_edit_materials() to anon,authenticated;

create table if not exists public.materials (
 id uuid primary key, kind text not null check(kind in ('book','exam')),
 title text not null check(length(trim(title)) between 1 and 160),
 subject text not null check(subject in ('mixed','math','reading')),
 first_page int not null default 1 check(first_page>=1),
 last_page int not null default 1 check(last_page between first_page and first_page+499),
 status text not null default 'queued' check(status in ('queued','running','failed','ready','published')),
 created_at timestamptz not null default now(), started_at timestamptz,
 pages int, chapters int, result jsonb, error text,
 check(status not in ('ready','published') or result is not null)
);
alter table public.materials enable row level security;
revoke all on public.materials from public,anon,authenticated;
grant select on public.materials to anon,authenticated;
grant insert(id,kind,title,subject,first_page,last_page) on public.materials to authenticated;
grant all on public.materials to service_role;
drop policy if exists read_materials on public.materials;
create policy read_materials on public.materials for select using(status='published' or public.can_edit_materials());
drop policy if exists enqueue_material on public.materials;
create policy enqueue_material on public.materials for insert to authenticated with check(public.can_edit_materials() and status='queued');
create or replace function public.material_action(target uuid, action text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.can_edit_materials() then raise exception 'Forbidden'; end if;
 update public.materials set status=action, error=null,started_at=null
 where id=target and ((status='ready' and action='published') or
 (status='published' and action='ready') or
 (action='queued' and (status='failed' or (status='running' and started_at<now()-interval '65 minutes'))));
 if not found then raise exception 'Invalid transition'; end if;
end $$;
revoke all on function public.material_action(uuid,text) from public;
grant execute on function public.material_action(uuid,text) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('aceat-materials','aceat-materials',false,52428800,array['application/pdf'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
drop policy if exists material_upload on storage.objects;
create policy material_upload on storage.objects for insert to authenticated with check(
 bucket_id='aceat-materials' and public.can_edit_materials()
 and name ~ '^[0-9a-f-]{36}/(paper|scoring)\.pdf$'
 and not exists(select 1 from public.materials m where m.id::text=split_part(name,'/',1)));
drop policy if exists material_read on storage.objects;
create policy material_read on storage.objects for select using(
 bucket_id='aceat-materials' and (public.can_edit_materials() or exists(
 select 1 from public.materials m where m.status='published' and m.id::text=split_part(name,'/',1))));
drop policy if exists material_cleanup on storage.objects;
create policy material_cleanup on storage.objects for delete to authenticated using(
 bucket_id='aceat-materials' and public.can_edit_materials() and not exists(
 select 1 from public.materials m where m.id::text=split_part(name,'/',1)));
commit;
