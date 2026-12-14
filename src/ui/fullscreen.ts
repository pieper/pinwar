// Full-screen toggle. Desktop browsers, Android and iPad use the Fullscreen API. iPhone Safari has no
// element fullscreen, so there the button explains the Home Screen route (the page is web-app
// capable, so a Home Screen launch fills the screen); when already launched that way it hides.

type FsDoc = Document & { webkitFullscreenElement?: Element; webkitFullscreenEnabled?: boolean; webkitExitFullscreen?: () => Promise<void> };
type FsEl = HTMLElement & { webkitRequestFullscreen?: (opts?: unknown) => Promise<void> };

const doc = document as FsDoc;

export function standalone(): boolean {
  return matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as any).standalone === true;
}

export function fullscreenSupported(): boolean {
  return !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

export function isFullscreen(): boolean {
  return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
}

/** Toggle full screen. Returns false when the browser can't do it (iPhone Safari). */
export async function toggleFullscreen(): Promise<boolean> {
  if (!fullscreenSupported()) return false;
  try {
    if (isFullscreen()) {
      await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
    } else {
      const el = document.documentElement as FsEl;
      await (el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen?.());
    }
  } catch (e) {
    console.warn('[pinwar] fullscreen refused', e);
  }
  return true;
}

export function onFullscreenChange(fn: (on: boolean) => void) {
  const h = () => fn(isFullscreen());
  document.addEventListener('fullscreenchange', h);
  document.addEventListener('webkitfullscreenchange', h);
}

export function isAppleMobile(): boolean {
  return /iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 && !fullscreenSupported());
}
