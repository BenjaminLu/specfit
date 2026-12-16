// The local server: every design in the designs folder, each under /d/<name>/ on one
// origin, so what the browser remembers (the theme) holds across designs.
//
// Local only: it binds 127.0.0.1, answers only requests addressed to the loopback host
// (so a DNS-rebinding page cannot read it), and every write must come from the server's
// own origin. Both checks come before any routing, so they cover every route.
//
// A design is opened (src/design-app.ts) on the first request for it and stays open
// until the server stops. The name in the address is checked before it is used as a
// path, and only a folder that already holds a design.md is opened: no address makes one.

import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Server as BunServer } from 'bun';
import { fail, startDesign, type DesignApp } from './design-app.ts';
import { isDesignName, tildePath } from './home.ts';

export const DEFAULT_PORT = 4870;
const PORT_TRIES = 20;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const HOST = '127.0.0.1';

export interface SpecfitServer {
  /** Ends in `/d/<name>/` when it was started for one design. */
  url: string;
  stop(): Promise<void>;
}

const designPath = (name: string) => `/d/${encodeURIComponent(name)}/`;

/** The design named by a path segment, or null when it names none. */
function designName(segment: string): string | null {
  try {
    const name = decodeURIComponent(segment);
    return isDesignName(name) ? name : null;
  } catch {
    return null; // a malformed escape (`%zz`)
  }
}

const homePage = () =>
  new Response('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Specfit</title></head><body><h1>Specfit</h1></body></html>\n', {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });

export function startServer(opts: { home: string; name?: string; port?: number }): SpecfitServer {
  // Keyed by the folder's real path: on a disk that ignores case, /d/Coffee/ and
  // /d/coffee/ are one design and must share its one round.
  const apps = new Map<string, DesignApp>();
  const open = (name: string): DesignApp | null => {
    let dir: string;
    try {
      dir = realpathSync(join(opts.home, name));
    } catch {
      return null;
    }
    let app = apps.get(dir);
    if (!app) {
      if (!existsSync(join(dir, 'design.md'))) return null;
      app = startDesign({ home: opts.home, name });
      apps.set(dir, app);
    }
    return app;
  };

  if (opts.name !== undefined) {
    if (!isDesignName(opts.name)) throw new Error(`not a design name: ${opts.name}`);
    if (!open(opts.name)) throw new Error(`no design at ${tildePath(join(opts.home, opts.name))}`);
  }

  const handle = async (req: Request, srv: BunServer<undefined>): Promise<Response> => {
    const host = req.headers.get('host') ?? '';
    if (host !== `${HOST}:${srv.port}` && host !== `localhost:${srv.port}`) return fail(403, 'not a loopback host');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('origin') !== `http://${host}`) {
      return fail(403, 'writes must come from the Specfit page');
    }
    const { pathname, search } = new URL(req.url);
    if (pathname === '/' && req.method === 'GET') return homePage();
    const m = /^\/d\/([^/]+)(\/.*)?$/.exec(pathname);
    const name = m && designName(m[1]!);
    if (!name) return fail(404, 'not found');
    try {
      const app = open(name);
      if (!app) return fail(404, `no design ${name}`);
      // The page's URLs are relative to /d/<name>/, so it needs the slash.
      if (!m[2]) return new Response(null, { status: 302, headers: { location: designPath(name) + search } });
      return await app.handle(req, m[2], srv);
    } catch (e) {
      console.error('specfit:', e);
      return fail(500, e instanceof Error ? e.message : String(e));
    }
  };

  const serve = (port: number) => Bun.serve({ hostname: HOST, port, maxRequestBodySize: MAX_BODY_BYTES, fetch: handle });
  const stopApps = () => Promise.all([...apps.values()].map(a => a.stop()));
  const first = opts.port ?? DEFAULT_PORT;
  let srv: BunServer<undefined> | undefined;
  for (let p = first; !srv; p++) {
    try {
      srv = serve(p);
    } catch (e) {
      const taken = (e as { code?: string }).code === 'EADDRINUSE';
      if (!taken || first === 0 || p - first + 1 >= PORT_TRIES) {
        void stopApps();
        throw e;
      }
    }
  }
  const server = srv;

  return {
    url: `http://${HOST}:${server.port}${opts.name === undefined ? '/' : designPath(opts.name)}`,
    async stop() {
      await stopApps();
      await server.stop(true);
    },
  };
}
