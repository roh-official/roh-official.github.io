(() => {
  const get = id => document.getElementById(id);
  const button = get('open-roh-draw');
  const season = get('roster-season');
  const output = get('tier-submission-list');
  const nameKey = value => value.normalize('NFKC').trim().toLowerCase();
  let popup, preparation;

  function applyResults(publicSeason, results) {
    const names = new Set();
    const rows = (publicSeason.participants || []).map(row => {
      const key = nameKey(row.name);
      if (names.has(key)) throw Error('公開名簿で参加者名が重複しています。');
      names.add(key);
      const result = results.get(key);
      return result ? { ...row, tier: result.tier, killer: result.killer || '', drawOrder: result.drawOrder } : row;
    });
    const missing = [...results].filter(([key]) => !names.has(key)).map(([, row]) => row.name);
    if (missing.length) throw Error('公開名簿にいない参加者がいます。公開対象を確認してから名簿を更新してください。 ' + missing.join('、'));
    const other = rows.filter(row => !results.has(nameKey(row.name)));
    const assigned = new Set([...results.values()].map(row => row.killer).filter(Boolean).map(nameKey));
    if (other.some(row => row.killer && assigned.has(nameKey(row.killer)))) {
      throw Error('抽選対象外の公開参加者と使用キラーが重複しています。公開名簿を確認してください。');
    }
    return { ...publicSeason, participants: rows };
  }

  async function publishResults(chosen, rows, target) {
    const { data, revisions } = await rohStore.read();
    const matches = row => row && row.title?.trim() === chosen.title.trim() &&
      (row.start || '') === (chosen.start || '');
    const results = new Map(rows.map(row => [nameKey(row.name), row]));
    const archived = data.archive.filter(matches);
    const liveMatches = matches(data.season);
    if (archived.length > 1 || (!liveMatches && !archived.length)) {
      throw Error('公開シーズンを特定できません。運営名簿と公開サイトのシーズン名・開始日をそろえてください。');
    }
    const previous = liveMatches ? data.season : archived[0];
    const hasChanges = previous.participants?.some(row => {
      const result = results.get(nameKey(row.name));
      return result && ['tier', 'killer', 'drawOrder'].some(key => row[key] && String(row[key]) !== (result[key] || ''));
    });
    const nextSeason = liveMatches ? applyResults(data.season, results) : data.season;
    const nextArchive = data.archive.map(row => matches(row) ? applyResults(row, results) : row);
    if (hasChanges && !target.confirm('この月に掲載済みの抽選結果があります。今回の結果で置き換えますか？')) {
      throw Error('公開を取り消しました。');
    }
    await rohAdmin.request('publish', {
      season: { payload: nextSeason, revision: revisions.season },
      archive: { payload: nextArchive, revision: revisions.archive },
    });
    output.textContent = chosen.title + 'の抽選結果を公開しました。';
  }

  button.onclick = () => {
    if (popup && !popup.closed && preparation) {
      popup.focus();
      return;
    }
    const seasonId = season.value;
    if (!seasonId) return;
    popup = window.open('roulette.html?v=33', '_blank', 'popup,width=1280,height=800');
    if (!popup) {
      output.textContent = 'ポップアップを許可してから、もう一度開いてください。';
      return;
    }
    const target = popup;
    button.disabled = true;
    output.textContent = '提出済みのティア表を読み込んでいます…';
    preparation = (async () => {
      try {
        const chosen = rohAdmin.getRosterSeason(seasonId);
        if (!chosen) throw Error('抽選するシーズンを選び直してください。');
        const readTiers = () => rohAdmin.request('list_submitted_tiers', { season_id: seasonId });
        const { submissions: online } = await readTiers().catch(async error => {
          if (error.code !== 'DISCORD_RATE_LIMITED' || target.closed) throw error;
          const message = 'Discordの応答を待っています。5秒後に再試行します。';
          output.textContent = message;
          const loading = target.document.getElementById('draw-loading');
          if (loading) loading.textContent = message;
          await new Promise(resolve => setTimeout(resolve, 5000));
          if (target.closed) throw error;
          return readTiers();
        });
        const submissions = await rohDrawLegacy.merge(seasonId, online);
        if (!submissions.length) throw Error('このシーズンには有効な参加者がいません。');
        if (new Set(submissions.map(row => nameKey(row.name))).size !== submissions.length) {
          throw Error('同じ表示名の参加者がいます。運営名簿で名前を区別してください。');
        }
        const missing = submissions.filter(row => !row.submitted).map(row => row.name);
        if (missing.length) throw Error('ティア表の提出待ち：' + missing.join('、'));
        const empty = submissions.filter(row => !['A', 'B', 'C', 'D'].some(tier => row.tiers?.[tier]?.length));
        if (empty.length) throw Error('A〜Dに抽選候補がいません：' + empty.map(row => row.name).join('、'));
        output.textContent = '';
        return { chosen: { ...chosen, id: seasonId }, submissions };
      } catch (error) {
        output.textContent = error.message;
        return { error: error.message };
      } finally {
        button.disabled = false;
      }
    })();
  };

  window.rohDrawWindowReady = async target => {
    if (target !== popup || !preparation) return;
    const { chosen, submissions, error } = await preparation;
    if (target.closed) return;
    if (error) {
      target.document.getElementById('draw-loading').textContent = error;
      preparation = null;
      return;
    }
    target.rohStartDraw(chosen.title, submissions, rows => publishResults(chosen, rows, target), async name => {
      const { submissions: latest } = await rohAdmin.request('list_submitted_tiers', { season_id: chosen.id });
      const matches = latest.filter(entry => nameKey(entry.name) === nameKey(name) && entry.submitted);
      if (matches.length !== 1) throw Error('この参加者の提出済みティア表を取得できません。');
      return matches[0].tiers;
    }, chosen.id);
  };
})();
