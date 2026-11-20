function isWordEditor(url) {
  return url.protocol === 'https:' && (
    url.hostname === 'word.cloud.microsoft' || url.hostname === 'word.office.com'
    || /^word(?:-edit(?:[-.][a-z0-9-]+)*)?\.(?:officeapps(?:-df)?\.live\.com|office\.net)$/.test(url.hostname)
  );
}

function documentModeForUrl(address) {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url?.protocol !== 'https:') return null;
  if (url.hostname === 'docs.google.com' && /^\/document\/(?:u\/\d+\/)?d\/[^/]+\/edit\/?$/.test(url.pathname)) {
    return 'google';
  }
  if (isWordEditor(url)) return 'word';
  if (url.hostname.endsWith('.sharepoint.com') && (
    /^\/:w:\//.test(url.pathname) || /\/(?:Doc|WopiFrame2?)\.aspx$/i.test(url.pathname)
  )) {
    return 'word';
  }
  if (url.hostname === 'onedrive.live.com' && (
    /^\/(?:edit(?:\.aspx)?(?:\/|$)|:w:\/)/i.test(url.pathname)
    || /word|docx/i.test(url.searchParams.get('app') || url.searchParams.get('ithint') || '')
  )) return 'word';
  return null;
}
