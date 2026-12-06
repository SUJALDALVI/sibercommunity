create table if not exists public.recommendation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  community_id uuid not null references public.communities (id) on delete cascade,
  event_type text not null check (event_type in ('impression', 'view', 'request', 'dismiss')),
  surface text not null default 'home_sidebar',
  created_at timestamptz not null default now()
);

create index if not exists recommendation_events_user_community_created_idx
  on public.recommendation_events (user_id, community_id, created_at desc);

alter table public.recommendation_events enable row level security;

revoke all on public.recommendation_events from anon, public;
grant select, insert on public.recommendation_events to authenticated;

drop policy if exists "Users read own recommendation events"
  on public.recommendation_events;
create policy "Users read own recommendation events"
  on public.recommendation_events
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users insert own recommendation events"
  on public.recommendation_events;
create policy "Users insert own recommendation events"
  on public.recommendation_events
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create or replace view public.community_activity_stats as
with member_stats as (
  select community_id, count(*)::integer as member_count
  from public.community_members
  group by community_id
),
message_stats as (
  select
    community_id,
    count(distinct user_id) filter (
      where created_at >= now() - interval '14 days'
    )::integer as active_posters_14d,
    max(created_at) as last_message_at
  from public.community_messages
  group by community_id
),
meeting_stats as (
  select
    community_id,
    count(*) filter (
      where created_at >= now() - interval '14 days'
    )::integer as meetings_14d,
    max(coalesce(ended_at, created_at)) as last_meeting_at
  from public.community_meetings
  group by community_id
)
select
  c.id as community_id,
  coalesce(ms.member_count, 0)::integer as member_count,
  coalesce(msg.active_posters_14d, 0)::integer as active_posters_14d,
  coalesce(mt.meetings_14d, 0)::integer as meetings_14d,
  greatest(msg.last_message_at, mt.last_meeting_at) as last_activity_at
from public.communities c
left join member_stats ms on ms.community_id = c.id
left join message_stats msg on msg.community_id = c.id
left join meeting_stats mt on mt.community_id = c.id;

revoke all on public.community_activity_stats from anon, public;
grant select on public.community_activity_stats to authenticated;

comment on view public.community_activity_stats is
  'Community-level aggregate activity only; does not expose message text or participant identifiers.';

create or replace function public.get_discovery_candidates(
  p_user_id uuid,
  p_limit integer default 50
)
returns table (
  id uuid,
  name text,
  goal text,
  description text,
  max_members integer,
  created_at timestamptz,
  member_count integer,
  active_posters_14d integer,
  meetings_14d integer,
  last_activity_at timestamptz
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select
    c.id,
    c.name,
    c.goal,
    c.description,
    c.max_members,
    c.created_at,
    stats.member_count,
    stats.active_posters_14d,
    stats.meetings_14d,
    stats.last_activity_at
  from public.communities c
  join public.community_activity_stats stats on stats.community_id = c.id
  where p_user_id = auth.uid()
    and not exists (
      select 1
      from public.community_members cm
      where cm.community_id = c.id
        and cm.user_id = p_user_id
    )
    and not exists (
      select 1
      from public.community_join_requests cjr
      where cjr.community_id = c.id
        and cjr.user_id = p_user_id
        and (
          cjr.status = 'pending'
          or (
            cjr.status in ('denied', 'rejected')
            and cjr.created_at >= now() - interval '30 days'
          )
        )
    )
    and (c.max_members is null or stats.member_count < c.max_members)
    and not exists (
      select 1
      from public.recommendation_events re
      where re.user_id = p_user_id
        and re.community_id = c.id
        and re.event_type = 'dismiss'
        and re.created_at >= now() - interval '14 days'
    )
  order by c.created_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

revoke all on function public.get_discovery_candidates(uuid, integer) from public, anon;
grant execute on function public.get_discovery_candidates(uuid, integer) to authenticated;
