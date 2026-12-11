// Only collapse URL differences known to identify the same resource on these sites.
export function pageKey(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol === 'https:' && !u.port && !u.username && !u.password) {
    if (['etsy.com', 'www.etsy.com'].includes(u.hostname)) {
      const listing = u.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)(?:\/|$)/i);
      if (listing) return `etsy:listing:${listing[1]}`;
    }
    if (u.hostname === 'www.canva.com') {
      const editor = u.pathname.match(/^\/design\/([\w-]+)\/(?:[\w-]+\/)?edit\/?$/);
      if (editor) return `canva:edit:${editor[1]}`;
      if (u.pathname === '/design/editor/shell' && u.searchParams.get('mode') === 'edit' && !u.searchParams.has('create')) {
        const id = u.searchParams.get('designId');
        if (id && /^[\w-]+$/.test(id)) return `canva:edit:${id}`;
      }
      if (/^\/(?:(?:your-)?projects\/?)?$/.test(u.pathname) && [...u.searchParams.keys()].every(k => k.startsWith('utm_'))) return 'canva:projects';
    }
  }
  return u.href;
}

export function matchingTab(tabs, url) {
  const key = pageKey(url);
  return key && (tabs.find(t => t.url === url) || tabs.find(t => pageKey(t.url) === key));
}
