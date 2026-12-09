(() => {
  const url = 'https://nasgfwkdqyvorynyayoh.supabase.co';
  const key = 'sb_publishable_bve9lOn2WobCdltWvtrXtw_UbqjK-Ml';
  const sections = ['discord', 'x', 'news', 'events', 'staff', 'members', 'coaches',
    'joinForm', 'coachForm', 'requestForm', 'contactForm', 'season', 'archive'];
  async function read() {
    const response = await fetch(url + '/rest/v1/roh_site_sections?select=section_key,payload,revision', {
      headers: { apikey: key }, cache: 'no-store', signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw Error('Supabaseから公開データを取得できません。');
    const rows = new Map((await response.json()).map(row => [row.section_key, row]));
    if (sections.some(section => !rows.has(section))) throw Error('公開データに不足があります。');
    return {
      data: Object.fromEntries(sections.map(section => [section, rows.get(section).payload])),
      revisions: Object.fromEntries(sections.map(section => [section, rows.get(section).revision])),
    };
  }
  window.rohStore = { url, key, read };
})();
