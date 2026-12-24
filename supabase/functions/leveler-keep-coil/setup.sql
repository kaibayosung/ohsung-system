-- 올릴 때 한 번 실행. live=false 로 시작해 확인한 뒤 켠다.
create table public.leveler_keep_coil_state (id int primary key default 1 check (id = 1), live boolean not null default false, state jsonb);
create table public.leveler_keep_coil_log (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(), work_date date not null,
  kind text not null check (kind in ('auto','dry','hold')), lost text not null, coil text, box int, erp_id bigint, ok boolean, data jsonb,
  unique (lost, kind));
insert into public.leveler_keep_coil_state (id) values (1);
alter table public.leveler_keep_coil_state enable row level security;
alter table public.leveler_keep_coil_log enable row level security;
grant select, insert, update, delete on public.leveler_keep_coil_state, public.leveler_keep_coil_log to service_role;
-- 11:00~14:59 KST 매분
select cron.schedule('leveler-keep-coil', '* 2-5 * * *', $$select net.http_post(url := 'https://mnlnbwcbgfgftdgawanh.supabase.co/functions/v1/leveler-keep-coil',
  headers := '{"Content-Type":"application/json"}'::jsonb, body := '{"action":"tick"}'::jsonb, timeout_milliseconds := 120000);$$);
