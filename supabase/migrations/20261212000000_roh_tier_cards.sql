create table roh_private.tier_cards (
  season_id uuid not null,
  discord_user_id text not null,
  tiers jsonb not null,
  submitted_at timestamptz,
  revision integer not null default 1,
  primary key (season_id, discord_user_id),
  foreign key (season_id, discord_user_id)
    references roh_private.season_roster(season_id, discord_user_id)
);
alter table roh_private.tier_cards enable row level security;

create function public.roh_my_tier_card(
  p_season_id uuid default null, p_tiers jsonb default null,
  p_submit boolean default false, p_expected_revision integer default 0
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  member_id text;
  existing_revision integer;
begin
  if actor is null then raise exception 'ROH_LOGIN_REQUIRED'; end if;
  select provider_id into member_id from auth.identities where user_id=actor and provider='discord';
  if member_id is null then raise exception 'ROH_LOGIN_REQUIRED'; end if;

  if p_tiers is not null then
    perform 1 from roh_private.seasons s join roh_private.season_roster r on r.season_id=s.id
      where s.id=p_season_id and r.discord_user_id=member_id and r.active
        and s.roster_locked_at is null for update of s,r;
    if not found then raise exception 'ROH_TIER_EDIT_CLOSED'; end if;

    if jsonb_typeof(p_tiers) is distinct from 'object'
       or not p_tiers ?& array['S','A','B','C','D']
       or p_tiers-array['S','A','B','C','D'] <> '{}'::jsonb
       or octet_length(p_tiers::text)>12000 then raise exception 'ROH_INVALID_TIERS'; end if;
    if exists(select 1 from jsonb_each(p_tiers) as tier where jsonb_typeof(tier.value)<>'array') then
      raise exception 'ROH_INVALID_TIERS';
    end if;
    if exists(select 1 from jsonb_each(p_tiers) t cross join lateral jsonb_array_elements(t.value) e
      where jsonb_typeof(e)<>'string' or length(btrim(e#>>'{}')) not between 1 and 80) then
      raise exception 'ROH_INVALID_TIERS';
    end if;
    if exists(select 1 from jsonb_each(p_tiers) t cross join lateral jsonb_array_elements_text(t.value) name
      group by lower(btrim(name)) having count(*)>1) then raise exception 'ROH_DUPLICATE_KILLER'; end if;
    if p_submit and not exists(select 1 from jsonb_each(p_tiers) t where jsonb_array_length(t.value)>0) then
      raise exception 'ROH_INVALID_TIERS';
    end if;

    if not p_submit and exists(select 1 from roh_private.tier_cards where season_id=p_season_id and discord_user_id=member_id and submitted_at is not null) then
      raise exception 'ROH_TIER_ALREADY_SUBMITTED';
    end if;
    select revision into existing_revision from roh_private.tier_cards where season_id=p_season_id and discord_user_id=member_id;
    if coalesce(existing_revision,0) is distinct from p_expected_revision then raise exception 'ROH_EDIT_CONFLICT'; end if;

    insert into roh_private.tier_cards(season_id,discord_user_id,tiers,submitted_at)
    values(p_season_id,member_id,p_tiers,case when p_submit then now() end)
    on conflict(season_id,discord_user_id) do update set tiers=excluded.tiers,
      submitted_at=excluded.submitted_at, revision=roh_private.tier_cards.revision+1;
  end if;

  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',s.id,'title',s.title,'name',r.display_name,'editable',s.roster_locked_at is null,
    'tiers',c.tiers,'submitted',c.submitted_at is not null,'revision',coalesce(c.revision,0)
  ) order by s.starts_at desc nulls last,s.id),'[]')
  from roh_private.seasons s join roh_private.season_roster r on r.season_id=s.id
  left join roh_private.tier_cards c on c.season_id=s.id and c.discord_user_id=r.discord_user_id
  where r.active and r.discord_user_id=member_id);
end;
$$;

revoke all on function public.roh_my_tier_card(uuid,jsonb,boolean,integer) from public,anon,authenticated;
grant execute on function public.roh_my_tier_card(uuid,jsonb,boolean,integer) to authenticated;

create function public.roh_list_submitted_tiers(p_season_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'name',r.display_name,'tiers',c.tiers,'submitted',c.submitted_at is not null
  ) order by r.display_name,r.discord_user_id),'[]')
  from roh_private.season_roster r left join roh_private.tier_cards c
    on c.season_id=r.season_id and c.discord_user_id=r.discord_user_id and c.submitted_at is not null
  where r.season_id=p_season_id and r.active;
$$;
revoke all on function public.roh_list_submitted_tiers(uuid) from public,anon,authenticated;
grant execute on function public.roh_list_submitted_tiers(uuid) to service_role;
