(() => {
  const get = id => document.getElementById(id);
  const dialog = get('roh-draw');
  const motion = get('draw-motion');
  const board = get('draw-board');
  const spinButton = get('draw-spin');
  const publishButton = get('draw-publish');
  const resetButton = get('draw-reset');
  const cancelRedraw = get('draw-cancel-redraw');
  const downloadButton = get('draw-download');
  const draftStatus = get('draw-draft-status');
  let draftKey, lastSavedDraft = null, draftConflict = false;
  const soundButton = get('draw-sound');
  const volumeInput = get('draw-volume');
  const volumeValue = get('draw-volume-value');
  const volumeKey = 'roh-draw-volume';
  let publish, readLatestTiers, roster, redrawIndex = null, started = false;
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
    tier: ['#804764', '#286c9a', '#23675a', '#49366f'],
    killer: ['#352351', '#79457d', '#346783'],
  };
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let phase, remaining, order, tierCursor, killerCursor, used, busy = false;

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

  function startWheelSound(progress, degrees, count) {
    let previous = 0;
    let frame;
    function tick() {
      const sector = Math.floor(progress() * degrees * count / 360);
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

  function canUseKiller(person, name, ownKiller) {
    const key = killerKey(name);
    return (!used.has(key) || key === ownKiller) && !person.tiers.S.some(killer => killerKey(killer) === key);
  }

  function availableKillers(person, ownKiller = '') {
    const startingIndex = tierOrder.indexOf(person.tier);
    const banned = new Set(person.bannedKillers || []);
    const candidates = new Map();
    const tiers = new Set();
    const add = name => {
      const key = killerKey(name);
      if (banned.has(key) || !canUseKiller(person, name, ownKiller)) return false;
      candidates.set(key, name);
      return true;
    };
    for (let distance = 0; distance <= 1; distance++) {
      for (const [index, tier] of tierOrder.entries()) {
        if (tier === 'S' || Math.abs(index - startingIndex) !== distance) continue;
        for (const name of person.tiers[tier]) {
          if (add(name)) tiers.add(tier);
        }
      }
      if (tiers.size) break;
    }
    for (const name of person.extraKillers || []) add(name);
    return { names: [...candidates.values()], tiers };
  }

  const weightOfTier = tier => tierWeights[drawTiers.indexOf(tier)];

  function commonDivisor(a, b) {
    while (b) [a, b] = [b, a % b];
    return a;
  }

  function wheelSegments(values) {
    let slots = values;
    if (phase === 'tier' && values.length) {
      const divisor = values.map(weightOfTier).reduce(commonDivisor);
      const counts = values.map(value => ({ value, count: weightOfTier(value) / divisor }));
      const total = counts.reduce((sum, tier) => sum + tier.count, 0);
      if (total > values.length) {
        slots = new Array(total);
        let position = 0;
        // Fill every other slot first so repeated tiers stay apart whenever possible.
        for (const { value, count } of counts.sort((a, b) => b.count - a.count)) {
          for (let i = 0; i < count; i++) {
            if (position >= total) position = 1;
            slots[position] = value;
            position += 2;
          }
        }
      }
    }
    const step = 360 / slots.length;
    return slots.map((value, index) => ({ value, start: index * step, end: (index + 1) * step }));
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
    const gradient = segments.map(({ start, end, value }, i) => {
      const finalOddSegment = count % 2 === 1 && i === count - 1;
      const color = colors[phase === 'tier' ? drawTiers.indexOf(value) : finalOddSegment ? 2 : i % 2];
      const edge = end - Math.min(.8, (end - start) / 8);
      return color + ' ' + start + 'deg ' + edge + 'deg, #e2effaa6 ' + edge + 'deg ' + end + 'deg';
    });
    disc.style.background = count > 1 ? 'conic-gradient(' + gradient.join(',') + ')' :
      count === 1 ? colors[phase === 'tier' ? drawTiers.indexOf(segments[0].value) : 0] : '#1a2437';
    for (const { start, end, value } of segments) {
      const degrees = (start + end) / 2;
      const angle = degrees * Math.PI / 180;
      const label = document.createElement('span');
      const radial = phase === 'order';
      const distance = radial ? 28.5 : 35;
      label.style.left = (50 + Math.sin(angle) * distance) + '%';
      label.style.top = (50 - Math.cos(angle) * distance) + '%';
      if (radial) {
        const rotation = degrees > 180 ? degrees + 90 : degrees - 90;
        const columns = [...value].reduce((width, char) => width + (/^[ -~]$/.test(char) ? .68 : 1), 0);
        label.style.setProperty('--label-angle', rotation + 'deg');
        label.style.setProperty('--label-size', Math.min(4.5, 33 / Math.max(1, columns), 54 / count) + 'cqi');
      }
      if (phase === 'tier' && count > 72) continue;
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
      for (const entry of order.slice(0, killerCursor)) {
        const row = document.createElement('li');
        row.textContent = entry.name + ' ／ ' + (entry.killer || '候補なし') + (entry.killerManual ? '（手動）' : '');
        confirmedList.append(row);
      }
      get('draw-confirmed-empty').hidden = killerCursor > 0;
    }
    const banGuide = get('draw-ban-guide');
    banGuide.hidden = phase !== 'killer' || !person || publishButton.disabled;
    board.replaceChildren();
    get('draw-board-title').textContent = phase === 'killer' ? (person ? person.name + 'のティア表' : '') :
      phase === 'order' ? '決定した順番' : phase === 'tier' ? 'ティア結果' : '最終結果';
    if (phase === 'killer') {
      if (!person) return;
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
          const key = killerKey(name);
          const taken = used.has(key) && !(redrawIndex !== null && person.killer && killerKey(person.killer) === key);
          const banned = (person.bannedKillers || []).includes(key);
          if (banned) tile.dataset.banned = '';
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
          const inRange = tier !== 'S' && Math.abs(tierOrder.indexOf(tier) - tierOrder.indexOf(person.tier)) <= 1;
          if (!banGuide.hidden && inRange && (!taken || banned)) {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'draw-killer-ban';
            toggle.textContent = banned ? '解除' : 'BAN';
            toggle.setAttribute('aria-label', name + (banned ? 'のBANを解除' : 'をBAN'));
            toggle.onclick = () => {
              if (!canEditKiller()) return;
              const next = new Set(person.bannedKillers || []);
              if (banned) next.delete(key);
              else next.add(key);
              person.bannedKillers = [...next];
              render();
              const replacement = [...board.querySelectorAll('.draw-killer-ban')].find(button =>
                button.getAttribute('aria-label') === name + (banned ? 'をBAN' : 'のBANを解除'));
              replacement?.focus({ preventScroll: true });
            };
            tile.append(toggle);
          }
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
      if (phase === 'tier' && i === tierCursor) item.setAttribute('aria-current', 'true');
      item.textContent = [entry.name, phase === 'order' ? '' : entry.tier || '抽選待ち',
        phase === 'done' ? (entry.killer || '候補なし') + (entry.killerManual ? '（手動）' : '') : ''].filter(Boolean).join(' ／ ');
      list.append(item);
    }
    board.append(list);
  }

  function drawState() {
    const person = phase === 'tier' ? order[tierCursor] : phase === 'killer' ? order[redrawIndex ?? killerCursor] : null;
    if (phase === 'order') return { values: remaining.map(p => p.name), person };
    if (phase === 'tier') return { values: drawTiers.filter(t => person.tiers[t].length), person };
    if (phase === 'killer' && person) {
      const { names, tiers } = availableKillers(person, redrawIndex !== null && person.killer ? killerKey(person.killer) : '');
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
  const allTiersDrawn = () => !remaining.length && order.every(entry => entry.tier);
  const allKillersDrawn = () => allTiersDrawn() && killerCursor === order.length;
  const screenNavigation = get('draw-screens');
  const screenButtons = [...screenNavigation.querySelectorAll('button')];

  function isScreenReady(screen) {
    if (screen === 'tier') return !remaining.length;
    if (screen === 'killer') return allTiersDrawn();
    if (screen === 'done') return allKillersDrawn();
    return screen === 'order';
  }

  function selectScreen(screen) {
    if (phase === 'setup' || busy || updatingTiers || screen === phase) return;
    if (screen !== 'killer') redrawIndex = null;
    phase = screen;
    render();
  }

  for (const button of screenButtons) {
    button.onclick = () => selectScreen(button.dataset.screen);
  }

  function selectTierPerson(index) {
    if (phase !== 'tier' || busy || !order[index]) return;
    tierCursor = index;
    render();
  }

  tierPrevious.onclick = () => selectTierPerson(tierCursor - 1);
  tierNext.onclick = () => selectTierPerson(tierCursor + 1);
  tierPerson.onchange = () => selectTierPerson(Number(tierPerson.value));
  toKillers.onclick = () => { if (isScreenReady('killer')) selectScreen('killer'); };
  backToTiers.onclick = () => selectScreen('tier');

  const manualForm = get('draw-killer-manual');
  const manualFields = get('draw-killer-manual-fields');
  const manualPerson = get('draw-killer-manual-person');
  const manualChoice = get('draw-killer-manual-choice');
  const manualNote = get('draw-killer-manual-note');
  const manualSubmit = manualForm.querySelector('button[type=submit]');
  const redrawButton = get('draw-killer-redraw');
  const tierEditKiller = get('draw-tier-edit-killer');
  const tierEditTarget = get('draw-tier-edit-target');
  const tierRefresh = get('draw-tier-edit-refresh');
  let updatingTiers = false;
  const canEditKiller = () => phase === 'killer' && isScreenReady('killer') && !busy && !updatingTiers && !publishButton.disabled;

  function manualCandidates(entry) {
    return entry ? availableKillers(entry, entry.killer ? killerKey(entry.killer) : '').names : [];
  }

  function updateManualChoices() {
    const index = Number(manualPerson.value);
    const entry = order[index];
    const choices = manualCandidates(entry);
    manualChoice.replaceChildren(new Option('選択してください', ''), ...choices.map(name => new Option(name, name)));
    manualChoice.disabled = !choices.length;
    manualSubmit.disabled = !choices.length || index > killerCursor;
    redrawButton.disabled = index >= killerCursor;
    const listed = tierOrder.flatMap(tier => entry.tiers[tier].map(name => [name, tier]));
    const existing = new Set(listed.map(([name]) => killerKey(name)));
    tierEditKiller.replaceChildren(...listed.map(([name, tier]) => new Option(name + '（' + tier + '）', name)),
      ...window.rohKillers.filter(killer => !existing.has(killerKey(killer.name))).map(killer => new Option(killer.name + '（未登録）', killer.name)));
    tierEditKiller.onchange();
    manualNote.textContent = !choices.length ? '選べる未使用のキラーがいません。' :
      entry.killerNeedsReview ? '修正したティア表で、キラーを引き直すか差し替えてください。' :
      entry.killer ? '現在のキラー　' + entry.killer : '';
  }

  tierEditKiller.onchange = () => {
    const entry = order[Number(manualPerson.value)];
    const key = killerKey(tierEditKiller.value);
    tierEditTarget.value = tierOrder.find(tier => entry.tiers[tier].some(name => killerKey(name) === key)) || '';
  };

  function applyTierEdit(entry, tiers) {
    if (!drawTiers.some(tier => tiers[tier].length)) throw Error('A〜Dのいずれかにキラーを残してください。');
    entry.tiers = tiers;
    entry.imageUrl = null;
    const original = roster.find(person => person.name === entry.name);
    original.tiers = tiers;
    original.imageUrl = null;
    if (entry.killer) entry.killerNeedsReview = !manualCandidates(entry).includes(entry.killer);
    const index = order.indexOf(entry);
    render();
    manualPerson.value = String(index);
    updateManualChoices();
    manualNote.textContent = entry.killerNeedsReview ? 'ティア表を更新しました。キラーの引き直し・差し替えが必要です。' : 'このウィンドウのティア表を更新しました。';
  }

  get('draw-tier-edit-apply').onclick = () => {
    if (!canEditKiller()) return;
    const entry = order[Number(manualPerson.value)];
    const name = tierEditKiller.value;
    const key = killerKey(name);
    const tiers = Object.fromEntries(tierOrder.map(tier => [tier, entry.tiers[tier].filter(killer => killerKey(killer) !== key)]));
    if (tierEditTarget.value) tiers[tierEditTarget.value].push(name);
    try { applyTierEdit(entry, tiers); } catch (error) { manualNote.textContent = error.message; }
  };

  tierRefresh.onclick = async () => {
    if (!canEditKiller() || !readLatestTiers) return;
    const entry = order[Number(manualPerson.value)];
    updatingTiers = true;
    manualFields.disabled = true;
    resetButton.disabled = true;
    manualNote.textContent = '提出内容を読み込んでいます…';
    try {
      const tiers = await readLatestTiers(entry.name);
      if (phase === 'killer') applyTierEdit(entry, tiers);
    } catch (error) {
      manualNote.textContent = error.message;
    } finally {
      updatingTiers = false;
      manualFields.disabled = !canEditKiller();
      resetButton.disabled = false;
    }
  };

  redrawButton.onclick = () => {
    if (!canEditKiller()) return;
    const index = Number(manualPerson.value);
    if (!order[index] || index >= killerCursor) return;
    redrawIndex = index;
    render();
    if (!spinButton.disabled) spinButton.focus();
    else candidateAddChoice.focus();
  };
  cancelRedraw.onclick = () => {
    if (busy) return;
    redrawIndex = null;
    render();
  };

  manualPerson.onchange = updateManualChoices;
  manualForm.onsubmit = event => {
    event.preventDefault();
    if (!canEditKiller()) return;
    const index = Number(manualPerson.value);
    const entry = order[index];
    const name = manualChoice.value;
    if (index > killerCursor || !manualCandidates(entry).includes(name) || entry.killer === name) return;
    if (!confirm(entry.name + 'のキラーを「' + name + '」で手動確定しますか？')) return;
    entry.killerManual = true;
    entry.killerNeedsReview = false;
    if (index === killerCursor) {
      commitResult(name);
    } else {
      if (entry.killer) used.delete(killerKey(entry.killer));
      entry.killer = name;
      used.add(killerKey(name));
    }
    render();
  };

  function showDraftStatus(message) {
    draftStatus.textContent = message;
    draftStatus.hidden = !message;
  }

  function saveDraft() {
    if (!started || !draftKey || busy || publishButton.dataset.published || draftConflict) return;
    const entries = [...order, ...remaining].map(({ imageUrl, ...entry }) => entry);
    const draft = JSON.stringify({ version: 1, entries, orderSize: order.length, phase, tierCursor, killerCursor, tierWeights });
    try {
      if (localStorage.getItem(draftKey) !== lastSavedDraft) {
        draftConflict = true;
        showDraftStatus('別の画面で保存内容が変わりました。この画面では結果メモを保存できます。');
        return;
      }
      if (phase === 'setup') {
        localStorage.removeItem(draftKey);
        lastSavedDraft = null;
      } else if (draft !== lastSavedDraft) {
        localStorage.setItem(draftKey, draft);
        lastSavedDraft = draft;
      }
    } catch {
      showDraftStatus('このブラウザに途中経過を保存できません。結果メモを保存してください。');
    }
  }

  function restoreDraft() {
    if (!draftKey) return;
    try {
      lastSavedDraft = localStorage.getItem(draftKey);
      if (!lastSavedDraft) return;
      const draft = JSON.parse(lastSavedDraft);
      const current = new Map(roster.map(entry => [entry.name, entry]));
      const names = draft.entries.map(entry => entry.name);
      if (draft.version !== 1 || names.length !== current.size || new Set(names).size !== names.length ||
          !names.every(name => current.has(name))) {
        draftConflict = true;
        resetButton.hidden = false;
        showDraftStatus('保存時と参加者名簿が異なるため、自動再開できません。');
        return;
      }
      if (!['order', 'tier', 'killer', 'done'].includes(draft.phase) ||
          !Number.isInteger(draft.orderSize) || draft.orderSize < 0 || draft.orderSize > names.length ||
          !Number.isInteger(draft.tierCursor) || draft.tierCursor < 0 || draft.tierCursor >= names.length ||
          !Number.isInteger(draft.killerCursor) || draft.killerCursor < 0 || draft.killerCursor > draft.orderSize ||
          !Array.isArray(draft.tierWeights) || draft.tierWeights.length !== 4 ||
          !draft.tierWeights.every(weight => Number.isInteger(weight) && weight >= 1 && weight <= 100) ||
          !draft.entries.every(entry => tierOrder.every(tier => Array.isArray(entry.tiers?.[tier])))) {
        throw Error('Invalid draft');
      }
      const restored = draft.entries.map(entry => ({
        ...entry,
        imageUrl: JSON.stringify(entry.tiers) === JSON.stringify(current.get(entry.name).tiers) ? current.get(entry.name).imageUrl : null,
      }));
      order = restored.slice(0, draft.orderSize);
      remaining = restored.slice(draft.orderSize);
      roster = restored.map(({ tier, killer, killerManual, killerNeedsReview, bannedKillers, extraKillers, ...entry }) => entry);
      phase = draft.phase;
      tierWeights = draft.tierWeights;
      tierCursor = draft.tierCursor;
      killerCursor = draft.killerCursor;
      used = new Set(order.slice(0, killerCursor).filter(entry => entry.killer).map(entry => killerKey(entry.killer)));
      render();
      showDraftStatus('このブラウザに保存した抽選の続きから再開しました。');
    } catch {
      draftConflict = true;
      resetDraw();
      showDraftStatus('保存済みの途中経過を読み込めませんでした。');
    }
  }

  downloadButton.onclick = () => {
    const heading = 'ROH ' + get('draw-season').textContent + ' 抽選結果';
    const rows = order.map(({ name, tier, killer }, i) => [i + 1, name, tier || '抽選待ち',
      i < killerCursor ? killer || '候補なし' : '抽選待ち'].join(' ／ '));
    const blob = new Blob([[heading, ...rows].join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = heading + '.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const candidateEdit = get('draw-candidate-edit');
  const candidateAddChoice = get('draw-candidate-add-choice');
  const candidateRemoveChoice = get('draw-candidate-remove-choice');
  const candidateAdd = get('draw-candidate-add');
  const candidateRemove = get('draw-candidate-remove');

  function extraOptions(person, values) {
    const own = redrawIndex !== null && person.killer ? killerKey(person.killer) : '';
    const visible = new Set(values.map(killerKey));
    const catalog = [...new Set([...drawTiers.flatMap(tier => person.tiers[tier]), ...window.rohKillers.map(killer => killer.name)])];
    const keys = new Set();
    return catalog.filter(name => {
      const key = killerKey(name);
      if (visible.has(key) || keys.has(key) || !canUseKiller(person, name, own)) return false;
      keys.add(key);
      return true;
    }).sort((a, b) => a.localeCompare(b, 'ja'));
  }

  function updateCandidateControls(person, values) {
    candidateEdit.hidden = phase !== 'killer' || !person || publishButton.disabled;
    if (candidateEdit.hidden) return;
    const options = extraOptions(person, values);
    candidateAddChoice.replaceChildren(new Option('キラーを選択', ''), ...options.map(name => new Option(name)));
    candidateRemoveChoice.replaceChildren(new Option('キラーを選択', ''), ...values.map(name => new Option(name)));
    candidateAddChoice.disabled = busy || !options.length;
    candidateRemoveChoice.disabled = busy || !values.length;
    candidateAdd.disabled = true;
    candidateRemove.disabled = true;
  }

  candidateAddChoice.onchange = () => { candidateAdd.disabled = !candidateAddChoice.value; };
  candidateRemoveChoice.onchange = () => { candidateRemove.disabled = !candidateRemoveChoice.value; };

  candidateAdd.onclick = () => {
    if (!canEditKiller()) return;
    const { person, values } = drawState();
    const name = candidateAddChoice.value;
    if (!person || !extraOptions(person, values).includes(name)) return;
    const key = killerKey(name);
    person.bannedKillers = (person.bannedKillers || []).filter(banned => banned !== key);
    person.extraKillers = [...(person.extraKillers || []).filter(extra => killerKey(extra) !== key), name];
    render();
    candidateAddChoice.focus();
  };

  candidateRemove.onclick = () => {
    if (!canEditKiller()) return;
    const { person, values } = drawState();
    const name = candidateRemoveChoice.value;
    if (!person || !values.includes(name)) return;
    const key = killerKey(name);
    person.extraKillers = (person.extraKillers || []).filter(extra => killerKey(extra) !== key);
    person.bannedKillers = [...new Set([...(person.bannedKillers || []), key])];
    render();
    candidateRemoveChoice.focus();
  };

  function render() {
    const isSetup = phase === 'setup';
    const ready = isScreenReady(phase);
    const { person, values, eligible } = ready ? drawState() : { values: [], person: null };
    const segments = wheelSegments(values);
    updateCandidateControls(person, values);
    manualForm.hidden = phase !== 'killer' || !ready || publishButton.disabled || redrawIndex !== null;
    manualFields.disabled = !canEditKiller();
    if (!manualForm.hidden) {
      manualPerson.replaceChildren(...order.map((entry, i) =>
        new Option(entry.name + (i === killerCursor ? '（抽選中）' : ''), i)));
      manualPerson.value = String(redrawIndex ?? Math.min(killerCursor, order.length - 1));
      updateManualChoices();
    }
    const stageComplete = phase === 'order' && !remaining.length || phase === 'killer' && allKillersDrawn() && redrawIndex === null;
    const tierReadOnly = phase === 'tier' && killerCursor > 0;
    screenNavigation.hidden = isSetup;
    for (const button of screenButtons) {
      button.disabled = busy;
      if (button.dataset.screen === phase) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    tierSettings.hidden = !isSetup;
    motion.closest('.draw-stage').hidden = isSetup;
    get('draw-board-title').hidden = !ready;
    board.hidden = !ready;
    resetButton.hidden = isSetup && !draftConflict;
    const tierOdds = get('draw-tier-odds');
    tierOdds.hidden = phase !== 'tier' || !ready;
    tierNavigation.hidden = phase !== 'tier' || !ready;
    tierNavigation.disabled = busy;
    backToTiers.hidden = phase !== 'killer' || !ready || busy;
    if (phase === 'tier' && ready) {
      tierPerson.replaceChildren(...order.map((entry, i) =>
        new Option((i + 1) + '. ' + entry.name + ' ／ ' + (entry.tier || '抽選待ち'), i)));
      tierPerson.value = String(tierCursor);
      tierPrevious.disabled = tierCursor === 0;
      tierNext.disabled = tierCursor === order.length - 1;
      toKillers.disabled = !allTiersDrawn();
      const empty = drawTiers.filter(tier => !values.includes(tier));
      const weights = values.map(weightOfTier);
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      const equal = weights.every(weight => weight === weights[0]);
      const odds = equal ? values.join('・') + '（' + (values.length === 1 ? '100%' : '各 ' + values.length + '分の1') + '）' :
        values.map((value, i) => value + ' ' + percentage.format(weights[i] / total)).join(' ／ ');
      get('draw-tier-eligible').textContent = '抽選対象　' + odds;
      get('draw-tier-current-ratio').textContent = '設定比率　' + drawTiers.map((tier, i) => tier + ' ' + tierWeights[i]).join(' ／ ');
      get('draw-tier-excluded').textContent = '抽選対象外　S（ルール）' +
        (empty.length ? ' ／ ' + empty.join('・') + '（キラー未登録）' : '');
    }
    dialog.dataset.phase = phase;
    get('draw-title').textContent = phase === 'killer' && redrawIndex !== null ? 'キラー引き直し' : phaseTitles[phase];
    const currentIndex = phase === 'tier' ? tierCursor : redrawIndex ?? killerCursor;
    get('draw-person').textContent = person ?
      person.name + '　' + (currentIndex + 1) + ' / ' + order.length + (phase === 'killer' ? '　当選ティア ' + person.tier : '') :
      phase === 'order' ? '残り ' + remaining.length + '人' : '';
    if (ready) renderBoard(person, eligible);
    else {
      get('draw-confirmed').hidden = true;
      get('draw-ban-guide').hidden = true;
    }
    cancelRedraw.hidden = phase !== 'killer' || redrawIndex === null;
    spinButton.hidden = !ready || phase === 'done' || stageComplete || tierReadOnly;
    publishButton.hidden = phase !== 'done' || !ready;
    downloadButton.hidden = phase !== 'done' || !order.length;
    spinButton.disabled = phase === 'killer' && redrawIndex !== null && !values.length;
    spinButton.textContent = phase === 'tier' && person?.tier ? 'ティアを引き直す' :
      phase === 'killer' && redrawIndex !== null ? '引き直しを回す' :
      values.length ? '回す' : '候補なしで次へ';
    const fallback = phase === 'killer' && person && eligible.size && !eligible.has(person.tier);
    const waiting = { tier: '参加順を全員分確定すると、ティアを回せます。', killer: 'ティアを全員分確定すると、キラーを回せます。', done: 'キラー抽選が終わると、結果を確認できます。' };
    get('draw-status').textContent = !ready ? waiting[phase] || '' :
      phase === 'done' ? '全員の抽選が終わりました。' :
      phase === 'killer' && redrawIndex !== null ?
        (values.length ? '現在の結果　' + (person.killer || '候補なし') + '。回して「次へ」を押すと更新されます。' :
          '引き直し候補がありません。右側で候補を追加してください。') :
      stageComplete ? (phase === 'order' ? '参加順が確定しました。' : 'キラー抽選は終了しました。') :
      phase === 'tier' && person.tier ? '確定済みティア　' + person.tier :
      fallback ? '当選ティアの候補がないため、近いティア（' + [...eligible].join('・') + '）から抽選します。' :
      phase === 'killer' && !values.length ? '当選ティアと隣のティアに未確定の候補がいません。' : '';
    motion.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
    if (isSetup || phase === 'done' || stageComplete) motion.replaceChildren();
    else wheel(segments);
    saveDraft();
  }

  function commitResult(name, index) {
    if (phase === 'order') {
      order.push(remaining.splice(index, 1)[0]);
      if (!remaining.length) phase = 'tier';
    } else if (phase === 'tier') {
      order[tierCursor].tier = name;
      const next = order.findIndex((entry, i) => i > tierCursor && !entry.tier);
      const firstPending = order.findIndex(entry => !entry.tier);
      if (firstPending !== -1) tierCursor = next === -1 ? firstPending : next;
    } else {
      order[killerCursor++].killer = name;
      if (name) used.add(killerKey(name));
      if (killerCursor === order.length) phase = 'done';
    }
  }

  spinButton.onclick = async () => {
    if (busy || updatingTiers || spinButton.hidden || phase === 'setup') return;
    const { values, person } = drawState();
    if (redrawIndex !== null && phase === 'killer' && !values.length) return;
    if (phase === 'tier' && person.tier && !confirm(person.name + 'のティアを引き直しますか？')) return;
    const segments = wheelSegments(values);
    const index = segments.length ? randomIndex(segments.length) : 0;
    const name = segments[index]?.value || '';
    busy = true;
    updateCandidateControls(person, values);
    manualFields.disabled = true;
    cancelRedraw.hidden = true;
    for (const button of board.querySelectorAll('.draw-killer-ban')) button.disabled = true;
    for (const button of screenButtons) button.disabled = true;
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
      }, degrees, segments.length);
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
      if (redrawIndex !== null) {
        const entry = order[redrawIndex];
        if (entry.killer) used.delete(killerKey(entry.killer));
        entry.killer = name;
        entry.killerManual = false;
        entry.killerNeedsReview = false;
        if (name) used.add(killerKey(name));
        redrawIndex = null;
      } else {
        commitResult(name, index);
      }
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
    if (phase !== 'done' || !isScreenReady('done')) return;
    saveDraft();
    if (draftConflict) return;
    if (!confirm('このシーズンの参加者情報に、全員の抽選結果を公開しますか？')) return;
    const status = get('draw-publication-status');
    const unresolved = order.filter(entry => entry.killerNeedsReview).map(entry => entry.name);
    if (unresolved.length) {
      status.textContent = 'キラーの修正が必要です。 ' + unresolved.join('、');
      return;
    }
    publishButton.disabled = true;
    resetButton.disabled = true;
    status.textContent = '公開しています…';
    try {
      await publish(order.map(({ name, tier, killer }, i) =>
        ({ name, tier, killer, drawOrder: String(i + 1) })));
      publishButton.dataset.published = 'true';
      try {
        if (draftKey && localStorage.getItem(draftKey) === lastSavedDraft) localStorage.removeItem(draftKey);
      } catch {}
      showDraftStatus('');
      status.textContent = '参加者情報に抽選結果を公開しました。';
    } catch (error) {
      const message = error.message || '公開処理に失敗しました。';
      status.textContent = /shutting down|Failed to fetch|Load failed/i.test(message) || !window.opener || window.opener.closed
        ? '公開接続が切れました。管理画面から同じシーズンのルーレットを開き直すと、保存した結果から再試行できます。'
        : message;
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
    tierCursor = 0;
    killerCursor = 0;
    redrawIndex = null;
    busy = false;
    spinButton.disabled = false;
    spinButton.onclick = spin;
    publishButton.disabled = false;
    get('draw-publication-status').textContent = '';
    render();
  }

  resetButton.onclick = () => {
    if (resetButton.disabled || (phase === 'setup' && !draftConflict)) return;
    if (!confirm('この画面の抽選結果を消して、比率設定に戻りますか？')) return;
    if (draftConflict) {
      try {
        if (localStorage.getItem(draftKey) !== lastSavedDraft) return;
        localStorage.removeItem(draftKey);
        lastSavedDraft = null;
        draftConflict = false;
      } catch {
        return;
      }
    }
    showDraftStatus('');
    resetDraw();
  };

  window.rohStartDraw = (title, submissions, publishResults, loadTierCard, seasonId) => {
    if (started) return;
    publish = publishResults;
    readLatestTiers = loadTierCard;
    roster = submissions.map(({ image, ...person }) =>
      ({ ...person, imageUrl: image ? URL.createObjectURL(image) : null }));
    resetDraw();
    draftKey = seasonId && 'roh-draw-progress-v1:' + seasonId;
    get('draw-season').textContent = title;
    restoreDraft();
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
