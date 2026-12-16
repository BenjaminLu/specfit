# Specfit Home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Designs live in `~/Specfit/<name>/`, outside any repo, and `specfit` opens a home page that lists them.

**Architecture:** One function decides the folder that holds designs. The server splits into a per-design app (today's `startServer` closure) and a host that serves the home page at `/` and each design under `/d/<name>/`. The page's URLs become relative, so the same UI works under the prefix.

**Tech Stack:** Bun >= 1.3, TypeScript, `bun test`, Playwright.

**Spec:** `docs/specs/2026-12-15-specfit-design.md`, section 5.13.

## Global Constraints

- Default home `~/Specfit`; `SPECFIT_HOME` overrides it; `--here` uses `<cwd>/design`.
- One origin for everything, so the saved language and theme hold across designs.
- The server stays on 127.0.0.1 with today's host and origin checks on every route, the home page included.
- The agent writes only inside the one design's folder.
- A linked repo is read-only, stored on this machine, and never exported.
- Every new string has English and Traditional Chinese (`T` / `Tf`); Simplified is converted as today.
- Start from `feat/v1` after packaging (Task 9 of the v1 plan) is committed.

## Review Focus

- `~/Specfit` does not exist yet: the home page opens empty with New and Import; nothing is created until a design is. (Task 2)
- A folder in the home that is not a design, or one with an unreadable `design.md`: it is left out, or listed as unreadable, and the rest still show. (Task 2)
- Two designs open in two tabs, with a round running in one: the other keeps working and receives none of its events. (Task 1)
- `specfit` run twice: the second finds the server already running for the same home and opens it. (Task 2)
- The linked repo was moved or deleted: import continues without it and says so. (Task 3)

---

### Task 1: One server, many designs

**Files:**
- Create: `src/home.ts`, `src/design-app.ts`
- Modify: `src/server.ts` (becomes the host), `bin/specfit.ts`, `src/importer.ts`, `src/agent.ts` (`loadConfig` messages), `src/chat.ts`, `ui/util.ts` and every absolute `/api/…` or `/fonts/…` URL in `ui/`
- Test: `tests/home.test.ts`, `tests/server.test.ts`, `tests/ui/*`

**Interfaces:**
- Produces:
  - `designHome(opts: { here?: boolean; cwd: string; env: Record<string, string | undefined> }): string` is the folder whose children are designs.
  - `startDesign(opts: { home: string; name: string }): DesignApp`, with `interface DesignApp { handle(req: Request, path: string, srv: BunServer<undefined>): Promise<Response>; busy(): boolean; stop(): Promise<void> }`.
  - `startServer(opts: { home: string; name?: string; port?: number }): SpecfitServer`. `SpecfitServer.url` ends in `/d/<name>/` when `name` is given.
  - `prepareImport(input, { home, name, force, lock })`: `home` replaces `root`.

- [ ] **Step 1: Failing tests in `tests/home.test.ts`**

```ts
test('home: default, override, here', () => {
  expect(designHome({ cwd: '/w', env: { HOME: '/u' } })).toBe('/u/Specfit');
  expect(designHome({ cwd: '/w', env: { HOME: '/u', SPECFIT_HOME: '/x' } })).toBe('/x');
  expect(designHome({ cwd: '/w', env: { HOME: '/u', SPECFIT_HOME: '/x' }, here: true })).toBe('/w/design');
});
```

- [ ] **Step 2: Failing tests in `tests/server.test.ts`**
  - `two designs on one server`: `GET /d/a/api/doc` and `GET /d/b/api/doc` return their own titles. Adding a comment to `a` leaves `b/design.md` byte-identical.
  - `events stay with their design`: an SSE client on `/d/b/api/events` receives nothing while a fake round runs on `/d/a/`, and `POST /d/b/api/comments` answers 201 meanwhile.
  - `unknown or invalid design is 404`: `/d/nope/api/doc` and `/d/..%2Fx/api/doc` are 404, and no folder is created.
  - `the host check covers every route`: a request with `Host: evil.example` is refused on `/` and `/d/a/`.
- [ ] **Step 3: Run** `bun test tests/home.test.ts tests/server.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.** Move the per-design closure of `startServer` to `startDesign` without changing its behaviour. The host starts an app on the first request for a design and keeps it. `GET /d/<name>` redirects to `/d/<name>/`. UI URLs become relative (`api/doc`, `fonts/…`).
- [ ] **Step 5: `ignoreChatLogs` runs only for a home inside a git work tree.** Test: `no .gitignore is written in a plain folder`.
- [ ] **Step 6: The handoff names the design by absolute path.** In `src/export/handoff.ts`, the three `design/${ctx.name}/design.md` strings use the real path. Test: the exported handoff contains `join(home, name, 'design.md')` and no `design/<name>/`.
- [ ] **Step 7: Run** `bun test && bunx playwright test`. Expected: PASS.
- [ ] **Step 8: Commit** `feat: designs live in ~/Specfit, many on one server`

### Task 2: The home page

**Files:**
- Create: `src/designs.ts`, `ui/home.ts`
- Modify: `src/server.ts`, `bin/specfit.ts`, `ui/styles.css`, `ui/main.ts` (the Specfit mark links to `/`), `README.md`
- Test: `tests/designs.test.ts`, `tests/ui/home.spec.ts`

**Interfaces:**
- Consumes: `designHome`, `startServer` from Task 1.
- Produces:
  - `listDesigns(home: string): DesignSummary[]`, newest first, with `interface DesignSummary { name: string; title: string; version: number; updated: string; openComments: number; error?: string }`. It only reads: no version is recorded and no file is written.
  - `moveNested(home: string): string[]` moves `home/design/<name>` to `home/<name>` when that name is free, and returns the names it moved. It runs at start, never with `--here`.
  - `GET /api/designs` → `{ home, designs }`; `POST /api/designs {name}` → 201 `{ name }`, 409 when the name is taken; `GET /api/ping` → `{ app: 'specfit', home }`.

- [ ] **Step 1: Failing tests**
  - `listDesigns`: two designs, a stray file, a folder without `design.md`, and a `design.md` that is a directory → two summaries, plus one with `error`. The folder's contents are byte-identical afterwards.
  - `listDesigns` on a missing home → `[]`, and the folder still does not exist.
  - `moveNested`: `design/coffee` moves with its `.history` and `.chat`. When `coffee` already exists at the top, both stay where they are and `[]` is returned.
- [ ] **Step 2: Failing Playwright test `home`**: open `/`, see both titles with their open-comment counts, click one and land on `/d/<name>/`, click the mark and return. New with a taken name shows the error beside the field. The language chosen in a design holds on the home page.
- [ ] **Step 3: Run both.** Expected: FAIL.
- [ ] **Step 4: Implement.** The home page has the list, New, Import (it creates the design, then uses the existing import), and one dismissible line: `Your designs are in {home}. Nothing backs this folder up.` / `設計都放在 {home}，這個資料夾沒有備份。`
- [ ] **Step 5: CLI.** `specfit` opens the home page and `specfit <name>` opens that design. When `/api/ping` on the default port reports the same home, open that server instead of starting another. Test: `a second specfit reuses the first`, with `tests/server-child.ts`.
- [ ] **Step 6: Run** `bun test && bunx playwright test`. Expected: PASS.
- [ ] **Step 7: Commit** `feat: home page listing every design`

### Task 3: Link a design to a repo, read-only

**Files:**
- Create: `src/link.ts`
- Modify: `src/importer.ts` (`repoContext`), `bin/specfit.ts`, `ui/home.ts`
- Test: `tests/link.test.ts`, `tests/import.test.ts`

**Interfaces:**
- Produces: `readLink(dir: string): string | null`, `writeLink(dir: string, repo: string | null): void` (stored in `<design>/.local.json` as `{ "repo": "<absolute path>" }`), `repoContext(repo: string | null): Map<string, Uint8Array>`.

- [ ] **Step 1: Failing tests**
  - `repoContext(null)` is empty; for a git repo it returns the same files as today's test.
  - With `--here` and no link, the surrounding repo is used, as today, and its `design/` is still left out.
  - A link to a missing folder: import finishes, and its progress lines include `The linked repo is not there any more: <path>`.
  - No export contains the linked path.
- [ ] **Step 2: Run** `bun test tests/link.test.ts tests/import.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with `specfit link <name> <path>`, `specfit link <name> --remove` and `specfit import <file> --repo <path>`. The home page's Import has an optional field for the path, and the server accepts only an absolute path to a git work tree.
- [ ] **Step 4: Run** `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: link a design to a repo, read-only`
