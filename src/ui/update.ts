// Which build is running, and whether a newer one is deployed.
//
// A Home Screen web app has no reload button, and iOS resumes it where it left off rather than loading
// it again, so the game checks for itself: the deploy writes version.json next to the page, and the
// game compares it with the build it was compiled as, at launch and whenever it returns to the
// foreground.

declare const __BUILD__: { id: string; at: string };
export const BUILD = __BUILD__;

const TRIED = 'pinwar-update-tried';

/** The build id the server is handing out now, or null when it can't be read (offline, dev server). */
export async function deployedBuild(): Promise<string | null> {
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return null;
    const v = await r.json();
    return typeof v?.id === 'string' ? v.id : null;
  } catch {
    return null;
  }
}

/** Calls `found(id)` when the deployed build differs from this one: now, and on each return to the foreground. */
export function watchForUpdates(found: (id: string) => void) {
  if (!import.meta.env.PROD) return;
  const check = async () => {
    const id = await deployedBuild();
    if (id && id !== BUILD.id) found(id);
  };
  void check();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void check(); });
}

/**
 * Load the page again under a URL no cache has seen, so the browser has to fetch the current page.
 * With an `id`, at most once per session for that id: if the server still sends the old build (a
 * deploy that hasn't reached every cache yet) this returns false instead of reloading in a loop.
 */
export function reloadFresh(id?: string): boolean {
  if (id) {
    try {
      if (sessionStorage.getItem(TRIED) === id) return false;
      sessionStorage.setItem(TRIED, id);
    } catch { /* storage blocked: reload anyway */ }
  }
  const u = new URL(location.href);
  u.searchParams.set('v', id ?? Date.now().toString(36));
  location.replace(u.href);
  return true;
}
