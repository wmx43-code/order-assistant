// Keep the native caption buttons and their OS behavior, including Windows Snap.
export function captionColors(dark) {
  return dark
    ? { color: '#171717', symbolColor: '#f0f0f0' }
    : { color: '#fafafa', symbolColor: '#212121' };
}

export function windowChrome(platform) {
  if (platform === 'win32') {
    return { titleBarStyle: 'hidden', titleBarOverlay: { ...captionColors(false), height: 32 } };
  }
  if (platform === 'darwin') {
    return { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 9 } };
  }
  return {};
}
