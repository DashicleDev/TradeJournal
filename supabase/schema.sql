-- Trade Journal — database schema (Supabase / Postgres)
-- Reference copy of what runs in the Supabase project, for reading and for setting up a fresh project.
-- Every table has row-level security (RLS) on: the browser only ever uses the public anon key,
-- so these policies are what keep each user's data private.

-- ---------------------------------------------------------------------------
-- Journal data: one row per document (trade, account, project, review, settings)
-- ---------------------------------------------------------------------------
create table public.docs (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  data       jsonb not null,          -- the document itself; its shape is defined by the app
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.docs enable row level security;
create policy "own rows" on public.docs for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Chart screenshots: private bucket, one folder per user (<user id>/<file>)
insert into storage.buckets (id, name, public) values ('shots', 'shots', false);
create policy "own shots read"   on storage.objects for select using (bucket_id = 'shots' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own shots write"  on storage.objects for insert with check (bucket_id = 'shots' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own shots delete" on storage.objects for delete using (bucket_id = 'shots' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------------
-- Roles and features
-- ---------------------------------------------------------------------------
-- A role is a named set of features, e.g. {"grade": true, "ext": false}.
-- "admin" and "user" always exist; new sign-ups are "user".
create table public.app_roles (
  key        text primary key check (key ~ '^[a-z0-9_-]{1,40}$'),
  name       text not null check (length(name) between 1 and 40),
  features   jsonb not null default '{}'::jsonb,
  sort       int not null default 100,
  created_at timestamptz not null default now()
);
alter table public.app_roles enable row level security;
create policy "Signed-in users read roles" on public.app_roles for select to authenticated using (true);
create policy "Admins add roles"           on public.app_roles for insert to authenticated with check ((select public.is_app_admin()));
create policy "Admins change roles"        on public.app_roles for update to authenticated using ((select public.is_app_admin())) with check ((select public.is_app_admin()));
create policy "Admins delete custom roles" on public.app_roles for delete to authenticated using ((select public.is_app_admin()) and key not in ('admin','user'));

-- Which role each user has. Users can read only their own row; admins change it via admin_set_role().
create table public.app_members (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  role       text not null default 'user' references public.app_roles(key) on update cascade on delete set default,
  last_seen  timestamptz,               -- legacy, no longer written
  updated_at timestamptz not null default now()
);
alter table public.app_members enable row level security;
create policy "Users read their own membership" on public.app_members for select to authenticated using ((select auth.uid()) = user_id);

-- The first admin is added here by hand; after that admins are managed in the app.
create table public.app_admins (user_id uuid primary key references auth.users(id) on delete cascade);
alter table public.app_admins enable row level security;   -- no policies: only reachable through functions

-- Usage: one row per user per day they opened the journal (no times, no activity details).
create table public.app_activity (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null,
  primary key (user_id, day)
);
alter table public.app_activity enable row level security; -- no policies: only reachable through functions

-- ---------------------------------------------------------------------------
-- Functions (security definer: they run with owner rights, so each checks who is calling)
-- ---------------------------------------------------------------------------
create or replace function public.is_app_admin() returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.app_admins where user_id = auth.uid())
      or exists (select 1 from public.app_members where user_id = auth.uid() and role = 'admin') $$;

-- Called by the app once per day a user opens it.
create or replace function public.touch_seen() returns void language sql security definer set search_path to '' as $$
  insert into public.app_activity(user_id, day) select auth.uid(), (now() at time zone 'Europe/Brussels')::date where auth.uid() is not null
  on conflict do nothing $$;

-- Admin: users with role and usage (trade count only, never trade contents).
create or replace function public.admin_usage() returns table(id uuid, email text, created_at timestamptz, role text, last_day date, days30 int, trades int)
language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_app_admin() then raise exception 'Not allowed'; end if;
  return query select u.id, u.email::text, u.created_at, coalesce(m.role, 'user'),
    (select max(a.day) from public.app_activity a where a.user_id = u.id),
    (select count(*)::int from public.app_activity a where a.user_id = u.id and a.day > (now() at time zone 'Europe/Brussels')::date - 30),
    (select count(*)::int from public.docs d where d.user_id = u.id and d.data->>'kind' is null and d.data ? 'pair')
  from auth.users u left join public.app_members m on m.user_id = u.id order by u.created_at;
end $$;

-- Admin: give a user a role (you can't remove your own admin role).
create or replace function public.admin_set_role(uid uuid, new_role text) returns void
language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_app_admin() then raise exception 'Not allowed'; end if;
  if not exists (select 1 from public.app_roles where key = new_role) then raise exception 'Unknown role'; end if;
  if uid = auth.uid() and new_role <> 'admin' then raise exception 'You can''t remove your own admin role'; end if;
  insert into public.app_members(user_id, role, updated_at) values (uid, new_role, now())
    on conflict (user_id) do update set role = excluded.role, updated_at = now();
  if new_role = 'admin' then insert into public.app_admins(user_id) select uid where not exists (select 1 from public.app_admins where user_id = uid);
  else delete from public.app_admins where user_id = uid; end if;
end $$;

revoke all on function public.touch_seen(), public.admin_usage(), public.admin_set_role(uuid, text) from public, anon;
grant execute on function public.touch_seen(), public.admin_usage(), public.admin_set_role(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Legacy, still in the live project but unused by the app since 1.0.0:
-- tables app_flags, app_users; functions admin_users(), admin_set_user(), admin_members().
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Share links (share.html)
-- ---------------------------------------------------------------------------
-- Read-only share links for trades: one link per trade, anyone with the token can view it.
create table if not exists public.shares (
  token      text primary key default replace(gen_random_uuid()::text, '-', ''),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  doc_id     text not null,
  created_at timestamptz not null default now(),
  unique (user_id, doc_id)
);
alter table public.shares enable row level security;
create policy "own shares" on public.shares for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Public: the shared trade, only the fields meant for viewing (no account, project or ids).
create or replace function public.shared_trade(tok text) returns jsonb
language sql stable security definer set search_path to '' as $$
  select (select jsonb_object_agg(e.key, e.value) from jsonb_each(d.data) e
          where e.key = any (array['market','mode','status','pair','dir','date','closeDate','fase','wStruct','wPat','wPatSub',
            'weekly','concept','sub','dMs','dPros','dailyFib','hMs','entry4h','struct','room','ecTf','scaleIn','outcome','r','maxR',
            'exitReason','evaluation','notes','shots','shotLinks','channel','engulf',
            -- invest: analysis, prices and percentages; never shares, amounts, P&L or exchange rates
            'ticker','sPhase','s12Ms','s12bm','s12ret','s6Ms','s6bm','s6ret','s3Ms','s3bm','s3cc','s3room','s3roomB',
            's1Ms','s1bm','s1room','s1cc','swMs','swPat','sEntry','sStop','sCur','retPct',
            -- invest pros per timeframe: s<12|6|3|1><fc|sd|cc|ic|bm>
            's12fc','s12sd','s12cc','s12ic','s12bmp','s6fc','s6sd','s6cc','s6ic','s6bm',
            's3fc','s3sd','s3ic','s1fc','s1sd','s1ic','s1ccM']))
         || jsonb_build_object('owner', s.user_id, 'views', s.views)
         || case when jsonb_typeof(d.data->'sExits') = 'array' then jsonb_build_object(
              -- each exit with the share of the position it closed (%), not the number of shares
              'sExits', coalesce((select jsonb_agg(jsonb_build_object('date', x->'date', 'price', x->'price', 'how', x->'how',
                  'part', case when (d.data->>'sShares') ~ '^[0-9.]+$' and (d.data->>'sShares')::numeric > 0 and (x->>'shares') ~ '^[0-9.]+$'
                               then round((x->>'shares')::numeric / (d.data->>'sShares')::numeric * 100, 1) end))
                from jsonb_array_elements(d.data->'sExits') x), '[]'::jsonb),
              -- return on the whole position from the exits so far, in % (price only, no exchange rates)
              'roi', (select case when (d.data->>'sShares') ~ '^[0-9.]+$' and (d.data->>'sShares')::numeric > 0
                                   and (d.data->>'sEntry') ~ '^[0-9.]+$' and (d.data->>'sEntry')::numeric > 0
                             then round(sum(((x->>'price')::numeric - (d.data->>'sEntry')::numeric) * (x->>'shares')::numeric)
                                        / ((d.data->>'sEntry')::numeric * (d.data->>'sShares')::numeric) * 100, 2) end
                      from jsonb_array_elements(d.data->'sExits') x
                      where (x->>'price') ~ '^[0-9.]+$' and (x->>'shares') ~ '^[0-9.]+$'))
            else '{}'::jsonb end
  from public.shares s join public.docs d on d.user_id = s.user_id and d.id = s.doc_id
  where s.token = tok and d.data->>'deletedAt' is null $$; -- a trade in the bin is not shared
revoke all on function public.shared_trade(text) from public;
grant execute on function public.shared_trade(text) to anon, authenticated;

-- Storage: a screenshot may be read by anyone when it belongs to a shared trade.
create or replace function public.is_shared_shot(obj text) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.shares s join public.docs d on d.user_id = s.user_id and d.id = s.doc_id
    where s.user_id::text = split_part(obj, '/', 1)
      and exists (select 1 from jsonb_each_text(coalesce(d.data->'shots', '{}'::jsonb)) v where v.value = split_part(obj, '/', 2))) $$;
revoke all on function public.is_shared_shot(text) from public;
grant execute on function public.is_shared_shot(text) to anon, authenticated;
create policy "shared shots read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'shots' and public.is_shared_shot(name));

-- View counter on share links: one view per browser per link, the owner's own opens don't count (share.js)
alter table public.shares add column if not exists views integer not null default 0;
alter table public.shares add column if not exists last_view timestamptz;
create or replace function public.share_view(tok text) returns void
language sql volatile security definer set search_path to '' as $$
  update public.shares set views = views + 1, last_view = now() where token = tok $$;
revoke all on function public.share_view(text) from public;
grant execute on function public.share_view(text) to anon, authenticated;

-- News events an admin marked as heavy ("CUR|Title"), so they count as heavy every time they come around.
-- Read by everyone (the news bot reads it with the public key); only admins add or remove marks.
create table public.news_heavy (
  key text primary key check (key ~ '^[A-Z]{3}\|.{1,200}$'),
  added_at timestamptz not null default now()
);
alter table public.news_heavy enable row level security;
create policy "Anyone reads heavy marks"  on public.news_heavy for select to anon, authenticated using (true);
create policy "Admins add heavy marks"    on public.news_heavy for insert to authenticated with check ((select public.is_app_admin()));
create policy "Admins remove heavy marks" on public.news_heavy for delete to authenticated using ((select public.is_app_admin()));
grant select on public.news_heavy to anon, authenticated;
grant insert, delete on public.news_heavy to authenticated;

-- Approval for new accounts (applied 2026-11-14): a sign-up has no app_members row = "pending". It can sign in but
-- the policies below show it no data and let it store nothing until an admin gives it a role (Admin menu → Approve).
insert into public.app_roles(key, name, features, sort) values ('pending', 'Pending', '{}'::jsonb, 200) on conflict (key) do nothing;
-- (existing accounts were given a row with role 'user' first, so nobody was locked out)
create or replace function public.is_approved() returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.app_members where user_id = auth.uid() and role <> 'pending')
      or public.is_app_admin() $$;
revoke all on function public.is_approved() from public;
grant execute on function public.is_approved() to authenticated;
-- docs "own rows", shares "own shares" and the three "own shots …" storage policies above now also require (select public.is_approved());
-- admin_usage() reports an account without a member row as 'pending'.

-- cTrader link (applied 2026-11-18, made for the abandoned Trade Desk; the journal uses it since 1.3.76).
-- The Edge Function supabase/functions/ctrader inserts accounts and keeps tokens; the page reads, renames and removes accounts.
create table public.td_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  ctid_account_id bigint not null,
  label text,
  is_live boolean not null,
  broker text,
  login bigint,
  created_at timestamptz not null default now(),
  start_balance numeric check (start_balance > 0),  -- Trade Desk only (order sizing)
  default_template_id uuid,                         -- Trade Desk only (references td_templates)
  unique (user_id, ctid_account_id)
);
alter table public.td_accounts enable row level security;
create policy td_accounts_select on public.td_accounts for select using (user_id = auth.uid() and (select public.is_approved()));
create policy td_accounts_update on public.td_accounts for update using (user_id = auth.uid() and (select public.is_approved())) with check (user_id = auth.uid());
create policy td_accounts_delete on public.td_accounts for delete using (user_id = auth.uid() and (select public.is_approved()));
revoke all on public.td_accounts from anon;
grant select, update, delete on public.td_accounts to authenticated;

-- One cTrader login per user. No policies: only the Edge Function (service role) reads or writes it.
create table public.td_tokens (
  user_id uuid primary key references auth.users on delete cascade,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  scope text
);
alter table public.td_tokens enable row level security;
revoke all on public.td_tokens from anon, authenticated;
-- Other td_ tables (td_templates, td_orders, td_send_log, td_prefs) belong to Trade Desk and are unused by the journal.

-- Lab data link (2026-12-05): one cTrader login, set by an admin, that fetches the Lab's candles for everyone.
-- It must be a separate cTrader ID without prop-firm accounts: prop firms disable accounts over about 2000 requests
-- a day, and a full candle download goes well past that. Candles are cached once for everyone in the private bucket lab-candles.
-- No policies on either: only the Edge Function (service role) reads or writes them.
create table public.lab_data_link (
  id int primary key default 1 check (id = 1),
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  ctid_account_id bigint not null,
  is_live boolean not null,
  broker text,
  label text,
  linked_by uuid references auth.users on delete set null,
  linked_at timestamptz not null default now(),
  day date not null default current_date,   -- cTrader requests made today (UTC), capped by the Edge Function
  requests int not null default 0
);
alter table public.lab_data_link enable row level security;
revoke all on public.lab_data_link from anon, authenticated;

-- adds n requests to today's count, starting a new day when needed; returns today's total
create function public.lab_data_spend(n int) returns int language sql security definer set search_path = '' as $$
  update public.lab_data_link
     set requests = case when day = current_date then requests else 0 end + n, day = current_date
   where id = 1
  returning requests;
$$;
revoke all on function public.lab_data_spend(int) from public, anon, authenticated;

insert into storage.buckets (id, name, public) values ('lab-candles', 'lab-candles', false);
-- the Invest Lab Backtest's candles (bt/, uploaded by scripts/candles_upload.mjs) are read straight from the bucket
create policy "Approved users read backtest candles" on storage.objects for select to authenticated
  using (bucket_id = 'lab-candles' and (storage.foldername(name))[1] = 'bt' and (select public.is_approved()));

-- Invest Lab Screener: a weekly scan on the server (Edge Function invscan, called by pg_cron on Saturdays; see below)
-- stores each ticker's periods valid now, so the Screener reads one small table instead of every ticker's candles.
-- Tickers: the S&P 500 list in js/sp500.js (more can be added as rows).
create table public.inv_scan (
  ticker text primary key,
  name text not null,
  close double precision,
  cur text,
  periods jsonb,               -- { outer: [{ lvl, price, from }], inner: [...] }, from in ms
  err text,
  scanned_at timestamptz
);
alter table public.inv_scan enable row level security;
create policy "Approved users read the scan" on public.inv_scan for select to authenticated using ((select public.is_approved()));

-- the key the cron job sends to invscan; no policies, so only the service role and the cron job read it
create table public.inv_scan_cfg (
  id int primary key default 1 check (id = 1),
  key text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
);
alter table public.inv_scan_cfg enable row level security;
revoke all on public.inv_scan_cfg from anon, authenticated;
insert into public.inv_scan_cfg default values;

create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('inv-scan', '* * * * 6', $$
  select net.http_post(
    url := 'https://hmkikstwphyiwxtjlejt.supabase.co/functions/v1/invscan',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-scan-key', (select key from public.inv_scan_cfg)),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$$);

-- Screener markets: SP500 (fixed list, js/sp500.js), NQ500, NASDAQ, EU100 and EURONEXT (lists fetched by invscan every Saturday 00:00)
alter table public.inv_scan add column markets text[] not null default '{}';
create index inv_scan_markets on public.inv_scan using gin (markets);

-- puts market m on exactly the tickers in list ([{ t, n }]): adds new ones, drops m from the rest, deletes tickers in no market
create function public.inv_set_market(m text, list jsonb) returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.inv_scan (ticker, name, markets)
  select distinct on (x->>'t') x->>'t', x->>'n', array[m] from jsonb_array_elements(list) x
  on conflict (ticker) do update set markets = case when m = any(public.inv_scan.markets) then public.inv_scan.markets else public.inv_scan.markets || m end;
  update public.inv_scan set markets = array_remove(markets, m)
   where m = any(markets) and ticker not in (select x->>'t' from jsonb_array_elements(list) x);
  delete from public.inv_scan where markets = '{}';
  select count(*) into n from public.inv_scan where m = any(markets);
  return n;
end $$;
revoke all on function public.inv_set_market(text, jsonb) from public, anon, authenticated;

select cron.schedule('inv-markets', '0 0 * * 6', $$
  select net.http_post(
    url := 'https://hmkikstwphyiwxtjlejt.supabase.co/functions/v1/invscan',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-scan-key', (select key from public.inv_scan_cfg)),
    body := '{"action":"markets"}'::jsonb,
    timeout_milliseconds := 120000)
$$);

-- faster scan (2026-12-06): every 10 s, only while a ticker is due (never scanned, or a Saturday and not scanned in
-- 20 h), so a full scan takes ~30 min and idle runs make no function calls. A rescan: set scanned_at to null.
-- The cron log is cut to 2 days (10 s runs add ~8,600 rows a day).
select cron.unschedule('inv-scan');
select cron.schedule('inv-scan', '10 seconds', $$
  select net.http_post(
    url := 'https://hmkikstwphyiwxtjlejt.supabase.co/functions/v1/invscan',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-scan-key', (select key from public.inv_scan_cfg)),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
  where exists (select 1 from public.inv_scan where scanned_at is null
                or (extract(dow from now()) = 6 and scanned_at < now() - interval '20 hours'))
$$);
select cron.schedule('cron-log-cleanup', '30 3 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '2 days'
$$);
