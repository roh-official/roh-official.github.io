window.rohDrawLegacy = (() => {
  const get = id => document.getElementById(id);
  const dialog = get('draw-legacy-dialog');
  const form = get('draw-legacy-form');
  const season = get('roster-season');
  const people = get('draw-legacy-person');
  const file = get('draw-legacy-file');
  const cards = get('draw-legacy-killers');
  const status = get('draw-legacy-status');
  const preview = get('draw-legacy-preview');
  const tiers = ['S', 'A', 'B', 'C', 'D'];
  let seasonId, records, image, previewUrl, editingName, modified = false, busy = false;

  async function useStore(mode, action) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('roh-submitted-tier-images', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('seasons');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('seasons', mode);
        const request = action(transaction.objectStore('seasons'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error || request.error);
        transaction.onerror = () => reject(transaction.error || request.error);
      });
    } finally {
      db.close();
    }
  }
  const read = async id => new Map(await useStore('readonly', store => store.get(id)));

  function showImage() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = image ? URL.createObjectURL(image) : null;
    preview.replaceChildren();
    if (previewUrl) {
      const img = document.createElement('img');
      img.src = previewUrl;
      img.alt = '提出されたティア表';
      preview.append(img);
    }
  }

  function showPerson() {
    editingName = people.value;
    const record = records.get(editingName);
    image = record?.image || null;
    file.value = '';
    showImage();
    for (const choice of cards.querySelectorAll('select')) {
      choice.value = tiers.find(tier => record?.tiers[tier]?.includes(choice.dataset.killer)) || '';
    }
    status.textContent = record ? 'このブラウザーに保存済みです。' : '';
    modified = false;
  }

  get('draw-legacy-open').onclick = async event => {
    seasonId = season.value;
    if (!seasonId) return;
    const button = event.currentTarget;
    button.disabled = true;
    const output = get('tier-submission-list');
    try {
      const { submissions } = await rohAdmin.request('list_submitted_tiers', { season_id: seasonId });
      if (season.value !== seasonId) return;
      const pending = submissions.filter(person => !person.submitted);
      if (!pending.length) throw Error('全員分がサイトで提出済みです。「配信用ルーレットを開く」を使ってください。');
      if (new Set(submissions.map(person => person.name)).size !== submissions.length) {
        throw Error('運営名簿に同じ表示名があるため、名前を区別してください。');
      }
      records = await read(seasonId);
      if (season.value !== seasonId) return;
      people.replaceChildren(...pending.map(person => new Option(person.name, person.name)));
      if (!cards.childElementCount) {
        for (const killer of window.rohKillers) {
          const label = document.createElement('label');
          const img = document.createElement('img');
          img.src = killer.image;
          img.loading = 'lazy';
          img.alt = '';
          const name = document.createElement('span');
          name.textContent = killer.name;
          const select = document.createElement('select');
          select.dataset.killer = killer.name;
          select.setAttribute('aria-label', killer.name + 'のティア');
          select.replaceChildren(new Option('対象外', ''), ...tiers.map(tier => new Option(tier, tier)));
          select.onchange = () => { modified = true; status.textContent = '未保存の変更があります。'; };
          label.append(img, name, select);
          cards.append(label);
        }
      }
      showPerson();
      dialog.showModal();
    } catch (error) {
      output.textContent = error.message || '画像で準備する画面を開けませんでした。';
    } finally {
      button.disabled = false;
    }
  };
  people.onchange = () => {
    if (modified && !confirm('変更を破棄して参加者を切り替えますか？')) {
      people.value = editingName;
      return;
    }
    showPerson();
  };
  file.onchange = () => {
    const selected = file.files[0];
    if (!selected) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(selected.type) || selected.size > 12 * 1024 * 1024) {
      status.textContent = '12MB以下のPNG・JPEG・WebP・GIFを選んでください。';
      file.value = '';
      return;
    }
    image = selected;
    modified = true;
    showImage();
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(tiers.map(tier => [tier, []]));
    for (const select of cards.querySelectorAll('select')) if (select.value) data[select.value].push(select.dataset.killer);
    if (!image || !tiers.slice(1).some(tier => data[tier].length)) {
      status.textContent = '提出画像を選び、A〜Dのどれかにキラーを入れてください。';
      return;
    }
    busy = true;
    const controls = [...form.elements];
    controls.forEach(el => { el.disabled = true; });
    try {
      await useStore('readwrite', store => {
        const request = store.get(seasonId);
        request.onsuccess = () => {
          const updated = new Map(request.result).set(editingName, { tiers: data, image });
          store.put([...updated], seasonId);
        };
        return request;
      });
      records.set(editingName, { tiers: data, image });
      modified = false;
      status.textContent = editingName + 'のティア表を保存しました。';
    } catch {
      status.textContent = '保存できませんでした。ブラウザーの空き容量を確認してください。';
    } finally {
      controls.forEach(el => { el.disabled = false; });
      busy = false;
    }
  };

  function close() {
    if (busy || (modified && !confirm('未保存の変更を破棄して閉じますか？'))) return;
    dialog.close();
    image = null;
    showImage();
  }
  get('draw-legacy-close').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };

  return {
    async merge(id, submissions) {
      if (submissions.every(person => person.submitted)) return submissions;
      const saved = await read(id);
      return submissions.map(person => {
        const card = saved.get(person.name);
        return person.submitted || !card ? person : { ...person, ...card, submitted: true };
      });
    },
  };
})();
