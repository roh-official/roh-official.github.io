create function public.roh_publish_site(p_changes jsonb, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare item record;
begin
  for item in select key,value from jsonb_each(p_changes) order by key loop
    perform public.roh_save_section(item.key,item.value->'payload',(item.value->>'revision')::bigint,p_actor);
  end loop;
end;
$$;

create function public.roh_manage_roster(p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  season_id_value uuid := (p_data->>'season_id')::uuid;
  title_value text := btrim(p_data->>'title');
  start_value timestamptz := ((nullif(p_data->>'start',''))::date::timestamp at time zone 'Asia/Tokyo');
  end_value timestamptz := ((nullif(p_data->>'end',''))::date::timestamp at time zone 'Asia/Tokyo');
  season_row roh_private.seasons%rowtype;
begin
  if p_action = 'save_season' then
    if end_value < start_value then raise exception 'ROH_INVALID_DATES'; end if;
    lock table roh_private.seasons in share row exclusive mode;
    if exists(select 1 from roh_private.seasons s where lower(btrim(s.title))=lower(title_value)
        and s.starts_at is not distinct from start_value and s.id is distinct from season_id_value) then
      raise exception 'ROH_DUPLICATE_SEASON';
    end if;
    if season_id_value is null then
      insert into roh_private.seasons(title, starts_at, ends_at, participant_role_id, enrollment_open)
        values(title_value,start_value,end_value,nullif(btrim(p_data->>'role_id'),''),coalesce((p_data->>'open')::boolean,false));
    else
      update roh_private.seasons s set title=title_value, starts_at=start_value, ends_at=end_value,
        participant_role_id=nullif(btrim(p_data->>'role_id'),''), enrollment_open=coalesce((p_data->>'open')::boolean,false)
        where s.id=season_id_value;
      if not found then raise exception 'ROH_SEASON_NOT_FOUND'; end if;
    end if;
  elsif p_action in ('save_member','deactivate_member') then
    select * into strict season_row from roh_private.seasons where id=season_id_value for update;
    if season_row.roster_locked_at is not null then raise exception 'ROH_ROSTER_LOCKED'; end if;
    if p_action='save_member' then
      insert into roh_private.season_roster(season_id,discord_user_id,display_name,active)
        values(season_id_value,p_data->>'discord_user_id',btrim(p_data->>'display_name'),true)
        on conflict (season_id,discord_user_id) do update set display_name=excluded.display_name,active=true;
    else
      update roh_private.season_roster set active=false
        where season_id=season_id_value and discord_user_id=p_data->>'discord_user_id';
    end if;
  elsif p_action <> 'list' then
    raise exception 'ROH_INVALID_ACTION';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',s.id,'title',s.title,'start',(s.starts_at at time zone 'Asia/Tokyo')::date,
    'end',(s.ends_at at time zone 'Asia/Tokyo')::date,'role_id',s.participant_role_id,'open',s.enrollment_open,
    'members',(select coalesce(jsonb_agg(jsonb_build_object('id',r.discord_user_id,'name',r.display_name,'active',r.active) order by r.display_name), '[]')
      from roh_private.season_roster r where r.season_id=s.id)
    ) order by s.starts_at desc nulls last,s.id),'[]') from roh_private.seasons s);
end;
$$;

revoke all on function public.roh_publish_site(jsonb,uuid), public.roh_manage_roster(text,jsonb) from public, anon, authenticated;
grant execute on function public.roh_publish_site(jsonb,uuid), public.roh_manage_roster(text,jsonb) to service_role;
