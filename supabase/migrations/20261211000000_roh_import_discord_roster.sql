create function public.roh_import_discord_roster(p_season_id uuid, p_role_id text, p_members jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare season_row roh_private.seasons%rowtype;
        inserted_count integer;
begin
  select * into strict season_row from roh_private.seasons where id=p_season_id for update;
  if season_row.roster_locked_at is not null then
    raise exception 'ROH_ROSTER_LOCKED';
  end if;
  if p_role_id is null or season_row.participant_role_id is distinct from p_role_id
     or exists(select 1 from roh_private.guild_config where p_role_id in (operator_role_id, guild_id)) then
    raise exception 'ROH_ROLE_CHANGED';
  end if;

  insert into roh_private.season_roster(season_id, discord_user_id, display_name, active)
  select p_season_id, member.id, member.name, true
  from jsonb_to_recordset(p_members) as member(id text, name text)
  on conflict (season_id, discord_user_id) do nothing;
  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

revoke all on function public.roh_import_discord_roster(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.roh_import_discord_roster(uuid,text,jsonb) to service_role;
