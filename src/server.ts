// The local server: every design in the designs folder, each under /d/<name>/ on one
// origin, so what the browser remembers (the theme) holds across designs.
//
// Local only: it binds 127.0.0.1, answers only requests addressed to the loopback host
// (so a DNS-rebinding page cannot read it), and every write must come from the server's
// own origin. Both checks come before any routing, so they cover every route.
//
// A design is opened (src/design-app.ts) on the first request for it and stays open
// until the server stops, or a request finds its folder gone or replaced. The name in the address is checked before it is used as a
// path, and only a folder that already holds a design.md is opened: no address makes one.

import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Server as BunServer } from 'bun';
import { loadConfig } from './agent.ts';
import { createDesign, DesignExistsError, listDesigns } from './designs.ts';
import { escHtml, fail, FONT_PATH, fontFile, HttpError, IMPORT_STATUS, importForm, importFormInput, startDesign, uiScript, uiStyles, type DesignApp } from './design-app.ts';
import { deriveName, ImportError } from './importer.ts';
import { isDesignName, NAME_RULE, realPath, tildePath } from './home.ts';
import { folderId } from './store.ts';

export const DEFAULT_PORT = 4870;
/** How many ports from the first one it tries, here and in a second `specfit` looking for the first. */
export const PORT_TRIES = 20;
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

type Handler = (req: Request, srv: BunServer<undefined>) => Response | Promise<Response>;

/** `here`: `home` is the current folder's design/ (--here), which the commands the page suggests then say too. */
export function startServer(opts: { home: string; name?: string; port?: number; here?: boolean }): SpecfitServer {
  /** The open designs, by their folder's real path, so every way to write a name leads to one app and its one round. */
  const apps = new Map<string, { app: DesignApp; id: string }>();
  /** Apps on their way out: a design is not opened again before the last one there has let go of it. */
  const closing = new Map<string, Promise<void>>();
  let stopped = false;

  /** The design `name` on disk, under the folder's own name: a disk that ignores case has `Coffee` open `coffee`. */
  const locate = (name: string): { dir: string; name: string } | null => {
    try {
      const dir = realpathSync(join(opts.home, name));
      if (!existsSync(join(dir, 'design.md'))) return null;
      const own = basename(dir).normalize('NFC');
      return { dir, name: dirname(dir) === realpathSync(opts.home) && isDesignName(own) ? own : name };
    } catch {
      return null;
    }
  };
  /** Whether the app's design is still there: the same folder, with its design.md and its history. */
  const current = (dir: string, id: string) => {
    try {
      return folderId(dir) === id && realpathSync(dir) === dir && existsSync(join(dir, 'design.md')) && existsSync(join(dir, 'history.json'));
    } catch {
      return false;
    }
  };
  const start = (at: { dir: string; name: string }): DesignApp => {
    const app = startDesign({ home: opts.home, name: at.name, here: opts.here });
    apps.set(at.dir, { app, id: folderId(at.dir)! });
    return app;
  };
  /** Closes the designs that were deleted, moved or made again since they were opened. */
  const closeStale = () => {
    for (const [dir, { app, id }] of apps) {
      if (current(dir, id)) continue;
      apps.delete(dir);
      const done = app
        .stop({ gone: true })
        .catch(e => console.error('specfit:', e))
        .finally(() => closing.delete(dir));
      closing.set(dir, done);
    }
  };
  const open = async (name: string): Promise<DesignApp | null> => {
    for (;;) {
      if (stopped) return null;
      closeStale();
      const at = locate(name);
      if (!at) return null;
      const last = closing.get(at.dir);
      if (!last) return apps.get(at.dir)?.app ?? start(at);
      await last;
    }
  };

  if (opts.name !== undefined) {
    if (!isDesignName(opts.name)) throw new Error(`not a design name: ${opts.name}`);
    const at = locate(opts.name);
    if (!at) throw new Error(`no design at ${tildePath(join(opts.home, opts.name))}`);
    start(at);
  }

  /** The shared specfit.json's language, for the page's first paint. */
  const homeLang = () => {
    try {
      return loadConfig(join(opts.home, '-')).lang; // the folder `-` is not there: only <home>/specfit.json is read
    } catch {
      return 'zh-TW';
    }
  };
  const homePage = async () => {
    const [js, css] = await Promise.all([uiScript('home.ts'), uiStyles()]);
    return new Response(
      `<!doctype html>\n<html lang="${escHtml(homeLang())}"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
        `<title>Specfit</title><style>${css}</style></head>` +
        `<body class="home"><div id="home"></div><script type="module">${js}</script></body></html>\n`,
      { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    );
  };

  const jsonBody = async (req: Request): Promise<Record<string, unknown>> => {
    let b: unknown;
    try {
      b = await req.json();
    } catch {
      throw new HttpError(400, 'body is not JSON');
    }
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'body is not a JSON object');
    return b as Record<string, unknown>;
  };
  const badName = (name: string) => new HttpError(400, `"${name}" is not a design name: ${NAME_RULE}`);

  const stub = (name: string) => `# ${name}\n`;
  /** Removes a design this request made and that nothing has changed since: the stub, and what opening it adds. */
  const unmake = (name: string, made: string | null) => {
    const dir = join(opts.home, name);
    try {
      if (folderId(dir) === made && readFileSync(join(dir, 'design.md'), 'utf8') === stub(name)) rmSync(dir, { recursive: true, force: true });
    } catch {
      // already gone
    }
    closeStale();
  };

  /**
   * POST /api/designs/import: makes the design (named by the form, else after the document, as `specfit import`
   * does) and hands the document to its own import. A refused import leaves no design behind to block a retry.
   */
  const importDesign = async (req: Request, srv: BunServer<undefined>): Promise<Response> => {
    const form = await importForm(req.clone());
    const input = await importFormInput(form);
    const field = form.get('name');
    const given = typeof field === 'string' && field.trim() ? field.trim().normalize('NFC') : undefined;
    if (given !== undefined && !isDesignName(given)) throw badName(given);
    let name: string;
    try {
      for (let tries = 0; ; tries++) {
        name = given ?? deriveName(opts.home, input);
        try {
          createDesign(opts.home, name);
          break;
        } catch (e) {
          // a derived name that another request took meanwhile: the next free one
          if (!(e instanceof DesignExistsError) || given !== undefined || tries >= 20) throw e;
        }
      }
    } catch (e) {
      if (e instanceof ImportError) throw new HttpError(IMPORT_STATUS[e.code], e.message);
      if (e instanceof DesignExistsError) throw new HttpError(409, e.message);
      throw e;
    }
    const made = folderId(join(opts.home, name));
    let res: Response | null = null;
    try {
      const app = await open(name);
      res = app ? await app.handle(req, '/api/import', srv) : null;
    } finally {
      if (res?.status !== 202) unmake(name, made);
    }
    return res?.status === 202 ? json({ ...((await res.json()) as object), name }, 202) : (res ?? fail(500, 'the design could not be opened'));
  };

  const routes: [RegExp, Partial<Record<string, Handler>>][] = [
    [/^\/$/, { GET: homePage }],
    [FONT_PATH, { GET: (req) => fontFile(FONT_PATH.exec(new URL(req.url).pathname)!) }],
    [/^\/api\/ping$/, { GET: () => json({ app: 'specfit', home: realPath(opts.home) }) }],
    [/^\/api\/designs$/, {
      GET: () => json({ home: tildePath(opts.home), lang: homeLang(), designs: listDesigns(opts.home) }),
      POST: async req => {
        const raw = (await jsonBody(req)).name;
        if (typeof raw !== 'string') throw new HttpError(400, `name must be a string: ${NAME_RULE}`);
        const name = raw.normalize('NFC');
        if (!isDesignName(name)) throw badName(name);
        try {
          createDesign(opts.home, name);
        } catch (e) {
          if (e instanceof DesignExistsError) throw new HttpError(409, e.message);
          throw e;
        }
        return json({ name }, 201);
      },
    }],
    [/^\/api\/designs\/import$/, { POST: importDesign }],
  ];

  const handle = async (req: Request, srv: BunServer<undefined>): Promise<Response> => {
    const host = req.headers.get('host') ?? '';
    if (host !== `${HOST}:${srv.port}` && host !== `localhost:${srv.port}`) return fail(403, 'not a loopback host');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('origin') !== `http://${host}`) {
      return fail(403, 'writes must come from the Specfit page');
    }
    const { pathname, search } = new URL(req.url);
    for (const [re, methods] of routes) {
      if (!re.test(pathname)) continue;
      const h = methods[req.method];
      if (!h) return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405, headers: { allow: Object.keys(methods).join(', '), 'content-type': 'application/json' } });
      try {
        return await h(req, srv);
      } catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.message);
        console.error('specfit:', e);
        return fail(500, e instanceof Error ? e.message : String(e));
      }
    }
    const m = /^\/d\/([^/]+)(\/.*)?$/.exec(pathname);
    const name = m && designName(m[1]!);
    if (!name) return fail(404, 'not found');
    try {
      const app = await open(name);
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
  const stopApps = () => Promise.all([...[...apps.values()].map(a => a.app.stop()), ...closing.values()]);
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
      stopped = true;
      await stopApps();
      await server.stop(true);
    },
  };
}
