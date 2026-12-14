-- Secret Santa: database setup for Supabase.
-- Run once in the Supabase SQL editor. Safe to run again after an update: it keeps existing data.
--
-- Privacy model: every table is locked. The website can read or change nothing directly.
-- It can only call the functions at the bottom of this file, and each function decides
-- what the signed-in player is allowed to see or do.

create schema if not exists app;

-- ---------------------------------------------------------------- tables
create table if not exists public.game (
  id           int primary key default 1 check (id = 1),
  started_at   timestamptz,
  drawn_at     timestamptz,
  exchange_at  timestamptz not null default '2026-12-27 14:00:00-06',
  add_cutoff   timestamptz not null default '2026-12-24 00:00:00-06',
  force_reveal boolean not null default false
);
insert into public.game (id) values (1) on conflict do nothing;

create table if not exists public.players (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  email         text not null unique check (email = lower(email)),
  spouse_id     uuid references public.players(id) on delete set null,
  user_id       uuid unique,
  is_organizer  boolean not null default false,
  is_scorer     boolean not null default false,
  registered_at timestamptz,
  created_at    timestamptz not null default now()
);

create table if not exists public.lists (
  player_id  uuid primary key references public.players(id) on delete cascade,
  main       text[] not null,
  sub        text[] not null,
  anon_pos   int,
  updated_at timestamptz not null default now()
);

create table if not exists public.assignments (
  giver_id     uuid not null references public.players(id) on delete cascade,
  recipient_id uuid not null references public.players(id) on delete cascade,
  kind         text not null check (kind in ('main','sub')),
  points       int  not null default 0,
  primary key (giver_id, recipient_id)
);

create table if not exists public.guesses (
  guesser_id uuid not null references public.players(id) on delete cascade,
  owner_id   uuid not null references public.players(id) on delete cascade,
  guessed_id uuid not null references public.players(id) on delete cascade,
  primary key (guesser_id, owner_id)
);

create table if not exists public.guess_done (
  guesser_id uuid primary key references public.players(id) on delete cascade,
  at         timestamptz not null default now()
);

-- Sizes and color preferences that Secret Santas can refer to when shopping. Visible to every player.
create table if not exists public.prefs (
  player_id     uuid primary key references public.players(id) on delete cascade,
  shirt         text check (shirt in ('XS','S','M','L','XL','XXL')),
  pants         text,
  shoe          text,
  c_shirts      text,
  c_socks       text,
  c_pants       text,
  c_accessories text,
  avoid         text,
  updated_at    timestamptz not null default now()
);

-- Main pairings from past years, so next year's draw can avoid repeats.
create table if not exists public.history (
  year            int  not null,
  giver_email     text not null,
  recipient_email text not null,
  primary key (year, giver_email)
);

alter table public.game        enable row level security;
alter table public.players     enable row level security;
alter table public.lists       enable row level security;
alter table public.assignments enable row level security;
alter table public.guesses     enable row level security;
alter table public.guess_done  enable row level security;
alter table public.history     enable row level security;
alter table public.prefs       enable row level security;

revoke all on public.game, public.players, public.lists, public.assignments,
              public.guesses, public.guess_done, public.history, public.prefs from anon, authenticated;

-- ---------------------------------------------------------------- internal helpers (not reachable from the website)
create or replace function app.me() returns public.players
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.players; em text; uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Please sign in.'; end if;
  select * into p from public.players where user_id = uid;
  if found then return p; end if;
  select lower(email) into em from auth.users where id = uid and email_confirmed_at is not null;
  update public.players set user_id = uid where email = em and user_id is null returning * into p;
  if not found then raise exception 'This account is not on the player list.'; end if;
  return p;
end $$;

create or replace function app.unlock_at() returns timestamptz
language sql stable security definer set search_path = public, pg_temp as
$$ select exchange_at - interval '30 minutes' from public.game where id = 1 $$;

create or replace function app.guess_end() returns timestamptz
language sql stable security definer set search_path = public, pg_temp as
$$ select app.unlock_at() + interval '1 hour' $$;

create or replace function app.in_draw(pid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from public.assignments where giver_id = pid) $$;

create or replace function app.lists_open() returns boolean
language sql stable security definer set search_path = public, pg_temp as
$$ select (select drawn_at is not null from public.game where id = 1) and now() >= app.unlock_at() $$;

-- Lists can be edited until the cutoff (the same moment adding players closes), or until they unlock if that is sooner.
create or replace function app.lists_locked() returns boolean
language sql stable security definer set search_path = public, pg_temp as
$$ select now() >= (select add_cutoff from public.game where id = 1) or app.lists_open() $$;

create or replace function app.revealed() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.lists_open() and (
    (select force_reveal from public.game where id = 1)
    or now() >= app.guess_end()
    or not exists (
      select 1 from public.players p
      where app.in_draw(p.id) and not exists (select 1 from public.guess_done d where d.guesser_id = p.id)
    )
  )
$$;

-- Three gift ideas: trimmed, 4 to 80 characters each, all different.
create or replace function app.clean3(a text[], label text) returns text[]
language plpgsql immutable as $$
declare o text[] := '{}'; x text;
begin
  if a is null or coalesce(array_length(a, 1), 0) <> 3 then raise exception '%: fill in all three gifts.', label; end if;
  foreach x in array a loop
    x := btrim(coalesce(x, ''));
    if x = '' then raise exception '%: fill in all three gifts.', label; end if;
    if char_length(x) < 4 then raise exception '%: be more specific. Each gift needs a few words.', label; end if;
    if char_length(x) > 80 then raise exception '%: keep each gift under 80 characters.', label; end if;
    o := o || x;
  end loop;
  if lower(o[1]) = lower(o[2]) or lower(o[1]) = lower(o[3]) or lower(o[2]) = lower(o[3]) then
    raise exception '%: list three different gifts.', label;
  end if;
  return o;
end $$;

-- One random assignment round. ids[i] gives to result[i].
-- Never self; never the same person as in avoid1 / avoid2; never the spouse when no_spouse is true.
create or replace function app.try_perm(ids uuid[], spouses uuid[], avoid1 uuid[], avoid2 uuid[], no_spouse boolean, tries int)
returns uuid[] language plpgsql volatile as $$
declare s uuid[]; n int := array_length(ids, 1); i int; ok boolean; t int;
begin
  for t in 1..tries loop
    select array_agg(x order by random()) into s from unnest(ids) x;
    ok := true;
    for i in 1..n loop
      if s[i] = ids[i]
         or (no_spouse and spouses[i] is not null and s[i] = spouses[i])
         or (avoid1 is not null and s[i] = avoid1[i])
         or (avoid2 is not null and s[i] = avoid2[i]) then
        ok := false; exit;
      end if;
    end loop;
    if ok then return s; end if;
  end loop;
  return null;
end $$;

-- Only people on the player list can create an account, and only once the game has started
-- (the organizer can sign up before that).
create or replace function public.secret_santa_check_signup() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from public.players p, public.game g
    where g.id = 1 and p.email = lower(new.email) and (g.started_at is not null or p.is_organizer)
  ) then
    raise exception 'This email is not on the Secret Santa player list.';
  end if;
  return new;
end $$;

drop trigger if exists secret_santa_signup on auth.users;
create trigger secret_santa_signup before insert on auth.users
  for each row execute function public.secret_santa_check_signup();

-- ---------------------------------------------------------------- functions the website can call

-- Which kind of email link fits this address: 'invite', 'resend', 'reset' or 'none'.
create or replace function public.link_kind(p_email text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p public.players; conf timestamptz; has_user boolean;
begin
  select * into p from public.players where email = lower(btrim(coalesce(p_email, '')));
  if not found then return 'none'; end if;
  if (select started_at from public.game where id = 1) is null and not p.is_organizer then return 'none'; end if;
  select true, email_confirmed_at into has_user, conf from auth.users where lower(email) = p.email limit 1;
  if not coalesce(has_user, false) then return 'invite'; end if;
  if conf is null then return 'resend'; end if;
  return 'reset';
end $$;

-- Keeps the free database from going to sleep.
create or replace function public.ping() returns boolean
language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from public.game) $$;

-- Everything the signed-in player is allowed to see, in one call.
create or replace function public.get_state() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me public.players := app.me();
  g public.game;
  v_open boolean; v_rev boolean; v_in boolean;
  out jsonb;
begin
  select * into g from public.game where id = 1;
  v_open := app.lists_open(); v_rev := app.revealed(); v_in := app.in_draw(me.id);

  out := jsonb_build_object(
    'me', jsonb_build_object('id', me.id, 'name', me.name, 'email', me.email, 'is_organizer', me.is_organizer,
                             'is_scorer', me.is_scorer, 'registered', me.registered_at is not null, 'in_draw', v_in),
    'game', jsonb_build_object('started', g.started_at is not null, 'started_at', g.started_at,
                               'drawn', g.drawn_at is not null, 'drawn_at', g.drawn_at,
                               'exchange_at', g.exchange_at, 'unlock_at', app.unlock_at(), 'guess_end', app.guess_end(),
                               'lists_open', v_open, 'revealed', v_rev, 'can_add', now() < g.add_cutoff,
                               'lists_locked', app.lists_locked(), 'cutoff_at', g.add_cutoff, 'now', now()),
    'players', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', p.id, 'name', p.name, 'registered', p.registered_at is not null, 'in_draw', app.in_draw(p.id))
        || case when me.is_organizer then jsonb_build_object(
             'email', p.email, 'spouse_id', p.spouse_id, 'is_organizer', p.is_organizer,
             'has_account', exists (select 1 from auth.users u where lower(u.email) = p.email),
             'lists_edited_at', (select l.updated_at from public.lists l where l.player_id = p.id),
             'guess_done', exists (select 1 from public.guess_done d where d.guesser_id = p.id))
           else '{}'::jsonb end
        order by p.created_at, p.name), '[]'::jsonb)
      from public.players p),
    'scorers', (select coalesce(jsonb_agg(p.id order by p.created_at, p.name), '[]'::jsonb) from public.players p where p.is_scorer),
    'my_lists', (select jsonb_build_object('main', l.main, 'sub', l.sub) from public.lists l where l.player_id = me.id),
    'my_matches', (
      select coalesce(jsonb_agg(jsonb_build_object('recipient_id', a.recipient_id, 'kind', a.kind)
                                order by a.kind, a.recipient_id), '[]'::jsonb)
      from public.assignments a where a.giver_id = me.id),
    'prefs', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'player_id', f.player_id, 'shirt', f.shirt, 'pants', f.pants, 'shoe', f.shoe, 'c_shirts', f.c_shirts,
        'c_socks', f.c_socks, 'c_pants', f.c_pants, 'c_accessories', f.c_accessories, 'avoid', f.avoid)), '[]'::jsonb)
      from public.prefs f),
    'prefs_locked', now() >= g.add_cutoff,
    'my_guess_done', exists (select 1 from public.guess_done d where d.guesser_id = me.id),
    'board', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id,
        'gift', (select coalesce(sum(a.points), 0) from public.assignments a where a.giver_id = p.id),
        'top',  exists (select 1 from public.assignments a where a.giver_id = p.id and a.kind = 'main' and a.points = 5),
        'guess', case when v_rev then (select count(*) from public.guesses q where q.guesser_id = p.id and q.owner_id = q.guessed_id) else 0 end
      )), '[]'::jsonb)
      from public.players p where app.in_draw(p.id))
  );

  -- Guessing window: lists without names, never the caller's own.
  if v_open and not v_rev and v_in then
    out := out || jsonb_build_object(
      'anon_lists', (
        select coalesce(jsonb_agg(jsonb_build_object('pos', l.anon_pos, 'main', l.main, 'sub', l.sub) order by l.anon_pos), '[]'::jsonb)
        from public.lists l where l.player_id <> me.id and app.in_draw(l.player_id)),
      'my_guesses_by_pos', (
        select coalesce(jsonb_object_agg(l.anon_pos::text, q.guessed_id), '{}'::jsonb)
        from public.guesses q join public.lists l on l.player_id = q.owner_id where q.guesser_id = me.id),
      'guesses_left', (
        select count(*) from public.players p
        where app.in_draw(p.id) and not exists (select 1 from public.guess_done d where d.guesser_id = p.id))
    );
  end if;

  -- After the reveal: every list with its name.
  if v_rev then
    out := out || jsonb_build_object(
      'lists', (
        select coalesce(jsonb_agg(jsonb_build_object('player_id', l.player_id, 'main', l.main, 'sub', l.sub)), '[]'::jsonb)
        from public.lists l where app.in_draw(l.player_id)),
      'my_guesses', (
        select coalesce(jsonb_object_agg(q.owner_id::text, q.guessed_id), '{}'::jsonb)
        from public.guesses q where q.guesser_id = me.id)
    );
    if me.is_scorer then
      out := out || jsonb_build_object('pairs', (
        select coalesce(jsonb_agg(jsonb_build_object('giver_id', a.giver_id, 'recipient_id', a.recipient_id,
                                                     'kind', a.kind, 'points', a.points)), '[]'::jsonb)
        from public.assignments a));
    end if;
  end if;

  return out;
end $$;

-- Finish registration, or edit lists until the cutoff.
create or replace function public.save_lists(p_main text[], p_sub text[]) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me(); m text[]; s text[];
begin
  if (select started_at from public.game where id = 1) is null and not me.is_organizer then
    raise exception 'The game has not started yet.';
  end if;
  -- Editing existing lists stops at the cutoff. A newly added player can still register with their first lists.
  if app.lists_locked() and exists (select 1 from public.lists where player_id = me.id) then
    raise exception 'Lists are locked. They could be edited until December 23.';
  end if;
  m := app.clean3(p_main, 'Main list'); s := app.clean3(p_sub, 'Sub list');
  insert into public.lists (player_id, main, sub) values (me.id, m, s)
    on conflict (player_id) do update set main = excluded.main, sub = excluded.sub, updated_at = now();
  update public.players set registered_at = coalesce(registered_at, now()) where id = me.id;
  return true;
end $$;

-- Save the caller's own sizes and color preferences. Every field is optional.
create or replace function public.save_prefs(p jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me public.players := app.me();
  v_shirt text := nullif(upper(btrim(coalesce(p ->> 'shirt', ''))), '');
  v text[]; k text; lim int; i int := 0;
  keys text[] := array['pants','shoe','c_shirts','c_socks','c_pants','c_accessories','avoid'];
  lims int[]  := array[12, 12, 60, 60, 60, 60, 120];
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'Nothing to save.'; end if;
  -- Editing stops at the cutoff. Someone who has not filled anything in yet can still do it once.
  if now() >= (select add_cutoff from public.game where id = 1)
     and exists (select 1 from public.prefs where player_id = me.id) then
    raise exception 'Sizes and colors are locked. They could be edited until December 23.';
  end if;
  if v_shirt is not null and v_shirt not in ('XS','S','M','L','XL','XXL') then
    raise exception 'Pick a T-shirt size from the list.';
  end if;
  v := '{}';
  foreach k in array keys loop
    i := i + 1; lim := lims[i];
    v := array_append(v, nullif(left(btrim(regexp_replace(coalesce(p ->> k, ''), '\s+', ' ', 'g')), lim), ''));
  end loop;
  insert into public.prefs (player_id, shirt, pants, shoe, c_shirts, c_socks, c_pants, c_accessories, avoid)
    values (me.id, v_shirt, v[1], v[2], v[3], v[4], v[5], v[6], v[7])
    on conflict (player_id) do update set shirt = excluded.shirt, pants = excluded.pants, shoe = excluded.shoe,
      c_shirts = excluded.c_shirts, c_socks = excluded.c_socks, c_pants = excluded.c_pants,
      c_accessories = excluded.c_accessories, avoid = excluded.avoid, updated_at = now();
  return true;
end $$;

create or replace function public.kickoff() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me();
begin
  if not me.is_organizer then raise exception 'Only the organizer can do this.'; end if;
  update public.game set started_at = coalesce(started_at, now()) where id = 1;
  return true;
end $$;

create or replace function public.add_player(p_name text, p_email text, p_spouse uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me(); nm text := btrim(coalesce(p_name, '')); em text := lower(btrim(coalesce(p_email, ''))); nid uuid;
begin
  if not me.is_organizer then raise exception 'Only the organizer can do this.'; end if;
  if now() >= (select add_cutoff from public.game where id = 1) then raise exception 'Adding players is closed.'; end if;
  if char_length(nm) < 2 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a name and a valid email.'; end if;
  if exists (select 1 from public.players where email = em) then raise exception 'That email is already on the list.'; end if;
  if p_spouse is not null then
    if not exists (select 1 from public.players where id = p_spouse and spouse_id is null) then
      raise exception 'That spouse is not available.';
    end if;
  end if;
  insert into public.players (name, email, spouse_id) values (nm, em, p_spouse) returning id into nid;
  if p_spouse is not null then update public.players set spouse_id = nid where id = p_spouse; end if;
  return nid;
end $$;

create or replace function public.remove_player(p_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me(); t public.players;
begin
  if not me.is_organizer then raise exception 'Only the organizer can do this.'; end if;
  select * into t from public.players where id = p_id;
  if not found then return false; end if;
  if t.is_organizer then raise exception 'The organizer cannot be removed.'; end if;
  if app.in_draw(t.id) then raise exception 'This player is already in the draw and cannot be removed.'; end if;
  delete from public.players where id = p_id;
  return true;
end $$;

create or replace function public.set_exchange(p_at timestamptz) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me();
begin
  if not me.is_organizer then raise exception 'Only the organizer can do this.'; end if;
  if p_at is null then raise exception 'Pick a date and time.'; end if;
  update public.game set exchange_at = p_at where id = 1;
  return true;
end $$;

-- The draw. Runs entirely inside the database and returns nothing about who got whom.
create or replace function public.run_draw() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me public.players := app.me();
  ids uuid[]; sp uuid[]; emails text[]; n int;
  m uuid[]; s1 uuid[]; s2 uuid[];
  attempt int; i int; j int; bad boolean; last_year int;
begin
  if not me.is_organizer then raise exception 'Only the organizer can run the draw.'; end if;
  if exists (select 1 from public.players where registered_at is null) then
    raise exception 'Every player must register first, or be removed.';
  end if;
  select array_agg(id order by id), array_agg(spouse_id order by id), array_agg(email order by id)
    into ids, sp, emails from public.players;
  n := coalesce(array_length(ids, 1), 0);
  if n < 4 then raise exception 'The draw needs at least four players.'; end if;
  select max(year) into last_year from public.history;

  for attempt in 1..300 loop
    -- Main: never self, never spouse. While attempt <= 250: no two people draw each other, no repeat of last year.
    m := app.try_perm(ids, sp, null, null, true, 400);
    if m is null then raise exception 'No valid draw exists with the current spouse rules.'; end if;
    bad := false;
    if attempt <= 250 then
      for i in 1..n loop
        j := array_position(ids, m[i]);
        if m[j] = ids[i] then bad := true; exit; end if;
        if last_year is not null and exists (
             select 1 from public.history h
             where h.year = last_year and h.giver_email = emails[i] and h.recipient_email = emails[j]) then
          bad := true; exit;
        end if;
      end loop;
    end if;
    if bad then continue; end if;
    -- Subs: never self, never a repeat. Spouses are avoided while attempt <= 200.
    s1 := app.try_perm(ids, sp, m, null, attempt <= 200, 400);
    if s1 is null then continue; end if;
    s2 := app.try_perm(ids, sp, m, s1, attempt <= 200, 400);
    if s2 is null then continue; end if;

    delete from public.guesses where true; delete from public.guess_done where true; delete from public.assignments where true;
    for i in 1..n loop
      insert into public.assignments (giver_id, recipient_id, kind) values
        (ids[i], m[i], 'main'), (ids[i], s1[i], 'sub'), (ids[i], s2[i], 'sub');
    end loop;
    update public.lists l set anon_pos = r.rn
      from (select player_id, row_number() over (order by random()) as rn from public.lists) r
      where r.player_id = l.player_id;
    update public.game set drawn_at = now(), force_reveal = false where id = 1;
    return true;
  end loop;
  raise exception 'No valid draw was found. Try again.';
end $$;

create or replace function public.submit_guesses(p_guesses jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me(); need int; r record; gid uuid; seen uuid[] := '{}';
begin
  if not app.in_draw(me.id) then raise exception 'You are not in this draw.'; end if;
  if not app.lists_open() then raise exception 'The lists are not open yet.'; end if;
  if app.revealed() then raise exception 'Guessing has closed.'; end if;
  if exists (select 1 from public.guess_done where guesser_id = me.id) then raise exception 'Your guesses are already locked in.'; end if;
  select count(*) into need from public.lists l where l.player_id <> me.id and app.in_draw(l.player_id);
  if p_guesses is null or jsonb_typeof(p_guesses) <> 'object' or (select count(*) from jsonb_object_keys(p_guesses)) <> need then
    raise exception 'Pick a name for every list.';
  end if;
  for r in select l.player_id, l.anon_pos from public.lists l where l.player_id <> me.id and app.in_draw(l.player_id) loop
    begin
      gid := (p_guesses ->> r.anon_pos::text)::uuid;
    exception when others then gid := null; end;
    if gid is null or gid = me.id or not app.in_draw(gid) then raise exception 'Pick a name for every list.'; end if;
    if gid = any (seen) then raise exception 'Each name can be used only once.'; end if;
    seen := seen || gid;
    insert into public.guesses (guesser_id, owner_id, guessed_id) values (me.id, r.player_id, gid);
  end loop;
  insert into public.guess_done (guesser_id) values (me.id);
  return true;
end $$;

create or replace function public.force_reveal() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me();
begin
  if not me.is_organizer then raise exception 'Only the organizer can do this.'; end if;
  if not app.lists_open() then raise exception 'The lists are not open yet.'; end if;
  update public.game set force_reveal = true where id = 1;
  return true;
end $$;

create or replace function public.set_score(p_giver uuid, p_recipient uuid, p_points int) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me(); k text;
begin
  if not me.is_scorer then raise exception 'Only a scorekeeper can do this.'; end if;
  if not app.revealed() then raise exception 'Scoring opens once the names are revealed.'; end if;
  select kind into k from public.assignments where giver_id = p_giver and recipient_id = p_recipient;
  if not found then raise exception 'That gift is not part of the draw.'; end if;
  if (k = 'main' and p_points not in (0, 1, 3, 5)) or (k = 'sub' and p_points not in (0, 1)) then
    raise exception 'That score is not allowed.';
  end if;
  update public.assignments set points = p_points where giver_id = p_giver and recipient_id = p_recipient;
  return true;
end $$;

-- After the exchange: remember this year's main pairings so next year's draw can avoid repeats.
create or replace function public.close_year() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.players := app.me(); y int; c int;
begin
  if not me.is_organizer then raise exception 'Only the organizer can do this.'; end if;
  select extract(year from exchange_at at time zone 'America/Chicago')::int into y from public.game where id = 1;
  delete from public.history where year = y;
  insert into public.history (year, giver_email, recipient_email)
    select y, g.email, r.email from public.assignments a
    join public.players g on g.id = a.giver_id join public.players r on r.id = a.recipient_id
    where a.kind = 'main';
  get diagnostics c = row_count;
  return c;
end $$;

-- ---------------------------------------------------------------- who may call what
revoke all on all functions in schema app from public, anon, authenticated;
revoke all on schema app from public, anon, authenticated;

revoke execute on function
  public.link_kind(text), public.ping(), public.get_state(), public.save_lists(text[], text[]),
  public.save_prefs(jsonb), public.kickoff(), public.add_player(text, text, uuid), public.remove_player(uuid),
  public.set_exchange(timestamptz), public.run_draw(), public.submit_guesses(jsonb),
  public.force_reveal(), public.set_score(uuid, uuid, int), public.close_year(),
  public.secret_santa_check_signup()
from public, anon, authenticated;

grant execute on function public.link_kind(text), public.ping() to anon, authenticated;
grant execute on function
  public.get_state(), public.save_lists(text[], text[]), public.save_prefs(jsonb), public.kickoff(),
  public.add_player(text, text, uuid), public.remove_player(uuid), public.set_exchange(timestamptz),
  public.run_draw(), public.submit_guesses(jsonb), public.force_reveal(),
  public.set_score(uuid, uuid, int), public.close_year()
to authenticated;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant execute on function public.secret_santa_check_signup() to supabase_auth_admin;
  end if;
end $$;
