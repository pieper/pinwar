// Ring buffer of console output + uncaught errors, readable through pwctl (`logs`)
// from any browser, including iPhone Safari where we have no DevTools attached.

export interface LogEntry {
  t: number; // performance.now() ms
  level: 'log' | 'info' | 'warn' | 'error' | 'debug';
  msg: string;
}

const MAX = 600;
const entries: LogEntry[] = [];
let installed = false;

function fmt(args: unknown[]): string {
  return args
    .map((a) => {
      if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? ''}`;
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(' ');
}

export function pushLog(level: LogEntry['level'], msg: string) {
  entries.push({ t: Math.round(performance.now()), level, msg });
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
}

export function installLogCapture() {
  if (installed) return;
  installed = true;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      pushLog(level, fmt(args));
      orig(...args);
    };
  }
  window.addEventListener('error', (e) => pushLog('error', `uncaught: ${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => pushLog('error', `unhandled rejection: ${fmt([e.reason])}`));
}

export function recentLogs(n = 100): LogEntry[] {
  return entries.slice(-n);
}
