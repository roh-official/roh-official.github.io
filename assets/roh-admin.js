window.rohAdmin = (() => {
  const byId = id => document.getElementById(id);
  const messages = {
    LOGIN_REQUIRED: 'Discordでログインしてください。',
    DISCORD_LOGIN_REQUIRED: 'Discordでログインし直してください。',
    DISCORD_ROLE_REQUIRED: 'ROH Discordサーバーの運営ロールが必要です。',
    DISCORD_RATE_LIMITED: 'Discordが混み合っています。少し待ってから再試行してください。',
    ROH_EDIT_CONFLICT: '他の運営者が更新しました。編集内容を書き出し、最新データを読み込んでから調整してください。',
    DISCORD_BOT_NOT_CONFIGURED: 'Discordと連携するには、運営Botの設定が必要です。',
    DISCORD_IMPORT_ROLE_MISSING: 'Discordに存在する参加者ロールをシーズンに設定してください。',
    DISCORD_MEMBER_READ_FAILED: 'Discordのメンバー一覧を取得できません。Botのサーバー参加と Server Members Intent の設定を確認してください。',
    ROH_ROLE_CHANGED: '取り込み中に参加者ロールが変更されました。画面を再読み込みしてください。',
    ROH_ROSTER_LOCKED: 'このシーズンの参加者名簿はロックされています。',
    INVALID_ROLE_TARGET: '参加者とシーズンの参加者ロールを確認してください。',
    DISCORD_ROLE_UPDATE_FAILED: 'Discord側でロールを変更できません。参加者のサーバー所属とBotのロール管理権限を確認してください。',
    INVALID_SEASON: 'シーズンの参加者名または使用キラーに重複や空欄があります。',
    ROH_DUPLICATE_SEASON: '同じシーズン名・開始日、または同じ参加者ロールが登録されています。',
  };
  let client, seasons = [];
  let busy = false;

  async function request(action, data) {
    const { data: { session } } = client ? await client.auth.getSession() : { data: {} };
    if (!session?.provider_token) throw Error(messages.DISCORD_LOGIN_REQUIRED);
    const response = await fetch(rohStore.url + '/functions/v1/roh-admin', {
      method: 'POST', headers: {
        apikey: rohStore.key, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json',
      }, body: JSON.stringify({ action, data, providerToken: session.provider_token }),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = Error(messages[result.error] || '操作に失敗しました。入力内容と接続を確認してください。');
      error.code = result.error;
      throw error;
    }
    return result;
  }

  function showSeason() {
    const selected = seasons.find(season => season.id === byId('roster-season').value);
    for (const [field, fallback] of [['title', ''], ['start', ''], ['end', ''], ['role_id', '']]) {
      byId('roster-' + field).value = selected?.[field] || fallback;
    }
    byId('roster-open').checked = !!selected?.open;
    byId('roster-members').replaceChildren(...(selected?.members || []).map(member => {
      const option = document.createElement('option');
      option.value = member.id;
      option.textContent = member.name + (member.active ? '' : '（無効）');
      return option;
    }));
    byId('roster-discord').value = '';
    byId('roster-name').value = '';
    byId('roster-member-form').hidden = !selected;
    byId('tier-submission-list').replaceChildren();
    byId('roster-import-role').disabled = !selected?.role_id;
  }

  function showSeasons(list, selected) {
    seasons = list;
    const blank = new Option('新規シーズン', '');
    byId('roster-season').replaceChildren(blank, ...list.map(season => new Option(season.title, season.id)));
    byId('roster-season').value = selected || list[0]?.id || '';
    showSeason();
  }

  async function rosterAction(action, data, message) {
    if (busy) return;
    busy = true;
    const panel = byId('roster-fields');
    panel.disabled = true;
    try {
      const result = await request(action, data);
      const selected = data.season_id || result.seasons?.find(
        season => season.title === data.title?.trim() && (season.start || '') === data.start,
      )?.id;
      if (result.seasons) showSeasons(result.seasons, selected);
      panel.hidden = false;
      byId('roster-status').textContent = typeof message === 'function' ? message(result) : message;
    } catch (error) {
      byId('roster-status').textContent = error.message;
    } finally {
      panel.disabled = false;
      busy = false;
    }
  }

  async function init() {
    const oauthParameters = new URLSearchParams(location.search);
    const tierLoginPending = sessionStorage.getItem('roh-tier-login-pending') === '1' &&
      (oauthParameters.has('code') || oauthParameters.has('error'));
    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.95.3');
    client = createClient(rohStore.url, rohStore.key, { auth: { flowType: 'pkce' } });
    const { data: { session } } = await client.auth.getSession();
    if (tierLoginPending) {
      sessionStorage.removeItem('roh-tier-login-pending');
      location.replace('tier.html');
      return;
    }
    byId('discord-login').onclick = async () => {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'discord', options: {
          scopes: 'identify guilds.members.read',
          redirectTo: new URL(location.pathname, location.origin).href,
        },
      });
      if (error) byId('roster-status').textContent = 'Discordログインを開始できません。';
    };
    byId('discord-logout').onclick = async () => {
      await client.auth.signOut({ scope: 'local' });
      location.reload();
    };
    byId('discord-logout').hidden = !session;
    byId('roster-season').onchange = () => {
      byId('tier-submission-list').replaceChildren();
      showSeason();
    };
    byId('roster-list-tiers').onclick = async () => {
      const seasonId = byId('roster-season').value;
      const output = byId('tier-submission-list');
      output.textContent = '提出状況を読み込んでいます…';
      try {
        const { submissions } = await request('list_submitted_tiers', { season_id: seasonId });
        if (byId('roster-season').value !== seasonId) return;
        output.replaceChildren();
        const summary = document.createElement('p');
        summary.textContent = submissions.filter(row => row.submitted).length + ' / ' + submissions.length + '人提出済み';
        output.append(summary);
        for (const row of submissions) {
          const item = document.createElement('details');
          const name = document.createElement('summary');
          name.textContent = row.name + (row.submitted ? '（提出済み）' : '（未提出）');
          item.append(name);
          if (row.submitted) {
            for (const tier of ['S', 'A', 'B', 'C', 'D']) {
              const line = document.createElement('p');
              line.textContent = tier + '　' + (row.tiers[tier].join('、') || '—');
              item.append(line);
            }
          }
          output.append(item);
        }
      } catch (error) {
        if (byId('roster-season').value === seasonId) output.textContent = error.message;
      }
    };
    byId('roster-members').onchange = event => {
      const member = seasons.find(season => season.id === byId('roster-season').value)?.members.find(row => row.id === event.target.value);
      byId('roster-discord').value = member?.id || '';
      byId('roster-name').value = member?.name || '';
    };
    byId('roster-season-form').onsubmit = event => {
      event.preventDefault();
      rosterAction('save_season', {
        season_id: byId('roster-season').value || null, title: byId('roster-title').value,
        start: byId('roster-start').value, end: byId('roster-end').value,
        role_id: byId('roster-role_id').value, open: byId('roster-open').checked,
      }, 'シーズン設定を保存しました。');
    };
    byId('roster-member-form').onsubmit = event => {
      event.preventDefault();
      rosterAction('save_member', {
        season_id: byId('roster-season').value, discord_user_id: byId('roster-discord').value,
        display_name: byId('roster-name').value,
      }, '参加者を保存しました。');
    };
    byId('roster-import-role').onclick = () => {
      const season = seasons.find(row => row.id === byId('roster-season').value);
      if (!season?.role_id || !confirm(season.title + 'の参加者ロールを持つメンバーを名簿に追加しますか？')) return;
      byId('roster-status').textContent = 'Discordのメンバーを確認しています…';
      rosterAction('import_role_members', { season_id: season.id }, result =>
        '対象 ' + result.matched + ' 人、新規登録 ' + result.added + ' 人。' +
        (result.seasons ? '' : '画面を再読み込みして名簿を確認してください。'),
      );
    };
    byId('roster-deactivate').onclick = () => {
      const id = byId('roster-members').value;
      if (id && confirm('選択した参加者を無効にしますか？')) {
        rosterAction('deactivate_member', {
          season_id: byId('roster-season').value, discord_user_id: id,
        }, '参加者を無効にしました。');
      }
    };
    for (const [id, action, verb] of [['roster-grant-role', 'grant_role', '付与'], ['roster-remove-role', 'remove_role', '解除']]) {
      byId(id).onclick = () => {
        const participant = byId('roster-members');
        if (participant.value && confirm(participant.selectedOptions[0].textContent + 'のDiscordロールを' + verb + 'しますか？')) {
          rosterAction(action, {
            season_id: byId('roster-season').value, discord_user_id: participant.value,
          }, 'Discordロールを' + verb + 'しました。');
        }
      };
    }
    if (session) await rosterAction('list', {}, '運営ロールを確認しました。');
  }
  init().catch(() => { byId('roster-status').textContent = 'Discordログインを初期化できません。'; });
  function getRosterSeason(id) {
    const row = seasons.find(season => season.id === id);
    return row && { title: row.title, start: row.start };
  }
  return { request, getRosterSeason };
})();
