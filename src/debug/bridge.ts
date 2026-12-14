// Debug-bridge client: answers pwctl commands relayed by the Vite dev server over the
// HMR WebSocket (see tools/vite-plugin-debug-bridge.ts). Dev builds only.

type Exec = (op: string, args: unknown) => Promise<unknown>;

function clientKind(): string {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'phone';
  if (/Android/.test(ua)) return 'phone';
  if (/HeadlessChrome/.test(ua)) return 'headless';
  if (/Chrome/.test(ua)) return 'chrome';
  if (/Safari/.test(ua)) return 'safari';
  return 'browser';
}

export function startBridge(exec: Exec) {
  const hot = import.meta.hot;
  if (!hot) return;
  let id = sessionStorage.getItem('pinwar-client-id');
  if (!id) {
    id = `${clientKind()}-${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem('pinwar-client-id', id);
  }
  const hello = () =>
    hot.send('pinwar:hello', { id, ua: navigator.userAgent, url: location.href, kind: clientKind() });
  hello();
  setInterval(hello, 5000);
  hot.on('vite:ws:connect', hello);

  hot.on('pinwar:cmd', async (msg: { reqId: string; to: string; op: string; args: unknown }) => {
    if (msg.to !== id) return;
    let reply: { reqId: string; ok: boolean; result?: unknown; error?: string };
    try {
      reply = { reqId: msg.reqId, ok: true, result: await exec(msg.op, msg.args) };
    } catch (e) {
      reply = { reqId: msg.reqId, ok: false, error: String((e as Error)?.stack || e) };
    }
    hot.send('pinwar:reply', reply);
  });
}
