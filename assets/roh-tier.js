(async () => {
  const byId = id => document.getElementById(id);
  const status = byId('tier-status');
  const signIn = byId('sign-in');
  const signOut = byId('sign-out');
  const form = byId('tier-form');
  const seasonSelect = byId('tier-season');
  const inputs = new Map();
  const setStatus = message => { status.textContent = message; };
  const messages = {
    ROH_LOGIN_REQUIRED: 'Discordでログインし直してください。',
    ROH_TIER_EDIT_CLOSED: 'このシーズンのティア表は編集できません。',
    ROH_INVALID_TIERS: 'キラー名を確認してください。提出には1体以上が必要です。',
    ROH_DUPLICATE_KILLER: '同じキラーを複数回入力しています。',
    ROH_EDIT_CONFLICT: '別の画面で更新されました。入力内容を控えてから再読み込みしてください。',
  };
  const pendingKey = 'roh-tier-login-pending';

  try {
    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.95.3');
    const client = createClient(rohStore.url, rohStore.key, { auth: { flowType: 'pkce' } });
    const { data: { session } } = await client.auth.getSession();
    if (!session) {
      signIn.hidden = false;
      setStatus('ティア表を保存するにはDiscordでログインしてください。');
      signIn.onclick = async () => {
        sessionStorage.setItem(pendingKey, '1');
        const { error } = await client.auth.signInWithOAuth({
          provider: 'discord',
          options: { redirectTo: new URL('admin.html', location.href).href },
        });
        if (error) {
          sessionStorage.removeItem(pendingKey);
          setStatus('Discordログインを開始できませんでした。');
        }
      };
      return;
    }
    signOut.hidden = false;
    signOut.onclick = async () => {
      await client.auth.signOut({ scope: 'local' });
      location.reload();
    };

    let { data: seasons, error } = await client.rpc('roh_my_tier_card');
    if (error) throw error;
    if (!seasons.length) {
      setStatus('運営名簿に登録されているシーズンがありません。');
      return;
    }
    for (const tier of ['S', 'A', 'B', 'C', 'D']) {
      const label = document.createElement('label');
      const badge = document.createElement('strong');
      badge.textContent = tier;
      const input = document.createElement('textarea');
      input.rows = 2;
      input.setAttribute('aria-label', tier + 'ティアのキラー');
      label.append(badge, input);
      byId('tier-rows').append(label);
      inputs.set(tier, input);
    }
    seasonSelect.replaceChildren(...seasons.map(s => new Option(s.title, s.id)));
    function showSeason() {
      const season = seasons.find(s => s.id === seasonSelect.value);
      byId('tier-member').textContent = season.name;
      for (const [tier, input] of inputs) {
        input.value = (season.tiers?.[tier] || []).join('\n');
        input.readOnly = !season.editable;
      }
      for (const button of form.querySelectorAll('button')) button.disabled = !season.editable;
      setStatus(season.submitted ? '提出済み' : season.revision ? '下書きを保存済み' : '未提出');
    }
    seasonSelect.onchange = showSeason;
    showSeason();
    form.hidden = false;
    form.onsubmit = async event => {
      event.preventDefault();
      const season = seasons.find(s => s.id === seasonSelect.value);
      if (seasonSelect.disabled || !season.editable) return;
      const submit = event.submitter?.value === 'submit';
      const tiers = Object.fromEntries([...inputs].map(([tier, input]) =>
        [tier, input.value.split(/\r?\n/).map(name => name.normalize('NFKC').trim()).filter(Boolean)]));
      if (!submit && season.submitted) {
        setStatus('提出済みの表を修正するときは「運営に提出」を押してください。');
        return;
      }
      const controls = [...form.elements];
      controls.forEach(el => { el.disabled = true; });
      try {
        const result = await client.rpc('roh_my_tier_card', {
          p_season_id: season.id, p_tiers: tiers, p_submit: submit, p_expected_revision: season.revision,
        });
        if (result.error) throw result.error;
        seasons = result.data;
        setStatus(submit ? '運営に提出しました。' : '下書きを保存しました。');
      } catch (err) {
        setStatus(messages[err.message] || 'ティア表を保存できませんでした。');
      } finally {
        controls.forEach(el => { el.disabled = false; });
      }
    };
  } catch (error) {
    setStatus(messages[error.message] || 'ティア表を読み込めませんでした。');
  }
})();
