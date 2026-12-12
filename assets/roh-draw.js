(() => {
  const get = id => document.getElementById(id);
  const dialog = get('roh-draw');
  const motion = get('draw-motion');
  const board = get('draw-board');
  const spinButton = get('draw-spin');
  const openButton = get('open-roh-draw');
  const tierOrder = ['S', 'A', 'B', 'C', 'D'];
  const drawTiers = tierOrder.slice(1);
  const phaseTitles = { order: '参加順抽選', tier: 'ティア抽選', killer: 'キラー抽選', done: '抽選結果' };
  const normalize = value => value.normalize('NFKC').trim().toLowerCase();
  const portraits = new Map(window.rohKillers.flatMap(killer =>
    [killer.name, ...(killer.aliases || [])].map(name => [normalize(name), killer])));
  const killerKey = name => normalize(portraits.get(normalize(name))?.name || name);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let phase, remaining, order, cursor, used, busy = false;

  function randomIndex(length) {
    const maximum = 0x100000000 - 0x100000000 % length;
    const value = new Uint32Array(1);
    do { crypto.getRandomValues(value); } while (value[0] >= maximum);
    return value[0] % length;
  }

  function availableKillers(person) {
    const startingIndex = tierOrder.indexOf(person.tier);
    for (let distance = 0; distance <= 1; distance++) {
      const candidates = new Map();
      const tiers = new Set();
      for (const [index, tier] of tierOrder.entries()) {
        if (Math.abs(index - startingIndex) !== distance) continue;
        for (const name of person.tiers[tier]) {
          const key = killerKey(name);
          if (used.has(key)) continue;
          candidates.set(key, name);
          tiers.add(tier);
        }
      }
      if (candidates.size) return { names: [...candidates.values()], tiers };
    }
    return { names: [], tiers: new Set() };
  }

  function strip(values, index = 0) {
    const strip = document.createElement('div');
    strip.className = 'draw-strip';
    for (const offset of [-1, 0, 1]) {
      const name = document.createElement('div');
      name.className = 'draw-card';
      name.textContent = values.length > 1 || offset === 0 ? values[(index + offset + values.length) % values.length] || '—' : '';
      strip.append(name);
    }
    motion.replaceChildren(strip);
    return strip;
  }

  function wheel(values) {
    const frame = document.createElement('div');
    frame.className = 'draw-wheel-frame';
    const pointer = document.createElement('div');
    pointer.className = 'draw-pointer';
    const disc = document.createElement('div');
    disc.className = 'draw-wheel';
    if (values.length > 12) disc.dataset.dense = '';
    const colors = ['#50265e', '#192b52', '#384464', '#64365e', '#233862'];
    const step = 360 / values.length;
    disc.style.background = values.length ? 'conic-gradient(' + values.map((_, i) =>
      colors[i % colors.length] + ' ' + (i * step) + 'deg ' + ((i + 1) * step) + 'deg').join(',') + ')' : '#1a2437';
    for (const [index, value] of values.entries()) {
      const angle = (index + .5) * step * Math.PI / 180;
      const label = document.createElement('span');
      label.style.left = (50 + Math.sin(angle) * 35) + '%';
      label.style.top = (50 - Math.cos(angle) * 35) + '%';
      label.textContent = value;
      disc.append(label);
    }
    frame.append(pointer, disc);
    motion.replaceChildren(frame);
    return disc;
  }

  function renderBoard(person, eligible) {
    board.replaceChildren();
    get('draw-board-title').textContent = phase === 'killer' ? person.name + 'のティア表' :
      phase === 'order' ? '決定した順番' : phase === 'tier' ? 'ティア結果' : '最終結果';
    if (phase === 'killer') {
      if (person.imageUrl) {
        const submittedImage = document.createElement('img');
        submittedImage.className = 'draw-submitted-image';
        submittedImage.src = person.imageUrl;
        submittedImage.alt = person.name + 'の提出済みティア表';
        board.append(submittedImage);
      }
      for (const tier of tierOrder) {
        const row = document.createElement('div');
        row.className = 'draw-tier-row';
        if (eligible.has(tier)) row.dataset.eligible = '';
        const title = document.createElement('b');
        title.textContent = tier;
        const cards = document.createElement('div');
        cards.className = 'draw-portraits';
        for (const name of person.tiers[tier]) {
          const tile = document.createElement('div');
          const portrait = portraits.get(normalize(name));
          tile.className = 'draw-portrait';
          const taken = used.has(killerKey(name));
          if (taken) tile.dataset.taken = '';
          if (portrait) {
            const img = document.createElement('img');
            img.src = portrait.image;
            img.alt = '';
            img.loading = 'lazy';
            tile.append(img);
          }
          const label = document.createElement('span');
          label.textContent = name + (taken ? '（確定済み）' : '');
          tile.append(label);
          cards.append(tile);
        }
        row.append(title, cards);
        board.append(row);
      }
      return;
    }
    const list = document.createElement('ol');
    list.className = 'draw-list';
    for (const [i, entry] of order.entries()) {
      const item = document.createElement('li');
      if (phase === 'tier' && i === cursor) item.setAttribute('aria-current', 'true');
      item.textContent = [entry.name, phase === 'order' ? '' : entry.tier || '抽選待ち',
        phase === 'done' ? entry.killer || '候補なし' : ''].filter(Boolean).join(' ／ ');
      list.append(item);
    }
    board.append(list);
  }

  function drawState() {
    const person = phase === 'tier' || phase === 'killer' ? order[cursor] : null;
    if (phase === 'order') return { values: remaining.map(p => p.name), person };
    if (phase === 'tier') return { values: drawTiers.filter(t => person.tiers[t].length), person };
    if (phase === 'killer') {
      const { names, tiers } = availableKillers(person);
      return { person, values: names, eligible: tiers };
    }
    return { person, values: [] };
  }

  function render() {
    const { person, values, eligible } = drawState();
    dialog.dataset.phase = phase;
    get('draw-title').textContent = phaseTitles[phase];
    get('draw-person').textContent = person ?
      person.name + '　' + (cursor + 1) + ' / ' + order.length + (phase === 'killer' ? '　当選ティア ' + person.tier : '') :
      phase === 'order' ? '残り ' + remaining.length + '人' : '';
    renderBoard(person, eligible);
    spinButton.hidden = phase === 'done';
    spinButton.textContent = values.length ? '回す' : '候補なしで次へ';
    const fallback = phase === 'killer' && eligible.size && !eligible.has(person.tier);
    get('draw-status').textContent = phase === 'done' ? '全員の抽選が終わりました。' :
      fallback ? '当選ティアの候補がないため、近いティア（' + [...eligible].join('・') + '）から抽選します。' :
      phase === 'killer' && !values.length ? '当選ティアと隣のティアに未確定の候補がいません。' : '';
    if (phase === 'done') motion.replaceChildren();
    else if (phase === 'killer') wheel(values);
    else strip(values);
  }

  function commitResult(name, index) {
    if (phase === 'order') {
      order.push(remaining.splice(index, 1)[0]);
      if (!remaining.length) { phase = 'tier'; cursor = 0; }
    } else if (phase === 'tier') {
      order[cursor++].tier = name;
      if (cursor === order.length) { phase = 'killer'; cursor = 0; }
    } else {
      order[cursor++].killer = name;
      if (name) used.add(killerKey(name));
      if (cursor === order.length) phase = 'done';
    }
  }

  spinButton.onclick = async () => {
    if (busy || phase === 'done') return;
    const { values } = drawState();
    const index = values.length ? randomIndex(values.length) : 0;
    const name = values[index] || '';
    busy = true;
    spinButton.disabled = true;
    if (name) {
      if (phase === 'killer') {
        const disc = motion.querySelector('.draw-wheel');
        const target = 1440 - (index + .5) * 360 / values.length;
        await disc.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(' + target + 'deg)' }],
          { duration: reducedMotion.matches ? 1 : 2100, easing: 'cubic-bezier(.12,.71,.16,1)', fill: 'forwards' }).finished;
      } else if (!reducedMotion.matches) {
        for (let tick = 0; tick < 12; tick++) {
          const lane = strip(values, tick === 11 ? index : (index + tick + 1) % values.length);
          const offset = phase === 'tier' ? 'translateY(-12px)' : 'translateX(18px)';
          await lane.animate([{ transform: offset, opacity: .65 }, { transform: 'none', opacity: 1 }],
            { duration: 50 + tick * 11 }).finished;
        }
      } else strip(values, index);
    }
    get('draw-status').textContent = name ? '結果　' + name : '候補なし';
    spinButton.textContent = '次へ';
    spinButton.disabled = false;
    spinButton.onclick = () => {
      commitResult(name, index);
      busy = false;
      spinButton.onclick = spin;
      render();
    };
  };
  const spin = spinButton.onclick;

  function closeDraw() {
    if (busy || order.length) {
      if (!confirm('抽選を閉じると、この画面の結果が消えます。閉じますか？')) return;
      if (spinButton.disabled) return;
    }
    dialog.close();
    for (const record of [...remaining, ...order]) {
      if (record.imageUrl) URL.revokeObjectURL(record.imageUrl);
    }
  }
  get('draw-close').onclick = closeDraw;
  dialog.oncancel = event => { event.preventDefault(); closeDraw(); };
  window.addEventListener('beforeunload', event => {
    if (dialog.open && (busy || order.length)) { event.preventDefault(); event.returnValue = ''; }
  });

  openButton.onclick = async () => {
    const select = get('roster-season');
    const seasonId = select.value;
    if (!seasonId) return;
    const title = select.selectedOptions[0].textContent;
    const output = get('tier-submission-list');
    openButton.disabled = true;
    output.textContent = '提出済みのティア表を読み込んでいます…';
    try {
      const { submissions: siteSubmissions } = await rohAdmin.request('list_submitted_tiers', { season_id: seasonId });
      const submissions = await rohDrawLegacy.merge(seasonId, siteSubmissions);
      if (select.value !== seasonId) return;
      if (!submissions.length) throw Error('このシーズンには有効な参加者がいません。');
      const missing = submissions.filter(person => !person.submitted);
      if (missing.length) throw Error('ティア表の提出待ち：' + missing.map(person => person.name).join('、'));
      const withoutDrawTier = submissions.filter(person => !drawTiers.some(t => person.tiers?.[t]?.length));
      if (withoutDrawTier.length) throw Error('A〜Dに抽選候補がいません：' + withoutDrawTier.map(person => person.name).join('、'));
      if (new Set(submissions.map(p => normalize(p.name))).size !== submissions.length) {
        throw Error('同じ表示名の参加者がいます。運営名簿で名前を区別してください。');
      }
      remaining = submissions.map(({ image, ...person }) =>
        ({ ...person, imageUrl: image ? URL.createObjectURL(image) : null }));
      order = [];
      used = new Set();
      phase = 'order';
      cursor = 0;
      busy = false;
      spinButton.onclick = spin;
      output.textContent = '';
      get('draw-season').textContent = title;
      render();
      dialog.showModal();
    } catch (error) {
      if (select.value === seasonId) output.textContent = error.message;
    } finally {
      openButton.disabled = false;
    }
  };
})();
