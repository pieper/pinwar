// PinWar bootstrap: WebGPU init, game, debug surface.
import { initGpu } from './gpu/device';
import { installDebug } from './debug/api';
import { audio } from './audio/engine';
import { sfx } from './audio/sfx';
import { music, type MusicMode } from './audio/music';
import { Game } from './game';
import { loadScenario } from './debug/scenarios';

const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');

function fatal(msg: string) {
  const el = document.getElementById('fatal')!;
  el.hidden = false;
  el.textContent = msg;
}

async function boot() {
  const canvas = document.getElementById('gpu') as HTMLCanvasElement;
  let gpu;
  try {
    gpu = await initGpu(canvas);
  } catch (e) {
    fatal(String((e as Error).message || e));
    throw e;
  }
  gpu.device.lost.then((info) => fatal(`WebGPU device lost (${info.reason}): ${info.message}`));
  gpu.device.addEventListener('uncapturederror', (ev) => console.error('[webgpu]', (ev as GPUUncapturedErrorEvent).error.message));

  // ?impacts=legacy brings back the prototype's oscillator impacts (A/B against the modal tiles)
  if (params.get('impacts') === 'legacy') sfx.impactModel = 'legacy';
  // ?music=synth: the prototype's synthesized score; ?music=off: no music bed
  const mm = params.get('music');
  if (mm === 'synth' || mm === 'off') music.mode = mm as MusicMode;
  void music.load();
  const seed = params.has('seed') ? Number(params.get('seed')) >>> 0 : (Math.random() * 2 ** 32) >>> 0;
  const game = new Game(gpu, document.getElementById('hud')!, seed);
  if (params.get('scenario')) loadScenario(game.sim, params.get('scenario')!, seed);
  game.keepAliveHidden = DEBUG;
  game.start();

  if (DEBUG) {
    installDebug(game.debugHooks(), { game, sim: game.sim, gpu, sfx, music });
    // The debug Chrome is launched with an autoplay policy that allows audio without a gesture.
    if (params.get('audio') !== '0') (game as any).ensureAudio();
  }
  void audio;
}

boot();
