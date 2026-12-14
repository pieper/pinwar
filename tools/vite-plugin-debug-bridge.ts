// PinWar debug bridge (dev server only).
//
// Lets tools/pwctl.mjs talk to ANY browser running the game in ?debug=1 mode —
// including iPhone Safari over the LAN — by relaying commands through Vite's
// existing HMR WebSocket:
//
//   pwctl  --HTTP POST /__pinwar/cmd-->  vite dev server  --ws 'pinwar:cmd'-->  page
//   pwctl  <------- HTTP response ----  vite dev server  <-ws 'pinwar:reply'--  page
//
// Every HTTP request must carry the per-session token written to .pinwar-debug.json,
// so other machines on the LAN cannot drive the page.

import type { Plugin } from 'vite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface BridgeClient {
  id: string;
  ua: string;
  url: string;
  kind: string;
  firstSeen: number;
  lastSeen: number;
  // vite's WebSocketClient
  ws: { send: (event: string, payload?: unknown) => void };
}

interface Pending {
  resolve: (v: unknown) => void;
  timer: NodeJS.Timeout;
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

export function debugBridge(): Plugin {
  const token = process.env.PINWAR_DEBUG_TOKEN || crypto.randomBytes(12).toString('hex');
  const clients = new Map<string, BridgeClient>();
  const pending = new Map<string, Pending>();
  let seq = 0;

  return {
    name: 'pinwar-debug-bridge',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root;
      const infoFile = path.join(root, '.pinwar-debug.json');

      server.httpServer?.once('listening', () => {
        const addr = server.httpServer?.address();
        const port = typeof addr === 'object' && addr ? addr.port : server.config.server.port;
        const https = !!server.config.server.https;
        fs.writeFileSync(
          infoFile,
          JSON.stringify({ token, port, https, pid: process.pid, startedAt: new Date().toISOString() }, null, 2)
        );
      });

      server.ws.on('pinwar:hello', (data: any, client: any) => {
        if (!data || typeof data.id !== 'string') return;
        const now = Date.now();
        const prev = clients.get(data.id);
        clients.set(data.id, {
          id: data.id,
          ua: String(data.ua || ''),
          url: String(data.url || ''),
          kind: String(data.kind || 'unknown'),
          firstSeen: prev?.firstSeen ?? now,
          lastSeen: now,
          ws: client,
        });
      });

      server.ws.on('pinwar:reply', (data: any) => {
        if (!data || typeof data.reqId !== 'string') return;
        const p = pending.get(data.reqId);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(data.reqId);
        p.resolve(data);
      });

      server.middlewares.use('/__pinwar', async (req, res) => {
        const send = (code: number, obj: unknown) => {
          res.statusCode = code;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(obj));
        };
        if (req.headers['x-pinwar-token'] !== token) return send(403, { ok: false, error: 'bad token' });

        // Drop clients that have not said hello for 15 s.
        const now = Date.now();
        for (const [id, c] of clients) if (now - c.lastSeen > 15000) clients.delete(id);

        const url = req.url || '/';
        if (req.method === 'GET' && url.startsWith('/clients')) {
          return send(200, {
            ok: true,
            clients: [...clients.values()].map(({ ws, ...rest }) => ({ ...rest, ageMs: now - rest.lastSeen })),
          });
        }

        if (req.method === 'POST' && url.startsWith('/cmd')) {
          let body: any;
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            return send(400, { ok: false, error: 'bad json' });
          }
          const target = String(body.target || '');
          const list = [...clients.values()].sort((a, b) => b.lastSeen - a.lastSeen);
          const client =
            clients.get(target) ||
            list.find((c) => c.kind === target) ||
            (target === '' || target === 'any' ? list[0] : undefined);
          if (!client) return send(404, { ok: false, error: `no client matching '${target}'`, clients: list.map((c) => c.id) });

          const reqId = `r${++seq}`;
          const timeoutMs = Math.min(600000, Number(body.timeoutMs) || 30000);
          const reply = await new Promise<unknown>((resolve) => {
            const timer = setTimeout(() => {
              pending.delete(reqId);
              resolve({ ok: false, error: `timeout after ${timeoutMs} ms` });
            }, timeoutMs);
            pending.set(reqId, { resolve, timer });
            client.ws.send('pinwar:cmd', { reqId, to: client.id, op: body.op, args: body.args ?? null });
          });
          return send(200, reply);
        }

        send(404, { ok: false, error: 'unknown endpoint' });
      });
    },
  };
}
