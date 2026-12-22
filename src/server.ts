// The local server: every design in the designs folder, each under /d/<name>/ on one
// origin, so what the browser remembers (the theme) holds across designs.
//
// Local only: it binds 127.0.0.1, answers only requests addressed to the loopback host
// (so a DNS-rebinding page cannot read it), and every write must come from the server's
// own origin. A request from another site or port (Sec-Fetch-Site) may only open the home page or a
// design page as a top-level visit. These checks come before any routing, so they cover every route.
//
// A design is opened (src/design-app.ts) on the first request for it and stays open
// until the server stops, or a request finds its folder gone or replaced. The name in the
// address is checked before it is used as a path, and only a folder that already holds a
// design.md is opened: no address makes one.
//
// While a design is open its folder holds this server's `.server.lock` (src/round-lock.ts).
// When another live process holds it, the design is not opened: its page says so, its API
// answers 409, and each request tries again; the other designs are not affected.

import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Server as BunServer } from 'bun';
import { writtenLang } from './agent.ts';
import { createDesign, DesignExistsError, listDesigns, trashDesign, TrashError } from './designs.ts';
import { escHtml, fail, FONT_PATH, fontFile, IMPORT_STATUS, pageHeaders, pageNonce, importForm, importFormInput, MERMAID_PATH, mermaidFile, ELK_PATH, elkFile, startDesign, STOP_WAIT_MS, uiScript, uiStyles, within, type DesignApp } from './design-app.ts';
import type { OpenChatSession } from './chat-session.ts';
import type { Pages } from './upstream.ts';
import type { Issues } from './issues.ts';
import type { DiscussAgent } from './discuss/controller.ts';
import { HttpError, jsonObject } from './http.ts';
import { deriveName, ImportError, versioned, type ImportInput } from './importer.ts';
import { readPage } from './confluence.ts';
import { isDesignName, NAME_RULE, realPath, tildePath } from './home.ts';
import { SERVER_LOCK, takeServerLock, type LockHolder } from './round-lock.ts';
import { folderId } from './store.ts';

export const DEFAULT_PORT = 4870;
/** How many ports from the first one it tries, here and in a second `specfit` looking for the first. */
export const PORT_TRIES = 20;
/** A file of MAX_FILE_BYTES (src/files.ts) and the multipart around it fit: the margin. Bun answers an over-cap request 413 itself, with no body, before any route: the page refuses a file over 20 MB on its own and reads a bodyless 413 as "larger than 20 MB". A JSON body is held to 1 MB by its route (src/http.ts). */
const MAX_BODY_BYTES = 20 * 1024 * 1024 + 64 * 1024;
const HOST = '127.0.0.1';

export interface SpecfitServer {
  /** Ends in `/d/<name>/` when it was started for one design. */
  url: string;
  stop(): Promise<void>;
}

/** Another live Specfit has the design open, so this one does not. */
export class DesignOpenError extends Error {
  constructor(
    readonly design: string,
    readonly dir: string,
    readonly holder: LockHolder,
  ) {
    super(`${design} is open in another Specfit${holder.url ? ` at ${holder.url}` : ''} (pid ${holder.pid}); use that one, or stop it first. If none is running, delete ${tildePath(join(dir, SERVER_LOCK))}`);
  }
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
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' } });

type Handler = (req: Request, srv: BunServer<undefined>) => Response | Promise<Response>;

/**
 * `here`: `home` is the current folder's design/ (--here), which the commands the page suggests then say too.
 * With `name`, throws DesignOpenError when another Specfit has that design open. `discuss` and `chat`: the agents of those tabs, `pages`: where Confluence pages are read from (followed pages, a regenerate, an import by address), `issues`: where GitHub issues are read from; the tests give fakes.
 */
export function startServer(opts: { home: string; name?: string; port?: number; here?: boolean; discuss?: DiscussAgent; chat?: OpenChatSession; pages?: Pages; issues?: Issues }): SpecfitServer {
  /** The open designs, by their folder's real path, so every way to write a name leads to one app and its one round. */
  const apps = new Map<string, { app: DesignApp; id: string; release(): void }>();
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
    const lock = takeServerLock(at.dir, `http://${HOST}:${server.port}${designPath(at.name)}`);
    if (!lock.ok) throw new DesignOpenError(at.name, at.dir, lock.holder);
    try {
      const app = startDesign({ home: opts.home, name: at.name, here: opts.here, discuss: opts.discuss, chat: opts.chat, pages: opts.pages, issues: opts.issues });
      apps.set(at.dir, { app, id: folderId(at.dir)!, release: lock.release });
      return app;
    } catch (e) {
      lock.release();
      throw e;
    }
  };
  /** Closes the designs that were deleted, moved or made again since they were opened. */
  const closeStale = () => {
    for (const [dir, { app, id, release }] of apps) {
      if (current(dir, id)) continue;
      apps.delete(dir);
      const done = app
        .stop({ gone: true })
        .catch(e => console.error('specfit:', e))
        .finally(() => {
          closing.delete(dir);
          release();
        });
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

  /** The design it was started for: opened once the address, which goes into its lock, is known. */
  let first: { dir: string; name: string } | null = null;
  if (opts.name !== undefined) {
    if (!isDesignName(opts.name)) throw new Error(`not a design name: ${opts.name}`);
    const at = locate(opts.name);
    if (!at) throw new Error(`no design at ${tildePath(join(opts.home, opts.name))}`);
    first = at;
  }

  /** The language the shared specfit.json writes, if it writes one: the page's first choice after its own. */
  const homeLang = () => writtenLang(join(opts.home, '-')); // the folder `-` is not there: only <home>/specfit.json is read
  const homePage = async () => {
    const [js, css] = await Promise.all([uiScript('home.ts'), uiStyles()]);
    const nonce = pageNonce();
    return new Response(
      `<!doctype html>\n<html lang="${escHtml(homeLang() ?? 'en')}"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
        `<title>Specfit</title><style>${css}</style></head>` +
        `<body class="home"><div id="home"></div><script type="module" nonce="${nonce}">${js}</script></body></html>\n`,
      pageHeaders(nonce),
    );
  };

  /** The page of a design another Specfit has open (ui/busy.ts), said in plain words without the script too. */
  const busyPage = async (e: DesignOpenError) => {
    const [js, css] = await Promise.all([uiScript('busy.ts'), uiStyles()]);
    const nonce = pageNonce();
    const data = { name: e.design, url: e.holder.url ?? '', pid: String(e.holder.pid), lock: tildePath(join(e.dir, SERVER_LOCK)), written: writtenLang(e.dir) ?? '' };
    const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${escHtml(v)}"`).join('');
    return new Response(
      `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
        `<title>Specfit · ${escHtml(e.design)}</title><style>${css}</style></head>` +
        `<body class="home"><div id="home" class="busy"${attrs}>${escHtml(e.message)}</div><script type="module" nonce="${nonce}">${js}</script></body></html>\n`,
      pageHeaders(nonce, 409),
    );
  };

  const jsonBody = jsonObject;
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
    let form = await importForm(req.clone());
    // A Confluence page address is read as `specfit import <address>` reads it: as anyone, else in the person's Chrome.
    const address = form.get('address');
    let input: ImportInput;
    let version: number | null = null;
    try {
      if (typeof address === 'string' && address.trim()) {
        const page = await (opts.pages?.read ?? readPage)(address.trim(), () => {});
        input = page.input;
        version = page.version;
        // The page is kept as that version's source, as a check keeps it: confluence-<id>-v<version>.html.
        if (version !== null) input = { ...input, filename: versioned(input.filename, version) };
      } else input = await importFormInput(form);
    } catch (e) {
      if (e instanceof ImportError) throw new HttpError(IMPORT_STATUS[e.code], e.message);
      throw e;
    }
    if (form.get('address') !== null) {
      // The design's own import takes a file: the page read here becomes one.
      const f = new FormData();
      for (const [k, v] of form) if (k !== 'address' && k !== 'file' && k !== 'version') f.append(k, v);
      if (version !== null) f.set('version', String(version));
      f.set('file', new File([new Uint8Array(input.bytes)], input.filename));
      // Kept as a reference of the design (a PRD's, when the form says so).
      if (typeof address === 'string') f.set('ref', address.trim());
      form = f;
      req = new Request(req.url, { method: 'POST', headers: { origin: req.headers.get('origin') ?? '' }, body: f });
    }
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
    [new RegExp(`^${MERMAID_PATH.replace('.', '\\.')}$`), { GET: mermaidFile }],
    [new RegExp(`^${ELK_PATH.replace('.', '\\.')}$`), { GET: elkFile }],
    [/^\/api\/ping$/, { GET: () => json({ app: 'specfit', home: realPath(opts.home) }) }],
    [/^\/api\/designs$/, {
      GET: () => json({ home: tildePath(opts.home), pageLang: homeLang(), designs: listDesigns(opts.home) }),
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
    /** Deletes a design: its folder goes to <home>/.trash, and this server closes it. */
    [/^\/api\/designs\/trash$/, {
      POST: async req => {
        const raw = (await jsonBody(req)).name;
        if (typeof raw !== 'string') throw new HttpError(400, `name must be a string: ${NAME_RULE}`);
        const name = raw.normalize('NFC');
        let trash: string;
        try {
          trash = trashDesign(opts.home, name);
        } catch (e) {
          if (e instanceof TrashError) throw new HttpError({ name: 400, none: 404, busy: 409, open: 409 }[e.code], e.message);
          throw e;
        }
        closeStale();
        return json({ name, trash: tildePath(trash) });
      },
    }],
  ];

  const handle = async (req: Request, srv: BunServer<undefined>): Promise<Response> => {
    const host = req.headers.get('host') ?? '';
    if (host !== `${HOST}:${srv.port}` && host !== `localhost:${srv.port}`) return fail(403, 'not a loopback host');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('origin') !== `http://${host}`) {
      return fail(403, 'writes must come from the Specfit page');
    }
    const { pathname, search } = new URL(req.url);
    // A page on another site may link to the home page or a design page, and nothing else: it can read
    // nothing (no CORS), but a GET it makes still runs here. Same-site counts as another site: any other
    // port of this machine is same-site. Browsers that send no Sec-Fetch-Site pass.
    const site = req.headers.get('sec-fetch-site');
    if ((site === 'cross-site' || site === 'same-site') && !(req.headers.get('sec-fetch-mode') === 'navigate' && req.headers.get('sec-fetch-dest') === 'document' && /^\/(?:d\/[^/]+\/?)?$/.test(pathname))) {
      return fail(403, 'requests from another site may only open a Specfit page');
    }
    for (const [re, methods] of routes) {
      if (!re.test(pathname)) continue;
      const h = methods[req.method];
      if (!h) return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405, headers: { allow: Object.keys(methods).join(', '), 'content-type': 'application/json', 'x-content-type-options': 'nosniff' } });
      try {
        return await h(req, srv);
      } catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.message, e.code);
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
      if (e instanceof DesignOpenError) return req.method === 'GET' && (m[2] ?? '/') === '/' ? busyPage(e) : fail(409, e.message);
      console.error('specfit:', e);
      return fail(500, e instanceof Error ? e.message : String(e));
    }
  };

  const serve = (port: number) => Bun.serve({ hostname: HOST, port, maxRequestBodySize: MAX_BODY_BYTES, fetch: handle });
  const firstPort = opts.port ?? DEFAULT_PORT;
  let srv: BunServer<undefined> | undefined;
  for (let p = firstPort; !srv; p++) {
    try {
      srv = serve(p);
    } catch (e) {
      const taken = (e as { code?: string }).code === 'EADDRINUSE';
      if (!taken || firstPort === 0 || p - firstPort + 1 >= PORT_TRIES) throw e;
    }
  }
  const server = srv;
  if (first) {
    try {
      start(first);
    } catch (e) {
      void server.stop(true);
      throw e;
    }
  }

  return {
    url: `http://${HOST}:${server.port}${opts.name === undefined ? '/' : designPath(opts.name)}`,
    async stop() {
      stopped = true;
      await Promise.all([...[...apps.values()].map(a => a.app.stop()), within(Promise.all(closing.values()), STOP_WAIT_MS)]);
      await server.stop(true);
      // Last: until here a request could still reach a design.
      for (const a of apps.values()) a.release();
      apps.clear();
    },
  };
}
