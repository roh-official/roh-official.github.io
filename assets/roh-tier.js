(async () => {
  const byId = id => document.getElementById(id);
  const status = byId('tier-status');
  const signIn = byId('sign-in');
  const signOut = byId('sign-out');
  const form = byId('tier-form');
  const seasonSelect = byId('tier-season');
  const tierKeys = ['S', 'A', 'B', 'C', 'D'];
  const tierRows = new Map();
  const normalized = name => name.normalize('NFKC').trim().toLowerCase();
  const portraits = new Map(rohKillers.flatMap(killer =>
    [killer.name, ...(killer.aliases || [])].map(name => [normalized(name), killer])));
  const dialog = byId('killer-dialog');
  let tiers, selectedKiller, selectedTier, editable, changed = false;
  byId('killer-cancel').onclick = () => dialog.close();

  function card(name, tier) {
    const portrait = portraits.get(normalized(name));
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'killer-card';
    button.disabled = !editable;
    const label = document.createElement('span');
    label.textContent = name;
    if (portrait) {
      const img = document.createElement('img');
      img.src = portrait.image;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => img.remove();
      button.append(img);
    }
    button.append(label);
    button.onclick = () => {
      selectedKiller = name;
      selectedTier = tier;
      byId('killer-dialog-title').textContent = name;
      for (const option of byId('killer-actions').children) {
        option.disabled = option.dataset.tier === (tier || '');
        option.hidden = !tier && !option.dataset.tier;
      }
      dialog.showModal();
    };
    return button;
  }

  function renderCards() {
    const assigned = new Set();
    for (const [tier, row] of tierRows) {
      row.replaceChildren(...tiers[tier].map(name => {
        assigned.add(portraits.get(normalized(name))?.name || normalized(name));
        return card(name, tier);
      }));
    }
    byId('tier-catalog').replaceChildren(...rohKillers.filter(k => !assigned.has(k.name)).map(k => card(k.name, '')));
  }

  byId('killer-actions').replaceChildren(...[...tierKeys, ''].map(tier => {
    const option = document.createElement('button');
    option.type = 'button';
    option.dataset.tier = tier;
    option.textContent = tier ? tier + 'に入れる' : '未分類に戻す';
    option.onclick = () => {
      if (!editable) return;
      if (selectedTier) tiers[selectedTier] = tiers[selectedTier].filter(name => name !== selectedKiller);
      if (tier) tiers[tier].push(selectedKiller);
      changed = true;
      dialog.close();
      renderCards();
      setStatus('未保存の変更があります。');
    };
    return option;
  }));
  window.addEventListener('beforeunload', event => {
    if (changed) { event.preventDefault(); event.returnValue = ''; }
  });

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
    for (const tier of tierKeys) {
      const row = document.createElement('section');
      row.className = 'tier-row';
      const badge = document.createElement('h2');
      badge.className = 'tier-badge';
      badge.textContent = tier;
      const cards = document.createElement('div');
      cards.className = 'killer-cards';
      cards.setAttribute('aria-label', tier + 'ティア');
      row.append(badge, cards);
      byId('tier-rows').append(row);
      tierRows.set(tier, cards);
    }
    seasonSelect.replaceChildren(...seasons.map(s => new Option(s.title, s.id)));
    let currentSeasonId;
    function showSeason() {
      const season = seasons.find(s => s.id === seasonSelect.value);
      if (changed && !confirm('未保存の変更を破棄してシーズンを切り替えますか？')) {
        seasonSelect.value = currentSeasonId;
        return;
      }
      currentSeasonId = season.id;
      changed = false;
      byId('tier-member').textContent = season.name;
      tiers = Object.fromEntries(tierKeys.map(tier => [tier, [...(season.tiers?.[tier] || [])]]));
      editable = season.editable;
      renderCards();
      for (const button of form.querySelectorAll('.actions button')) button.disabled = !editable;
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
        changed = false;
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
