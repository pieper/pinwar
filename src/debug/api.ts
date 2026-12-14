// window.pinwar — the in-page debug surface. Reached by pwctl through CDP (Mac Chrome) or the
// debug bridge (any browser). All game-level ops go through __exec so both channels behave alike.

import { installLogCapture, recentLogs } from './logs';
import { startBridge } from './bridge';
import { audio } from '../audio/engine';

export interface CaptureResult { dataUrl: string; width: number; height: number }

export interface DebugHooks {
  state(): unknown;
  capture(scale: number): Promise<CaptureResult>;
  perf(): unknown;
  scenario?(name: string, seed?: number): unknown;
  aim?(deg: number): unknown;
  fire?(): unknown;
  waitTurn?(timeoutMs: number): Promise<unknown>;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...a: string[]) => (...x: unknown[]) => Promise<unknown>;

/** Make arbitrary values JSON-safe (Maps, Sets, typed arrays, cycles, functions). */
export function jsonSafe(x: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (x === null || x === undefined) return x ?? null;
  const t = typeof x;
  if (t === 'number') return Number.isFinite(x as number) ? x : String(x);
  if (t === 'string' || t === 'boolean') return x;
  if (t === 'bigint') return String(x);
  if (t === 'function') return `[function ${(x as Function).name}]`;
  if (t !== 'object') return String(x);
  const o = x as object;
  if (seen.has(o)) return '[cycle]';
  if (depth > 8) return '[depth]';
  seen.add(o);
  if (ArrayBuffer.isView(o)) return Array.from(o as unknown as ArrayLike<number>).slice(0, 4096);
  if (o instanceof Map) return Object.fromEntries([...o].map(([k, v]) => [String(k), jsonSafe(v, depth + 1, seen)]));
  if (o instanceof Set) return [...o].map((v) => jsonSafe(v, depth + 1, seen));
  if (Array.isArray(o)) return o.map((v) => jsonSafe(v, depth + 1, seen));
  if (typeof Node !== 'undefined' && o instanceof Node) return `[${o.nodeName}]`;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = jsonSafe(v, depth + 1, seen);
  return out;
}

export function installDebug(hooks: DebugHooks, extras: Record<string, unknown> = {}) {
  installLogCapture();
  const pinwar: any = { ...extras, audio, hooks, logs: recentLogs };

  const evalCode = async (code: string) => {
    let fn: (...x: unknown[]) => Promise<unknown>;
    try { fn = new AsyncFunction('pinwar', `return (${code}\n);`); }
    catch { fn = new AsyncFunction('pinwar', code); }
    return fn(pinwar);
  };

  pinwar.__exec = async (op: string, args: any) => {
    args = args ?? {};
    switch (op) {
      case 'ping': return { pong: true, t: performance.now(), ua: navigator.userAgent };
      case 'eval': return jsonSafe(await evalCode(String(args.code)));
      case 'state': return jsonSafe(hooks.state());
      case 'capture': return hooks.capture(Number(args.scale) || 1);
      case 'perf': return jsonSafe(hooks.perf());
      case 'logs': return recentLogs(Number(args.n) || 100);
      case 'scenario':
        if (!hooks.scenario) throw new Error('scenarios not available');
        return jsonSafe(hooks.scenario(String(args.name), args.seed));
      case 'aim':
        if (!hooks.aim) throw new Error('aim not available');
        return jsonSafe(hooks.aim(Number(args.deg)));
      case 'fire':
        if (!hooks.fire) throw new Error('fire not available');
        return jsonSafe(hooks.fire());
      case 'waitTurn':
        if (!hooks.waitTurn) throw new Error('waitTurn not available');
        return jsonSafe(await hooks.waitTurn(Number(args.timeoutMs) || 60000));
      case 'audio': {
        const during = args.during ? () => evalCode(String(args.during)) : undefined;
        return audio.record(Number(args.seconds) || 3, during);
      }
      default: throw new Error(`unknown op '${op}'`);
    }
  };

  (window as any).pinwar = pinwar;
  startBridge(pinwar.__exec);
  console.info('[pinwar] debug API installed');
  return pinwar;
}
