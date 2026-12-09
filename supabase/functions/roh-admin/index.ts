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
    const [membership, profile] = await Promise.all([
      fetch(`${discordApi}/users/@me/guilds/${guild_id}/member`, {
        headers: discordHeaders, signal: AbortSignal.timeout(8000),
      }),
      fetch(`${discordApi}/users/@me`, {
        headers: discordHeaders, signal: AbortSignal.timeout(8000),
      }),
    ]);
    if (membership.status === 401 || profile.status === 401) return json({ error: "DISCORD_LOGIN_REQUIRED" }, 401);
    if (membership.status === 429 || profile.status === 429) return json({ error: "DISCORD_RATE_LIMITED" }, 429);
    if (!membership.ok || !profile.ok) return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);

    const [member, discordUser] = await Promise.all([membership.json(), profile.json()]);
    const identityMatches = user.identities?.some((identity) =>
      identity.provider === "discord" &&
      (identity.identity_data?.provider_id ?? identity.identity_data?.sub ?? identity.id) === discordUser.id
    );
    if (!identityMatches || !member.roles?.includes(operator_role_id)) {
      return json({ error: "DISCORD_ROLE_REQUIRED" }, 403);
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
    if (action === "grant_role" || action === "remove_role") {
      const botToken = Deno.env.get("ROH_DISCORD_BOT_TOKEN");
      if (!botToken) return json({ error: "DISCORD_BOT_NOT_CONFIGURED" }, 503);
      const { data: seasons, error } = await supabase.rpc("roh_manage_roster", { p_action: "list", p_data: {} });
      if (error) return json({ error: "ROSTER_READ_FAILED" }, 503);
      const season = seasons.find((row: { id: string }) => row.id === data.season_id);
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
