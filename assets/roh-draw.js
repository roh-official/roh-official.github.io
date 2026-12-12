(() => {
  const get = id => document.getElementById(id);
  const dialog = get('roh-draw');
  const motion = get('draw-motion');
  const board = get('draw-board');
  const spinButton = get('draw-spin');
  const publishButton = get('draw-publish');
  const resetButton = get('draw-reset');
  const soundButton = get('draw-sound');
  const volumeInput = get('draw-volume');
  const volumeValue = get('draw-volume-value');
  const volumeKey = 'roh-draw-volume';
  let publish, roster, started = false;
  let audioContext, audioOutput, soundEnabled = true;
  const tierOrder = ['S', 'A', 'B', 'C', 'D'];
  const drawTiers = tierOrder.slice(1);
  const tierSettings = get('draw-tier-settings');
  const weightFields = get('draw-tier-weights');
  const percentage = new Intl.NumberFormat('ja', { style: 'percent', maximumFractionDigits: 2 });
  let tierWeights = [1, 1, 1, 1];
  const phaseTitles = { setup: '抽選前の設定', order: '参加順抽選', tier: 'ティア抽選', killer: 'キラー抽選', done: '抽選結果' };
  const normalize = value => value.normalize('NFKC').trim().toLowerCase();
  const portraits = new Map(window.rohKillers.flatMap(killer =>
    [killer.name, ...(killer.aliases || [])].map(name => [normalize(name), killer])));
  const killerKey = name => normalize(portraits.get(normalize(name))?.name || name);
  const wheelDurations = { order: 6000, tier: 6000, killer: 7000 };
  const wheelColors = {
    order: ['#163b53', '#277e73', '#6e4d86'],
    tier: ['#18376a', '#3978ab', '#704c88'],
    killer: ['#352351', '#79457d', '#346783'],
  };
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let phase, remaining, order, cursor, used, busy = false;

  function updateVolume() {
    const percent = volumeInput.value + '%';
    volumeValue.textContent = percent;
    volumeInput.setAttribute('aria-valuetext', percent);
    if (audioOutput) audioOutput.gain.value = soundEnabled ? volumeInput.valueAsNumber / 100 : 0;
  }

  try {
    const savedVolume = localStorage.getItem(volumeKey);
    if (savedVolume !== null) volumeInput.value = savedVolume;
  } catch {
    // The slider still works when storage is unavailable.
  }
  updateVolume();
  volumeInput.oninput = () => {
    updateVolume();
    try {
      localStorage.setItem(volumeKey, volumeInput.value);
    } catch {
      // Keep using the selected volume in this window.
    }
  };

  function enableAudio() {
    if (!soundEnabled) return;
    try {
      if (!audioContext) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        audioContext = new AudioContext();
        audioOutput = audioContext.createGain();
        updateVolume();
        audioOutput.connect(audioContext.destination);
      }
      if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    } catch {
      // Audio availability must not interrupt the draw.
    }
  }

  soundButton.onclick = () => {
    soundEnabled = !soundEnabled;
    soundButton.setAttribute('aria-pressed', String(soundEnabled));
    soundButton.textContent = soundEnabled ? '効果音 ON' : '効果音 OFF';
    updateVolume();
    enableAudio();
  };

  function playTone(frequency, length, volume, delay = 0) {
    if (!soundEnabled || audioContext?.state !== 'running' || !audioOutput) return;
    const time = audioContext.currentTime + delay;
    const tone = audioContext.createOscillator();
    const envelope = audioContext.createGain();
    tone.type = 'triangle';
    tone.frequency.value = frequency;
    envelope.gain.setValueAtTime(.001, time);
    envelope.gain.exponentialRampToValueAtTime(volume, time + .008);
    envelope.gain.exponentialRampToValueAtTime(.001, time + length);
    tone.connect(envelope).connect(audioOutput);
    tone.start(time);
    tone.stop(time + length);
  }

  function startWheelSound(progress, degrees, segments) {
    let previous = 0;
    let frame;
    function tick() {
      const travelled = progress() * degrees;
      const sector = Math.floor(travelled / 360) * segments.length +
        segments.filter(segment => travelled % 360 >= 360 - segment.start).length;
      if (sector > previous) playTone(690, .045, .115);
      previous = sector;
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }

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

  function wheelSegments(values) {
    const weights = values.map(value => phase === 'tier' ? tierWeights[drawTiers.indexOf(value)] : 1);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let upper = 0;
    return weights.map((weight, index) => {
      const start = 360 * upper / total;
      upper += weight;
      return { start, end: 360 * upper / total, upper, chance: weight / total, value: values[index] };
    });
  }

  tierSettings.onsubmit = event => {
    event.preventDefault();
    if (phase !== 'setup') return;
    tierWeights = [...weightFields.querySelectorAll('input')].map(input => input.valueAsNumber);
    phase = 'order';
    render();
  };

  function wheel(segments) {
    const frame = document.createElement('div');
    frame.className = 'draw-wheel-frame';
    const pointer = document.createElement('div');
    pointer.className = 'draw-pointer';
    const disc = document.createElement('div');
    disc.className = 'draw-wheel';
    const count = segments.length;
    if (count > 12) disc.dataset.dense = '';
    const colors = wheelColors[phase];
    const gradient = segments.map(({ start, end }, i) => {
      const finalOddSegment = count % 2 === 1 && i === count - 1;
      const color = colors[finalOddSegment ? 2 : i % 2];
      const edge = end - Math.min(.8, (end - start) / 8);
      return color + ' ' + start + 'deg ' + edge + 'deg, #e2effaa6 ' + edge + 'deg ' + end + 'deg';
    });
    disc.style.background = count > 1 ? 'conic-gradient(' + gradient.join(',') + ')' :
      count === 1 ? colors[0] : '#1a2437';
    for (const { start, end, value } of segments) {
      const degrees = (start + end) / 2;
      const angle = degrees * Math.PI / 180;
      const label = document.createElement('span');
      const radial = phase === 'order';
      const distance = radial ? 30 : 35;
      label.style.left = (50 + Math.sin(angle) * distance) + '%';
      label.style.top = (50 - Math.cos(angle) * distance) + '%';
      if (radial) {
        const rotation = degrees > 180 ? degrees + 90 : degrees - 90;
        const columns = [...value].reduce((width, char) => width + (/^[ -~]$/.test(char) ? .68 : 1), 0);
        label.style.setProperty('--label-angle', rotation + 'deg');
        label.style.setProperty('--label-size', Math.min(3.5, 28 / Math.max(1, columns), 55 / count) + 'cqi');
      }
      if (phase === 'tier') label.style.setProperty('--tier-label-size', Math.min(40, (end - start) * 1.6) + 'px');
      label.textContent = value;
      disc.append(label);
    }
    frame.append(pointer, disc);
    motion.replaceChildren(frame);
  }

  function renderBoard(person, eligible) {
    const confirmed = get('draw-confirmed');
    const confirmedList = get('draw-confirmed-list');
    confirmed.hidden = phase !== 'killer';
    confirmedList.replaceChildren();
    if (phase === 'killer') {
      for (const entry of order.slice(0, cursor)) {
        const row = document.createElement('li');
        row.textContent = entry.name + ' ／ ' + (entry.killer || '候補なし');
        confirmedList.append(row);
      }
      get('draw-confirmed-empty').hidden = cursor > 0;
    }
    board.replaceChildren();
    get('draw-board-title').textContent = phase === 'killer' ? person.name + 'のティア表' :
      phase === 'order' ? '決定した順番' : phase === 'tier' ? 'ティア結果' : '最終結果';
    if (phase === 'killer') {
      const displayTiers = [person.tier, ...tierOrder.filter(tier => tier !== person.tier)];
      for (const tier of displayTiers) {
        const row = document.createElement('div');
        row.className = 'draw-tier-row';
        if (eligible.has(tier)) row.dataset.eligible = '';
        if (tier === person.tier) row.dataset.drawn = '';
        const title = document.createElement('b');
        title.textContent = tier;
        if (tier === person.tier) title.setAttribute('aria-label', '当選ティア ' + tier);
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
      if (person.imageUrl) {
        const submittedImage = document.createElement('img');
        submittedImage.className = 'draw-submitted-image';
        submittedImage.src = person.imageUrl;
        submittedImage.alt = person.name + 'の提出済みティア表';
        board.append(submittedImage);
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

  const tierNavigation = get('draw-tier-navigation');
  const tierPerson = get('draw-tier-person');
  const tierPrevious = get('draw-tier-prev');
  const tierNext = get('draw-tier-next');
  const toKillers = get('draw-to-killers');
  const backToTiers = get('draw-back-to-tiers');
  const allTiersDrawn = () => order.every(entry => entry.tier);

  function selectTierPerson(index) {
    if (phase !== 'tier' || busy || !order[index]) return;
    cursor = index;
    render();
  }

  tierPrevious.onclick = () => selectTierPerson(cursor - 1);
  tierNext.onclick = () => selectTierPerson(cursor + 1);
  tierPerson.onchange = () => selectTierPerson(Number(tierPerson.value));
  toKillers.onclick = () => {
    if (phase !== 'tier' || busy || !allTiersDrawn()) return;
    phase = 'killer';
    cursor = 0;
    render();
  };
  backToTiers.onclick = () => {
    if (phase !== 'killer' || cursor !== 0 || busy) return;
    phase = 'tier';
    render();
  };

  function render() {
    const { person, values, eligible } = drawState();
    const segments = wheelSegments(values);
    const isSetup = phase === 'setup';
    tierSettings.hidden = !isSetup;
    motion.closest('.draw-stage').hidden = isSetup;
    get('draw-board-title').hidden = isSetup;
    board.hidden = isSetup;
    resetButton.hidden = isSetup;
    const tierOdds = get('draw-tier-odds');
    tierOdds.hidden = phase !== 'tier';
    tierNavigation.hidden = phase !== 'tier';
    tierNavigation.disabled = busy;
    backToTiers.hidden = phase !== 'killer' || cursor !== 0 || busy;
    if (phase === 'tier') {
      tierPerson.replaceChildren(...order.map((entry, i) =>
        new Option((i + 1) + '. ' + entry.name + ' ／ ' + (entry.tier || '抽選待ち'), i)));
      tierPerson.value = String(cursor);
      tierPrevious.disabled = cursor === 0;
      tierNext.disabled = cursor === order.length - 1;
      toKillers.disabled = !allTiersDrawn();
      const empty = drawTiers.filter(tier => !values.includes(tier));
      const equal = segments.every(segment => segment.chance === segments[0].chance);
      const odds = equal ? values.join('・') + '（' + (values.length === 1 ? '100%' : '各 ' + values.length + '分の1') + '）' :
        segments.map(({ value, chance }) => value + ' ' + percentage.format(chance)).join(' ／ ');
      get('draw-tier-eligible').textContent = '抽選対象　' + odds;
      get('draw-tier-current-ratio').textContent = '設定比率　' + drawTiers.map((tier, i) => tier + ' ' + tierWeights[i]).join(' ／ ');
      get('draw-tier-excluded').textContent = '抽選対象外　S（ルール）' +
        (empty.length ? ' ／ ' + empty.join('・') + '（キラー未登録）' : '');
    }
    dialog.dataset.phase = phase;
    get('draw-title').textContent = phaseTitles[phase];
    get('draw-person').textContent = person ?
      person.name + '　' + (cursor + 1) + ' / ' + order.length + (phase === 'killer' ? '　当選ティア ' + person.tier : '') :
      phase === 'order' ? '残り ' + remaining.length + '人' : '';
    renderBoard(person, eligible);
    spinButton.hidden = phase === 'done';
    publishButton.hidden = phase !== 'done';
    spinButton.textContent = phase === 'tier' && person.tier ? 'ティアを引き直す' :
      values.length ? '回す' : '候補なしで次へ';
    const fallback = phase === 'killer' && eligible.size && !eligible.has(person.tier);
    get('draw-status').textContent = phase === 'done' ? '全員の抽選が終わりました。' :
      phase === 'tier' && person.tier ? '確定済みティア　' + person.tier :
      fallback ? '当選ティアの候補がないため、近いティア（' + [...eligible].join('・') + '）から抽選します。' :
      phase === 'killer' && !values.length ? '当選ティアと隣のティアに未確定の候補がいません。' : '';
    motion.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
    if (isSetup || phase === 'done') motion.replaceChildren();
    else wheel(segments);
  }

  function commitResult(name, index) {
    if (phase === 'order') {
      order.push(remaining.splice(index, 1)[0]);
      if (!remaining.length) { phase = 'tier'; cursor = 0; }
    } else if (phase === 'tier') {
      order[cursor].tier = name;
      const next = order.findIndex((entry, i) => i > cursor && !entry.tier);
      const firstPending = order.findIndex(entry => !entry.tier);
      if (firstPending !== -1) cursor = next === -1 ? firstPending : next;
    } else {
      order[cursor++].killer = name;
      if (name) used.add(killerKey(name));
      if (cursor === order.length) phase = 'done';
    }
  }

  spinButton.onclick = async () => {
    if (busy || phase === 'setup' || phase === 'done') return;
    const { values, person } = drawState();
    if (phase === 'tier' && person.tier && !confirm(person.name + 'のティアを引き直しますか？')) return;
    const segments = wheelSegments(values);
    const ticket = values.length ? randomIndex(segments.at(-1).upper) : 0;
    const index = segments.findIndex(segment => ticket < segment.upper);
    const name = values[index] || '';
    busy = true;
    tierNavigation.disabled = true;
    backToTiers.hidden = true;
    spinButton.disabled = true;
    resetButton.disabled = true;
    if (name) {
      get('draw-status').textContent = '抽選中…';
      const duration = wheelDurations[phase];
      const disc = motion.querySelector('.draw-wheel');
      const { start: lower, end: upper } = segments[index];
      const degrees = 1440 - (lower + upper) / 2;
      const rotation = 'rotate(' + degrees + 'deg)';
      enableAudio();
      const animation = reducedMotion.matches ? null :
        disc.animate([{ transform: 'rotate(0deg)' }, { transform: rotation }],
          { duration, easing: 'cubic-bezier(.12,.71,.16,1)', fill: 'forwards' });
      const start = performance.now();
      const stopSound = startWheelSound(() => {
        if (animation) return animation.effect.getComputedTiming().progress ?? 0;
        return 1 - (1 - Math.min(1, (performance.now() - start) / duration)) ** 3;
      }, degrees, segments);
      try {
        if (animation) await animation.finished;
        else {
          await new Promise(resolve => setTimeout(resolve, duration));
          disc.style.transform = rotation;
        }
      } finally {
        stopSound();
      }
      playTone(523.25, .16, .16);
      playTone(783.99, .32, .16, .09);
    }
    get('draw-status').textContent = name ? '結果　' + name : '候補なし';
    spinButton.textContent = '次へ';
    spinButton.disabled = false;
    resetButton.disabled = false;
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
    resetButton.disabled = true;
    status.textContent = '公開しています…';
    try {
      await publish(order.map(({ name, tier, killer }, i) =>
        ({ name, tier, killer, drawOrder: String(i + 1) })));
      publishButton.dataset.published = 'true';
      status.textContent = '参加者情報に抽選結果を公開しました。';
    } catch (error) {
      status.textContent = error.message;
      publishButton.disabled = false;
      resetButton.disabled = false;
    }
  };

  function resetDraw() {
    remaining = roster.map(person => ({ ...person }));
    order = [];
    used = new Set();
    phase = 'setup';
    [...weightFields.querySelectorAll('input')].forEach((input, i) => { input.value = tierWeights[i]; });
    cursor = 0;
    busy = false;
    spinButton.disabled = false;
    spinButton.onclick = spin;
    publishButton.disabled = false;
    get('draw-publication-status').textContent = '';
    render();
  }

  resetButton.onclick = () => {
    if (resetButton.disabled || (!busy && !order.length)) return;
    if (confirm('この画面の抽選結果を消して、比率設定に戻りますか？')) resetDraw();
  };

  window.rohStartDraw = (title, submissions, publishResults) => {
    if (started) return;
    publish = publishResults;
    roster = submissions.map(({ image, ...person }) =>
      ({ ...person, imageUrl: image ? URL.createObjectURL(image) : null }));
    resetDraw();
    get('draw-season').textContent = title;
    get('draw-loading').hidden = true;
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
