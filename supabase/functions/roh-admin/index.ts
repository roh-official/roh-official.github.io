import { createClient } from "npm:@supabase/supabase-js@2.95.3";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const discordApi = "https://discord.com/api/v10";
const rosterActions = ["list", "save_season", "save_member", "deactivate_member"];

type DiscordMember = {
  roles: string[];
  nick?: string | null;
  user: { id: string; username: string; global_name?: string | null; bot?: boolean };
};

async function membersWithRole(guildId: string, roleId: string, botToken: string) {
  const signal = AbortSignal.timeout(45000);
  const headers = { Authorization: `Bot ${botToken}` };
  const guild = `${discordApi}/guilds/${guildId}`;
  const fetchDiscord = async (url: string) => {
    const response = await fetch(url, { headers, signal });
    if (response.status === 429) throw new Error("DISCORD_RATE_LIMITED");
    if (!response.ok) throw new Error("DISCORD_MEMBER_READ_FAILED");
    return response.json();
  };
  const roles: { id: string }[] = await fetchDiscord(`${guild}/roles`);
  if (!roles.some(role => role.id === roleId)) throw new Error("DISCORD_IMPORT_ROLE_MISSING");

  const result = new Map<string, { id: string; name: string }>();
  const limit = 1000;
  let after = "0";
  while (true) {
    const page: DiscordMember[] = await fetchDiscord(`${guild}/members?limit=${limit}&after=${after}`);
    for (const member of page) {
      if (!member.user.bot && member.roles.includes(roleId)) {
        const id = member.user.id;
        const name = member.nick?.trim() || member.user.global_name?.trim() || member.user.username;
        result.set(id, { id, name });
      }
    }
    if (page.length < limit) return [...result.values()];
    const next = page.at(-1)!.user.id;
    if (BigInt(next) <= BigInt(after)) throw new Error("DISCORD_MEMBER_READ_FAILED");
    after = next;
  }
}

function validSeason(season: unknown): boolean {
  if (!season || typeof season !== "object" || !("participants" in season) || !Array.isArray(season.participants)) return false;
  const names = new Set<string>();
  const killers = new Set<string>();
  for (const participant of season.participants) {
    if (!participant || typeof participant.name !== "string" || !participant.name.trim()) return false;
    const name = participant.name.trim();
    const killer = typeof participant.killer === "string" ? participant.killer.trim() : "";
    if (names.has(name) || (killer && killers.has(killer))) return false;
    names.add(name);
    if (killer) killers.add(killer);
  }
  return true;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

  try {
    const jwt = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!jwt) return json({ error: "LOGIN_REQUIRED" }, 401);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user } } = await supabase.auth.getUser(jwt);
    if (!user) return json({ error: "LOGIN_REQUIRED" }, 401);

    const { action, providerToken, data = {} } = await request.json();
    if (typeof providerToken !== "string" || !providerToken) return json({ error: "DISCORD_LOGIN_REQUIRED" }, 401);
    const discordHeaders = { Authorization: `Bearer ${providerToken}` };
    const { data: settings, error: configError } = await supabase.rpc("roh_server_config").single();
    if (configError) return json({ error: "GUILD_CONFIG_UNAVAILABLE" }, 503);

    const { guild_id, operator_role_id } = settings as { guild_id: string; operator_role_id: string };
    const discordIds = new Set(user.identities?.flatMap(identity => {
      const id = identity.provider_id ?? identity.identity_data?.provider_id ?? identity.identity_data?.sub ?? identity.id;
      return identity.provider === "discord" && typeof id === "string" && /^\d{17,20}$/.test(id) ? [id] : [];
    }));
    if (!discordIds.size) return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);

    let membership = await fetch(`${discordApi}/users/@me/guilds/${guild_id}/member`, {
      headers: discordHeaders, signal: AbortSignal.timeout(8000),
    });
    if (membership.status === 429 && discordIds.size === 1) {
      const botToken = Deno.env.get("ROH_DISCORD_BOT_TOKEN");
      if (botToken) {
        const [discordId] = discordIds;
        const botMembership = await fetch(`${discordApi}/guilds/${guild_id}/members/${discordId}`, {
          headers: { Authorization: `Bot ${botToken}` }, signal: AbortSignal.timeout(8000),
        });
        if (botMembership.ok || botMembership.status === 404) membership = botMembership;
      }
    }
    if (membership.status === 401) return json({ error: "DISCORD_LOGIN_REQUIRED" }, 401);
    if (membership.status === 429) return json({ error: "DISCORD_RATE_LIMITED" }, 429);
    if (!membership.ok) return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);

    const member = await membership.json();
    if (!member.roles?.includes(operator_role_id)) return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);
    let discordId = member.user?.id;
    if (!discordId) {
      const profile = await fetch(`${discordApi}/users/@me`, {
        headers: discordHeaders, signal: AbortSignal.timeout(8000),
      });
      if (profile.status === 401) return json({ error: "DISCORD_LOGIN_REQUIRED" }, 401);
      if (profile.status === 429) return json({ error: "DISCORD_RATE_LIMITED" }, 429);
      if (!profile.ok) return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);
      discordId = (await profile.json()).id;
    }
    if (!discordIds.has(discordId)) return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);

    if (action === "upload_member_icon") {
      const invalid = () => json({ error: "INVALID_IMAGE" }, 400);
      if (typeof data.png !== "string" || data.png.length > 1400000) return invalid();
      let bytes: Uint8Array;
      try {
        bytes = Uint8Array.from(atob(data.png), c => c.charCodeAt(0));
      } catch { return invalid(); }
      const header = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,1,128,0,0,1,128];
      if (bytes.length < 57 || bytes.length > 1048576 ||
          !header.every((v,i) => bytes[i] === v) ||
          ![0,0,0,0,73,69,78,68,174,66,96,130].every((v,i) => bytes[bytes.length-12+i] === v)) return invalid();
      const bucket = supabase.storage.from("roh-member-icons");
      const path = crypto.randomUUID() + ".png";
      const { error } = await bucket.upload(path, bytes, { contentType: "image/png", upsert: false });
      if (error) return json({ error: "UPLOAD_FAILED" }, 500);
      return json({ url: bucket.getPublicUrl(path).data.publicUrl });
    }

    if (action === "list_submitted_tiers") {
      const { data: submissions, error } = await supabase.rpc("roh_list_submitted_tiers", { p_season_id: data.season_id });
      if (error) return json({ error: "TIER_READ_FAILED" }, 400);
      return json({ submissions });
    }

    if (action === "publish") {
      if (!data || typeof data !== "object" || Array.isArray(data)) return json({ error: "INVALID_DATA" }, 400);
      if (data.season && !validSeason(data.season.payload)) return json({ error: "INVALID_SEASON" }, 400);
      if (data.archive) {
        const archive = data.archive.payload;
        if (!Array.isArray(archive) || !archive.every(validSeason)) return json({ error: "INVALID_SEASON" }, 400);
      }
      const { error } = await supabase.rpc("roh_publish_site", { p_changes: data, p_actor: user.id });
      if (error) return json({ error: error.message === "ROH_EDIT_CONFLICT" ? error.message : "PUBLISH_FAILED" }, error.message === "ROH_EDIT_CONFLICT" ? 409 : 400);
      return json({ ok: true });
    }
    if (["grant_role", "remove_role", "import_role_members"].includes(action)) {
      const botToken = Deno.env.get("ROH_DISCORD_BOT_TOKEN");
      if (!botToken) return json({ error: "DISCORD_BOT_NOT_CONFIGURED" }, 503);
      const { data: seasons, error } = await supabase.rpc("roh_manage_roster", { p_action: "list", p_data: {} });
      if (error) return json({ error: "ROSTER_READ_FAILED" }, 503);
      const season = seasons.find((row: { id: string }) => row.id === data.season_id);
      if (action === "import_role_members") {
        if (!season?.role_id || [operator_role_id, guild_id].includes(season.role_id)) {
          return json({ error: "DISCORD_IMPORT_ROLE_MISSING" }, 400);
        }
        let members;
        try {
          members = await membersWithRole(guild_id, season.role_id, botToken);
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          if (code === "DISCORD_RATE_LIMITED") return json({ error: code }, 429);
          if (code === "DISCORD_IMPORT_ROLE_MISSING") return json({ error: code }, 400);
          return json({ error: "DISCORD_MEMBER_READ_FAILED" }, 502);
        }
        const { data: added, error: importError } = await supabase.rpc("roh_import_discord_roster", {
          p_season_id: season.id, p_role_id: season.role_id, p_members: members,
        });
        if (importError) {
          const code = importError.message;
          return json({ error: ["ROH_ROSTER_LOCKED", "ROH_ROLE_CHANGED"].includes(code) ? code : "ROSTER_SAVE_FAILED" }, 409);
        }
        const refreshed = await supabase.rpc("roh_manage_roster", { p_action: "list", p_data: {} });
        return json({ seasons: refreshed.data ?? null, added, matched: members.length });
      }
      const target = season?.members.find((row: { id: string }) => row.id === data.discord_user_id);
      if (!season?.role_id || season.role_id === operator_role_id || !target || (action === "grant_role" && !target.active)) {
        return json({ error: "INVALID_ROLE_TARGET" }, 400);
      }
      const result = await fetch(`${discordApi}/guilds/${guild_id}/members/${target.id}/roles/${season.role_id}`, {
        method: action === "grant_role" ? "PUT" : "DELETE",
        headers: { Authorization: `Bot ${botToken}`, "X-Audit-Log-Reason": "ROH season roster" },
        signal: AbortSignal.timeout(8000),
      });
      if (!result.ok) return json({ error: result.status === 429 ? "DISCORD_RATE_LIMITED" : "DISCORD_ROLE_UPDATE_FAILED" }, result.status === 429 ? 429 : 502);
      return json({ seasons });
    }
    if (!rosterActions.includes(action)) return json({ error: "INVALID_ACTION" }, 400);
    const { data: seasons, error } = await supabase.rpc("roh_manage_roster", { p_action: action, p_data: data });
    if (error) return json({ error: error.code === "23505" || error.message === "ROH_DUPLICATE_SEASON" ? "ROH_DUPLICATE_SEASON" : "ROSTER_SAVE_FAILED" }, 400);
    return json({ seasons });
  } catch {
    return json({ error: "ROH_REQUEST_FAILED" }, 500);
  }
});
