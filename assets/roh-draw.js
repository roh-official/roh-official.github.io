(() => {
  const get = id => document.getElementById(id);
  const dialog = get('roh-draw');
  const motion = get('draw-motion');
  const board = get('draw-board');
  const spinButton = get('draw-spin');
  const publishButton = get('draw-publish');
  let publish, started = false;
  const tierOrder = ['S', 'A', 'B', 'C', 'D'];
  const drawTiers = tierOrder.slice(1);
  const phaseTitles = { order: '参加順抽選', tier: 'ティア抽選', killer: 'キラー抽選', done: '抽選結果' };
  const normalize = value => value.normalize('NFKC').trim().toLowerCase();
  const portraits = new Map(window.rohKillers.flatMap(killer =>
    [killer.name, ...(killer.aliases || [])].map(name => [normalize(name), killer])));
  const killerKey = name => normalize(portraits.get(normalize(name))?.name || name);
  const wheelDuration = 7000;
  const reelDurations = Array.from({ length: 20 }, (_, step) => 72 + step * 24);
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
    publishButton.hidden = phase !== 'done';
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
      get('draw-status').textContent = '抽選中…';
      if (reducedMotion.matches) {
        const duration = phase === 'killer' ? wheelDuration : reelDurations.reduce((sum, step) => sum + step, 0);
        await new Promise(resolve => setTimeout(resolve, duration));
      }
      if (phase === 'killer') {
        const disc = motion.querySelector('.draw-wheel');
        const target = 1440 - (index + .5) * 360 / values.length;
        await disc.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(' + target + 'deg)' }],
          { duration: reducedMotion.matches ? 1 : wheelDuration, easing: 'cubic-bezier(.12,.71,.16,1)', fill: 'forwards' }).finished;
      } else if (!reducedMotion.matches) {
        for (const [step, duration] of reelDurations.entries()) {
          const last = step === reelDurations.length - 1;
          const lane = strip(values, last ? index : (index + step + 1) % values.length);
          const offset = phase === 'tier' ? 'translateY(-12px)' : 'translateX(18px)';
          await lane.animate([{ transform: offset, opacity: .65 }, { transform: 'none', opacity: 1 }],
            { duration }).finished;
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

  window.addEventListener('beforeunload', event => {
    if (!started || (!busy && !order.length) || publishButton.dataset.published) return;
    event.preventDefault();
    event.returnValue = '';
  });

  publishButton.onclick = async () => {
    if (phase !== 'done' || !confirm('このシーズンの参加者情報に、全員の抽選結果を公開しますか？')) return;
    const status = get('draw-publication-status');
    publishButton.disabled = true;
    status.textContent = '公開しています…';
    try {
      await publish(order.map(({ name, tier, killer }, i) =>
        ({ name, tier, killer, drawOrder: String(i + 1) })));
      publishButton.dataset.published = 'true';
      status.textContent = '参加者情報に抽選結果を公開しました。';
    } catch (error) {
      status.textContent = error.message;
      publishButton.disabled = false;
    }
  };

  window.rohStartDraw = (title, submissions, publishResults) => {
    if (started) return;
    publish = publishResults;
    remaining = submissions.map(({ image, ...person }) =>
      ({ ...person, imageUrl: image ? URL.createObjectURL(image) : null }));
    order = [];
    used = new Set();
    phase = 'order';
    cursor = 0;
    get('draw-season').textContent = title;
    get('draw-loading').hidden = true;
    render();
    dialog.hidden = false;
    started = true;
  };
  const instruction = 'ROH管理画面から「配信用ルーレットを開く」を押してください。';
  try {
    if (window.opener?.rohDrawWindowReady) window.opener.rohDrawWindowReady(window);
    else get('draw-loading').textContent = instruction;
  } catch {
    get('draw-loading').textContent = instruction;
  }
})();
