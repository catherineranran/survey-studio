-- Survey Studio: database schema for Supabase
--
-- Run this once in your Supabase project:
--   SQL Editor -> New query -> paste this whole file -> Run
-- It is safe to run again after an update; it only creates what is missing
-- and replaces the functions and policies.
--
-- Security model
--   * Survey owners sign in (Supabase Auth) and can only see their own surveys
--     and the responses to them (row-level security). Who may create an account
--     is decided by the admins (public.owners) in the app: nobody, people with
--     the invite link, or anyone. The database enforces it on every new account.
--   * Respondents are anonymous. They have NO direct access to the tables.
--     They can only call get_public_survey() (returns the published snapshot,
--     never the working draft) and submit_response() (only while the survey is
--     open, before its close date and below its response limit).
--   * Collaborator links: an owner can share a survey's builder through a link
--     ("view" or "edit"). People with the link, signed in or not, can only call
--     get_shared_survey() and, for edit links, save_shared_survey(). Neither shows
--     responses, publishes, or changes who has access. Turning a link off deletes it.

create extension if not exists pgcrypto;

-- Tables ---------------------------------------------------------------------

create table if not exists public.surveys (
  id           uuid primary key,
  owner_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title        text not null default 'Untitled survey',
  status       text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  definition   jsonb not null,           -- working copy edited in the builder
  published    jsonb,                    -- snapshot respondents see
  published_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.responses (
  id          uuid primary key default gen_random_uuid(),
  survey_id   uuid not null references public.surveys (id) on delete cascade,
  data        jsonb not null,            -- answers, URL parameters, assignments, timing
  is_preview  boolean not null default false,
  created_at  timestamptz not null default now()
);

-- The bin: a deleted survey keeps everything for 30 days (the app then deletes it for
-- good). While it's there, its respondent and collaborator links don't work.
alter table public.surveys add column if not exists deleted_at timestamptz;

create index if not exists surveys_owner_idx on public.surveys (owner_id);
create index if not exists responses_survey_created_idx on public.responses (survey_id, created_at);

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists surveys_touch_updated_at on public.surveys;
create trigger surveys_touch_updated_at
  before update on public.surveys
  for each row execute function public.touch_updated_at();

-- Accounts and sign-up --------------------------------------------------------
--
-- public.owners lists the admins of this Survey Studio; the first account
-- becomes one automatically. Admins choose in the app (Invite people) who may
-- create their own account: nobody, people with the invite link, or anyone.
-- Every account only ever sees its own surveys and responses.
-- To make someone else an admin, run (with their email):
--   insert into public.owners (email) values ('colleague@example.org');

create table if not exists public.owners (
  email      text primary key,
  created_at timestamptz not null default now()
);
alter table public.owners enable row level security;  -- no policies: never readable through the API
revoke all on public.owners from anon, authenticated;

create table if not exists public.app_settings (
  id          boolean primary key default true check (id),  -- exactly one row
  signup_mode text not null default 'closed' check (signup_mode in ('closed', 'invite', 'open')),
  invite_code text,
  updated_at  timestamptz not null default now()
);
insert into public.app_settings (id) values (true) on conflict do nothing;
alter table public.app_settings enable row level security;  -- read and changed only through the functions below
revoke all on public.app_settings from anon, authenticated;

create or replace function public.guard_new_account()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  addr text := lower(trim(coalesce(new.email, '')));
  code text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'invite_code', '')), '');
  cfg  public.app_settings%rowtype;
begin
  if addr = '' then
    raise exception 'Survey Studio accounts need an email address.';
  end if;
  -- The invite code is only a key; it is never kept on the account.
  new.raw_user_meta_data := coalesce(new.raw_user_meta_data, '{}'::jsonb) - 'invite_code';
  if not exists (select 1 from public.owners) then
    insert into public.owners (email) values (addr);  -- the first account becomes an admin
    return new;
  end if;
  if exists (select 1 from public.owners where email = addr) then
    return new;
  end if;
  select * into cfg from public.app_settings where id;
  if cfg.signup_mode = 'open' then
    return new;
  end if;
  if cfg.signup_mode = 'invite' and cfg.invite_code is not null and code = cfg.invite_code then
    return new;
  end if;
  raise exception 'Sign-ups are closed, or the invite link is no longer valid.';
end;
$$;

revoke all on function public.guard_new_account() from public, anon, authenticated;

do $$
begin
  -- On the first run, accounts that already exist (e.g. made in the dashboard) become
  -- admins. Never on later runs: by then other accounts may be ordinary sign-ups.
  if not exists (select 1 from public.owners) then
    insert into public.owners (email)
      select lower(trim(email)) from auth.users where coalesce(trim(email), '') <> ''
      on conflict do nothing;
  end if;
  drop trigger if exists guard_new_account on auth.users;
  create trigger guard_new_account
    before insert on auth.users
    for each row execute function public.guard_new_account();
exception when others then
  raise warning 'Survey Studio could not add its sign-up guard (%). Keep "Allow new users to sign up" turned off under Authentication.', sqlerrm;
end;
$$;

-- What the sign-in page may know: the mode, never the code.
create or replace function public.signup_mode()
returns text
language sql stable security definer
set search_path = public
as $$
  select coalesce((select signup_mode from public.app_settings where id), 'closed');
$$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.owners o
    where o.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

create or replace function public.get_signup_settings()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'not_allowed';
  end if;
  return (select jsonb_build_object('mode', signup_mode, 'code', invite_code) from public.app_settings where id);
end;
$$;

-- p_new_code: replace the invite code, so links shared before stop working.
create or replace function public.set_signup_settings(p_mode text, p_new_code boolean default false)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'not_allowed';
  end if;
  if p_mode not in ('closed', 'invite', 'open') then
    raise exception 'invalid_mode';
  end if;
  update public.app_settings
     set signup_mode = p_mode,
         invite_code = case when p_new_code or invite_code is null
                            then substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)
                            else invite_code end,
         updated_at  = now()
   where id;
  return public.get_signup_settings();
end;
$$;

-- Access ---------------------------------------------------------------------

alter table public.surveys enable row level security;
alter table public.responses enable row level security;

revoke all on public.surveys from anon;
revoke all on public.responses from anon;
grant select, insert, update, delete on public.surveys to authenticated;
grant select, insert, delete on public.responses to authenticated;

drop policy if exists "Owners read their surveys" on public.surveys;
create policy "Owners read their surveys" on public.surveys
  for select to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "Owners create surveys" on public.surveys;
create policy "Owners create surveys" on public.surveys
  for insert to authenticated with check (owner_id = (select auth.uid()));

drop policy if exists "Owners edit their surveys" on public.surveys;
create policy "Owners edit their surveys" on public.surveys
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists "Owners delete their surveys" on public.surveys;
create policy "Owners delete their surveys" on public.surveys
  for delete to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "Owners read responses" on public.responses;
create policy "Owners read responses" on public.responses
  for select to authenticated
  using (exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid())));

drop policy if exists "Owners delete responses" on public.responses;
create policy "Owners delete responses" on public.responses
  for delete to authenticated
  using (exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid())));

-- Owners can store test responses from the builder's preview (flagged is_preview).
drop policy if exists "Owners add test responses" on public.responses;
create policy "Owners add test responses" on public.responses
  for insert to authenticated
  with check (
    is_preview
    and exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid()))
  );

-- Functions respondents may call ---------------------------------------------

create or replace function public.get_public_survey(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', s.id,
    'status', s.status,
    'published', s.published,
    'published_at', s.published_at,
    'response_count', (select count(*) from public.responses r where r.survey_id = s.id and not r.is_preview)
  )
  from public.surveys s
  where s.id = p_id and s.published is not null and s.deleted_at is null;
$$;

create or replace function public.submit_response(p_survey uuid, p_data jsonb)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  s        public.surveys%rowtype;
  lim      bigint;
  close_at timestamptz;
  n        bigint;
  new_id   uuid;
begin
  -- Lock the survey row so concurrent submissions can't overshoot the response limit.
  select * into s from public.surveys where id = p_survey for update;
  if not found or s.published is null or s.deleted_at is not null then
    raise exception 'not_found';
  end if;
  if s.status <> 'open' then
    raise exception 'closed';
  end if;

  begin
    close_at := nullif(s.published -> 'settings' ->> 'closeAt', '')::timestamptz;
  exception when others then
    close_at := null;  -- an unreadable date never blocks submissions
  end;
  if close_at is not null and now() > close_at then
    raise exception 'closed';
  end if;

  if jsonb_typeof(s.published -> 'settings' -> 'responseLimit') = 'number' then
    lim := floor((s.published -> 'settings' ->> 'responseLimit')::numeric)::bigint;
  end if;
  if lim is not null and lim > 0 then
    select count(*) into n from public.responses where survey_id = p_survey and not is_preview;
    if n >= lim then
      raise exception 'limit';
    end if;
  end if;

  -- Shape checks: the app always sends these as objects of the right kinds.
  if jsonb_typeof(p_data) <> 'object'
     or octet_length(p_data::text) > 200000
     or jsonb_typeof(coalesce(p_data -> 'answers', '{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_data -> 'embedded', '{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_data -> 'meta', '{}'::jsonb)) <> 'object'
     or exists (
       select 1 from jsonb_each(coalesce(p_data -> 'embedded', '{}'::jsonb)) e
       where jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') > 1000
     ) then
    raise exception 'invalid response';
  end if;

  insert into public.responses (survey_id, data, is_preview)
  values (p_survey, p_data, false)
  returning id into new_id;
  return new_id;
end;
$$;

-- Completed responses per randomizer value, for balanced assignment.
-- Only fields that are randomizers in the published survey can be counted,
-- so this never reveals URL parameters such as participant IDs.
create or replace function public.assignment_counts(p_survey uuid, p_field text)
returns table (value text, n bigint)
language sql stable security definer
set search_path = public
as $$
  select r.data -> 'embedded' ->> p_field as value, count(*) as n
  from public.responses r
  join public.surveys s on s.id = r.survey_id
  where r.survey_id = p_survey
    and not r.is_preview
    and exists (
      select 1 from jsonb_array_elements(coalesce(s.published -> 'randomizers', '[]'::jsonb)) z
      where z ->> 'variable' = p_field
    )
  group by 1;
$$;

-- Collaborator links ----------------------------------------------------------
--
-- The token is the whole credential: 32 random URL-safe characters made by the app.
-- Owners create, list and delete their surveys' links (row-level security); everyone
-- else only reaches a survey through the two functions below.

create table if not exists public.survey_shares (
  token      text primary key check (length(token) >= 32),
  survey_id  uuid not null references public.surveys (id) on delete cascade,
  role       text not null check (role in ('view', 'edit')),
  created_at timestamptz not null default now()
);
create index if not exists survey_shares_survey_idx on public.survey_shares (survey_id);

alter table public.survey_shares enable row level security;
revoke all on public.survey_shares from anon;
grant select, insert, delete on public.survey_shares to authenticated;

drop policy if exists "Owners manage their share links" on public.survey_shares;
create policy "Owners manage their share links" on public.survey_shares
  for all to authenticated
  using (exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid())));

-- The working copy behind a link, and what the link allows. Null for unknown links.
create or replace function public.get_shared_survey(p_token text)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
    'role', sh.role,
    'id', s.id,
    'title', s.title,
    'status', s.status,
    'definition', s.definition,
    'published_at', s.published_at,
    'created_at', s.created_at,
    'updated_at', s.updated_at
  )
  from public.survey_shares sh
  join public.surveys s on s.id = sh.survey_id
  where sh.token = p_token and s.deleted_at is null;
$$;

-- Edit links: replace the working copy (never the published snapshot or the status).
-- p_base is the updated_at the editor loaded or last saved; if someone saved since,
-- nothing is written and the app asks which version to keep.
create or replace function public.save_shared_survey(p_token text, p_definition jsonb, p_base timestamptz default null)
returns timestamptz
language plpgsql security definer
set search_path = public
as $$
declare
  sid uuid;
  at  timestamptz;
begin
  select sh.survey_id into sid
    from public.survey_shares sh
    join public.surveys s on s.id = sh.survey_id
   where sh.token = p_token and sh.role = 'edit' and s.deleted_at is null;
  if sid is null then
    raise exception 'not_allowed';
  end if;
  if jsonb_typeof(p_definition) <> 'object'
     or jsonb_typeof(p_definition -> 'blocks') <> 'array'
     or octet_length(p_definition::text) > 5000000 then
    raise exception 'invalid survey';
  end if;
  update public.surveys
     set definition = jsonb_set(p_definition, '{id}', to_jsonb(sid::text)),
         title = left(coalesce(nullif(trim(p_definition ->> 'title'), ''), 'Untitled survey'), 500)
   where id = sid
     and (p_base is null or updated_at = p_base)
  returning updated_at into at;
  if at is null then
    raise exception 'conflict';
  end if;
  return at;
end;
$$;

-- Prolific completion codes ---------------------------------------------------
--
-- Each ending of a survey ('complete', 'declined_consent' or a skip-logic end tag) can
-- send respondents back to Prolific with its own completion code, which Prolific can use
-- to approve and pay automatically. The codes are kept here, apart from the survey, so
-- nobody can read them in the published survey: only the owner sees them, and a
-- respondent's browser gets the link for its ending from completion_link(), after its
-- response is stored.

create table if not exists public.survey_completion (
  survey_id  uuid primary key references public.surveys (id) on delete cascade,
  codes      jsonb not null default '{}'::jsonb check (jsonb_typeof(codes) = 'object'),
  updated_at timestamptz not null default now()
);

alter table public.survey_completion enable row level security;
revoke all on public.survey_completion from anon;
grant select, insert, update, delete on public.survey_completion to authenticated;

drop policy if exists "Owners manage their completion codes" on public.survey_completion;
create policy "Owners manage their completion codes" on public.survey_completion
  for all to authenticated
  using (exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.surveys s where s.id = survey_id and s.owner_id = (select auth.uid())));

-- The Prolific completion link for the ending a stored response reached, or null.
create or replace function public.completion_link(p_response uuid)
returns text
language plpgsql stable security definer
set search_path = public
as $$
declare
  code text;
begin
  select c.codes ->> coalesce(nullif(r.data -> 'meta' ->> 'status', ''), 'complete')
    into code
    from public.responses r
    join public.surveys s on s.id = r.survey_id
    join public.survey_completion c on c.survey_id = r.survey_id
   where r.id = p_response and not r.is_preview and s.deleted_at is null;
  if code is null or code !~ '^[A-Za-z0-9_-]{1,64}$' then
    return null;
  end if;
  return 'https://app.prolific.com/submissions/complete?cc=' || code;
end;
$$;

-- Response counts for the signed-in owner's dashboard (row-level security applies).
create or replace function public.my_response_counts()
returns table (survey_id uuid, n bigint)
language sql stable security invoker
set search_path = public
as $$
  select r.survey_id, count(*) from public.responses r where not r.is_preview group by r.survey_id;
$$;

revoke all on function public.get_public_survey(uuid) from public;
revoke all on function public.submit_response(uuid, jsonb) from public;
revoke all on function public.assignment_counts(uuid, text) from public;
revoke all on function public.my_response_counts() from public;
revoke all on function public.my_response_counts() from anon;
revoke all on function public.signup_mode() from public;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.get_signup_settings() from public, anon;
revoke all on function public.set_signup_settings(text, boolean) from public, anon;
revoke all on function public.get_shared_survey(text) from public;
revoke all on function public.save_shared_survey(text, jsonb, timestamptz) from public;
revoke all on function public.completion_link(uuid) from public;

grant execute on function public.get_public_survey(uuid) to anon, authenticated;
grant execute on function public.submit_response(uuid, jsonb) to anon, authenticated;
grant execute on function public.assignment_counts(uuid, text) to anon, authenticated;
grant execute on function public.my_response_counts() to authenticated;
grant execute on function public.signup_mode() to anon, authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.get_signup_settings() to authenticated;
grant execute on function public.set_signup_settings(text, boolean) to authenticated;
grant execute on function public.completion_link(uuid) to anon, authenticated;
grant execute on function public.get_shared_survey(text) to anon, authenticated;
grant execute on function public.save_shared_survey(text, jsonb, timestamptz) to anon, authenticated;

-- Headset videos ------------------------------------------------------------------
-- A video question can be watched on the respondent's own VR headset (video setting
-- delivery = 'headset'). The survey page opens a pairing for the respondent's run
-- (headset_open: a short code, and a secret only that page knows) and puts each headset
-- video on it in turn (headset_assign). The respondent types the code into the headset
-- page (…/survey-studio/?vr), which asks what to play (headset_join) and reports how it
-- goes (headset_report); the survey page follows along with headset_status and lets the
-- respondent continue at the end. Respondents never touch the table, only these
-- functions; pairings are deleted a day after they were opened.
--
-- A video can have a code word instead (video setting code, e.g. "test"), the same for every
-- respondent. headset_find then tells whose run the headset belongs to; when several wait
-- with the same word, the respondent picks the number their survey page shows.

create table if not exists public.headset_sessions (
  code        text primary key check (code ~ '^[A-Z0-9]{5}$'),
  secret      uuid not null default gen_random_uuid(),
  survey_id   uuid not null references public.surveys (id) on delete cascade,
  is_preview  boolean not null default false,
  seq         integer not null default 0,
  question_id text,
  video       jsonb,
  state       text not null default 'waiting'
              check (state in ('waiting', 'loading', 'ready', 'playing', 'paused', 'ended', 'failed')),
  report      jsonb not null default '{}'::jsonb,
  device      jsonb,
  joined_at   timestamptz,
  seen_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- Added for code words: the number the survey page shows, and when that page last asked.
alter table public.headset_sessions add column if not exists number smallint;
alter table public.headset_sessions add column if not exists page_seen_at timestamptz;
create unique index if not exists headset_sessions_number on public.headset_sessions (number) where number is not null;

alter table public.headset_sessions enable row level security;
revoke all on public.headset_sessions from anon, authenticated;

-- Opens a pairing: for a published, open survey, or (p_preview) for the owner's own
-- survey from the builder's preview.
create or replace function public.headset_open(p_survey uuid, p_preview boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  s        public.surveys%rowtype;
  alphabet constant text := 'ACDEFGHJKMNPQRTUVWXY34679';  -- no look-alikes (0/O, 1/I/L, 2/Z, 5/S, 8/B)
  b        bytea;
  c        text;
  num      smallint;
  sec      uuid;
begin
  select * into s from public.surveys where id = p_survey;
  if not found or s.deleted_at is not null then
    raise exception 'not_found';
  end if;
  if p_preview then
    if auth.uid() is null or s.owner_id <> auth.uid() then
      raise exception 'permission denied: only the survey''s owner can preview headset videos';
    end if;
  else
    if s.published is null then
      raise exception 'not_found';
    end if;
    if s.status <> 'open' then
      raise exception 'closed';
    end if;
  end if;
  delete from public.headset_sessions where created_at < now() - interval '1 day';
  -- A new preview takes over from the survey's earlier ones (they count again if their page is still open).
  if p_preview then
    update public.headset_sessions set page_seen_at = null where survey_id = p_survey and is_preview;
  end if;
  loop
    b := uuid_send(gen_random_uuid());
    c := '';
    for i in 0..4 loop
      c := c || substr(alphabet, 1 + get_byte(b, i) % length(alphabet), 1);
    end loop;
    -- Two digits, or three when those are all taken.
    num := null;
    select n into num from generate_series(10, 999) n
     where not exists (select 1 from public.headset_sessions h where h.number = n)
     order by n > 99, random() limit 1;
    begin
      insert into public.headset_sessions (code, survey_id, is_preview, number, page_seen_at)
      values (c, p_survey, p_preview, num, now())
      returning secret into sec;
      exit;
    exception when unique_violation then
      -- taken: draw another
    end;
  end loop;
  return jsonb_build_object('code', c, 'secret', sec, 'number', num);
end;
$$;

-- Puts a headset video question on the pairing; returns its number. Respondents' videos come
-- from the published survey; previews send theirs (p_video).
create or replace function public.headset_assign(p_code text, p_secret uuid, p_question text, p_video jsonb default null)
returns integer
language plpgsql volatile security definer
set search_path = public
as $$
declare
  h public.headset_sessions%rowtype;
  v jsonb;
begin
  select * into h from public.headset_sessions
   where code = upper(p_code) and secret = p_secret and created_at > now() - interval '1 day'
   for update;
  if not found then
    raise exception 'not_found';
  end if;
  update public.headset_sessions set page_seen_at = now() where code = h.code;
  if h.question_id = p_question and h.state <> 'failed' then
    return h.seq;
  end if;
  if h.is_preview then
    v := p_video;
  else
    select q.value -> 'video' into v
      from public.surveys s,
           jsonb_array_elements(s.published -> 'blocks') bl(value),
           jsonb_array_elements(bl.value -> 'questions') q(value)
     where s.id = h.survey_id and s.deleted_at is null
       and q.value ->> 'id' = p_question and q.value ->> 'type' = 'video'
       and q.value -> 'video' ->> 'delivery' = 'headset'
     limit 1;
  end if;
  if v is null or jsonb_typeof(v) <> 'object' or octet_length(v::text) > 8000 then
    raise exception 'not_found';
  end if;
  update public.headset_sessions
     set seq = seq + 1, question_id = p_question, video = v, state = 'waiting', report = '{}'::jsonb
   where code = h.code
  returning seq into h.seq;
  return h.seq;
end;
$$;

-- The survey page: how the current video is going. Asking shows that the page is open
-- (headset_find looks for that).
create or replace function public.headset_status(p_code text, p_secret uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  h public.headset_sessions%rowtype;
begin
  select * into h from public.headset_sessions
   where code = upper(p_code) and secret = p_secret and created_at > now() - interval '1 day';
  if not found then
    return null;
  end if;
  if h.page_seen_at is null or h.page_seen_at < now() - interval '5 seconds' then
    update public.headset_sessions set page_seen_at = now() where code = h.code;
  end if;
  return jsonb_build_object(
    'seq', h.seq,
    'question', h.question_id,
    'state', h.state,
    'report', h.report,
    'joined', h.joined_at is not null,
    'device', h.device,
    'seen', case when h.seen_at is null then null else floor(extract(epoch from now() - h.seen_at)) end
  );
end;
$$;

-- The headset page: which pairing a typed code means, as {code}, or the numbers to pick
-- one's own from, as {numbers} (null: nobody waits with this code). A pairing's own code:
-- that one. A video's code word: among the runs waiting with it (the video is on, not ended,
-- and the survey page was open in the last 30 minutes), the one with the number the
-- respondent picked (p_number); the one this headset joined before (p_known), if its survey
-- page is open right now; or the only one, unless this headset was in another run minutes
-- ago (then it asks). findHeadsetRun in src/lib/headset.ts does the same.
create or replace function public.headset_find(p_typed text, p_known text default null, p_number integer default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  word text := regexp_replace(lower(coalesce(p_typed, '')), '[^a-z0-9]', '', 'g');
  c    text;
  nums jsonb;
begin
  if word = '' then
    return null;
  end if;
  select h.code into c from public.headset_sessions h
   where h.code = upper(word) and h.created_at > now() - interval '1 day';
  if found then
    return jsonb_build_object('code', c);
  end if;
  with waiting as (
    select h.code, h.number, h.page_seen_at
      from public.headset_sessions h
     where regexp_replace(lower(h.video ->> 'code'), '[^a-z0-9]', '', 'g') = word
       and h.state <> 'ended'
       and h.page_seen_at > now() - interval '30 minutes'
       and h.created_at > now() - interval '1 day'
  )
  select
    case
      when p_number is not null then
        (select x.code from waiting x where x.number = p_number)
      when exists (select 1 from waiting x
                    where x.code = upper(p_known)
                      and (x.page_seen_at > now() - interval '15 seconds' or (select count(*) from waiting) = 1)) then
        upper(p_known)
      when (select count(*) from waiting) = 1
           and not exists (select 1 from public.headset_sessions k
                            where k.code = upper(p_known) and k.page_seen_at > now() - interval '10 minutes') then
        (select x.code from waiting x)
    end,
    (select jsonb_agg(x.number order by x.number) from waiting x where x.number is not null)
    into c, nums;
  if c is not null then
    return jsonb_build_object('code', c);
  end if;
  if nums is not null then
    return jsonb_build_object('numbers', nums);
  end if;
  return null;
end;
$$;

-- The headset page: what to play now (null for a code that doesn't work).
create or replace function public.headset_join(p_code text, p_device jsonb default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  h    public.headset_sessions%rowtype;
  lang text;
begin
  update public.headset_sessions
     set joined_at = coalesce(joined_at, now()),
         seen_at = now(),
         -- A browser that can't show VR (say, the code typed on the computer by mistake)
         -- doesn't replace the headset that joined.
         device = case
           when p_device is null or jsonb_typeof(p_device) <> 'object' or octet_length(p_device::text) >= 2000 then device
           when device -> 'xr' = 'true'::jsonb and p_device -> 'xr' is distinct from 'true'::jsonb then device
           else p_device
         end
   where code = upper(p_code) and created_at > now() - interval '1 day'
  returning * into h;
  if not found then
    return null;
  end if;
  select coalesce(case when h.is_preview then s.definition else s.published end -> 'settings' ->> 'language', 'en')
    into lang
    from public.surveys s where s.id = h.survey_id;
  return jsonb_build_object('seq', h.seq, 'question', h.question_id, 'video', h.video, 'state', h.state,
                            'lang', lang, 'preview', h.is_preview);
end;
$$;

-- The headset page: how video p_seq is going. False once the survey has moved on.
create or replace function public.headset_report(p_code text, p_seq integer, p_state text, p_report jsonb)
returns boolean
language plpgsql volatile security definer
set search_path = public
as $$
begin
  if p_state not in ('loading', 'ready', 'playing', 'paused', 'ended', 'failed')
     or jsonb_typeof(p_report) <> 'object' or octet_length(p_report::text) > 100000 then
    raise exception 'invalid report';
  end if;
  update public.headset_sessions
     set state = case when state = 'ended' and p_state <> 'ended' then state else p_state end,
         report = p_report,
         seen_at = now()
   where code = upper(p_code) and seq = p_seq and created_at > now() - interval '1 day';
  return found;
end;
$$;

revoke all on function public.headset_open(uuid, boolean) from public;
revoke all on function public.headset_assign(text, uuid, text, jsonb) from public;
revoke all on function public.headset_status(text, uuid) from public;
revoke all on function public.headset_find(text, text, integer) from public;
revoke all on function public.headset_join(text, jsonb) from public;
revoke all on function public.headset_report(text, integer, text, jsonb) from public;
grant execute on function public.headset_open(uuid, boolean) to anon, authenticated;
grant execute on function public.headset_assign(text, uuid, text, jsonb) to anon, authenticated;
grant execute on function public.headset_status(text, uuid) to anon, authenticated;
grant execute on function public.headset_find(text, text, integer) to anon, authenticated;
grant execute on function public.headset_join(text, jsonb) to anon, authenticated;
grant execute on function public.headset_report(text, integer, text, jsonb) to anon, authenticated;

-- Videos uploaded from the builder ---------------------------------------------
-- Owners can upload a video for a video question from their computer. The app encrypts
-- it in the browser and stores the parts in the public bucket "survey-videos", in a
-- folder named after the owner's account (<owner id>/<upload id>/). Respondents'
-- browsers download the files through the bucket's public links; the key to open them
-- is only in the survey's video link (…/video.json#k=…). Only the owner can add, list
-- or delete files in their folder; nobody can change a file once it's there.
-- If this part can't run (it needs the storage schema of a Supabase project), the rest
-- of the file still applies, and a warning says what to do.
do $$
begin
  begin
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('survey-videos', 'survey-videos', true, 20971520, array['application/octet-stream', 'application/json'])
    on conflict (id) do update
      set public = true,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  exception when others then
    raise warning 'Survey Studio: the bucket for uploaded videos could not be made (%). In Supabase, open Storage and create a public bucket named survey-videos.', sqlerrm;
  end;

  drop policy if exists "Owners upload videos" on storage.objects;
  create policy "Owners upload videos" on storage.objects
    for insert to authenticated
    with check (bucket_id = 'survey-videos' and (storage.foldername(name))[1] = (select auth.uid())::text);

  drop policy if exists "Owners list their videos" on storage.objects;
  create policy "Owners list their videos" on storage.objects
    for select to authenticated
    using (bucket_id = 'survey-videos' and (storage.foldername(name))[1] = (select auth.uid())::text);

  drop policy if exists "Owners delete their videos" on storage.objects;
  create policy "Owners delete their videos" on storage.objects
    for delete to authenticated
    using (bucket_id = 'survey-videos' and (storage.foldername(name))[1] = (select auth.uid())::text);
exception when others then
  raise warning 'Survey Studio: video uploads are not set up (%). Uploading videos from the builder will not work; video links still do.', sqlerrm;
end;
$$;
