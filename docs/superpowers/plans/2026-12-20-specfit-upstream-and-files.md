# Upstream references, a design's files, and a wider Discuss: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A design follows the Confluence pages it is written from (a PRD, another builder's exported design), turns their changes into "To confirm" points, shows everything it reads in a file tree under Document (with files the builder adds, in folders), and lets the Discuss panel widen or take the whole window.

**Architecture:** Server side, `src/confluence.ts` learns page versions and the Specfit source macro; `src/refs.ts` gains role, follow and seen; a new `src/upstream.ts` checks versions and runs the review round (an `importRound` with its own skill and a comments-only contract); a new `src/files.ts` stores added files under `<design>/files/` and feeds them to the agents. Client side, the references dialog, the export dialog, the left rail (a tree under Document), a read-only file view, and the side panel's tab bar change.

**Tech Stack:** Bun 1.3, TypeScript, `bun test`, Playwright (`bunx playwright test`), Claude Agent SDK (existing).

**Spec:** `docs/specs/2026-12-20-specfit-upstream-references-design.md`

**Prototypes (binding for every UI task):** `.superpowers/prototypes/upstream-references.html` and `.superpowers/prototypes/file-tree.html` (desktop and phone; the `*.build.ts` beside each shows exactly which elements, classes and copy were added to the real page). The built page must match them; each UI task ends with a screenshot comparison at 1440×900 and 390×844.

## Global Constraints

- Confluence is read only. The one page that may be written to is the captain's personal test page, only in Task 1; never create a page or a draft.
- No company names, page content or PRD-derived names in code, tests, fixtures, commits or docs. Examples use the coffee fixture and `acme.atlassian.net`.
- Repo documents, code comments and skills in English; UI copy in both languages through `T(en, zh)`; tests and fixtures may hold Chinese.
- Agents run through the Claude Agent SDK or the configured CLI on the person's login; no API key; never a real Codex or Claude call in tests (use `tests/fake-agent.ts`, `tests/ui/discuss-agent.ts`, `tests/ui/chat-agent.ts`).
- Every write to `design.md` goes through `DesignStore` and is one version.
- Checks before every commit: `bunx tsc --noEmit`, `bun test`; UI tasks also `bunx playwright test --workers=4` (run long suites in the background; a test that fails only under parallel load is re-run alone before it counts as failing).
- Commit messages in English, no attribution lines. Do not push; the captain approves pushes.

## Review Focus

1. A reference whose page is deleted, or whose login expired in Chrome, during a check: that row says why, the others still check, nothing else changes.
2. Two "Review changes" pressed quickly, or one pressed while another round runs: the second is refused with 409, no comment is made twice, `seen` moves once.
3. A dropped folder holding a refused file (`.env`, a 3 MB file) among good ones: the good ones are added, each refused one is named with its reason.
4. A file path with `..`, an absolute path, or a name that differs only in case from an existing one: never written outside `files/`; same-path replaces only through "Replace with a new version".
5. An old `.local.json` with `{ prd: true }` and no `follow`/`seen`: reads as `role: 'prd'`, followed, with no update shown until a first check sets the baseline.

Each line has its test in the task that owns the code (Tasks 4, 6, 9, 9 and 3).

---

### Task 1: Check what HTML Macro Pro keeps (blocks Tasks 2 and 8)

**Files:** none in the repo. Record the result in the ledger.

- [ ] **Step 1:** In the captain's Chrome, open the captain's personal test page for editing, insert one HTML Macro Pro block at the end with exactly:

```html
<details><summary>Specfit source (design.md, version 7)</summary><pre data-specfit-source="coffee-api" data-version="7">## API
&lt;b&gt;x&lt;/b&gt; &amp; "q"</pre></details>
```

Publish. Then read the page back with `readPage` (`bun -e "import('./src/confluence.ts').then(m=>m.readPage(process.argv[1],console.log)).then(p=>console.log(new TextDecoder().decode(p.input.bytes)))" '<test page url>'`).

- [ ] **Step 2:** Expected: the read-back HTML contains `data-specfit-source="coffee-api"`, `data-version="7"` and the text `<b>x</b> & "q"` after unescaping. Then remove that macro from the test page and publish again.
- [ ] **Step 3:** Ledger line: `Task 1: macro keeps source: yes|no`. If **no**, Tasks 2 and 8 use the spec's fallback: no source macro; the footer line alone marks a design; `specfitSource` (Task 2) reads the footer line `Specfit design · <name> · version <n>` and returns `md: null`; Task 6 then compares such a page as a document. Record that as a Ruling.

### Task 2: Page versions and the Specfit source, when reading a page

**Files:**
- Create: `src/source-macro.ts`
- Modify: `src/confluence.ts` (`Body`, `bodyOf`, `apiUrl`, `pageHtml`, `readPage`; new `readPageVersion`)
- Test: `tests/confluence.test.ts`, new `tests/source-macro.test.ts`

**Interfaces:**
- Produces: `sourceMacro(name: string, version: number, md: string, lang: 'en' | 'zh'): string` (the macro's HTML), `FOOTER = (name: string, version: number) => string` giving `Specfit design · ${name} · version ${version}`, `specfitSource(html: string): { name: string; version: number; md: string | null } | null` — all in `src/source-macro.ts`.
- Produces: `Page` gains `version: number | null` (Confluence's `version.number`) and `design: { name: string; version: number; md: string | null } | null`. New `readPageVersion(address: string, say: (l: string) => void): Promise<number>` in `src/confluence.ts`, reading the page's API address without `body-format` (public first, then in Chrome, as `readPage`).

- [ ] **Step 1: Write the failing tests**

```ts
// tests/source-macro.test.ts
test('a source macro reads back to the same design', () => {
  const md = '# Coffee\n\n<b>x</b> & "q"\n```openapi id=api\npaths: {}\n```\n';
  expect(specfitSource(sourceMacro('coffee-api', 7, md, 'en'))).toEqual({ name: 'coffee-api', version: 7, md });
});
test('the footer line alone marks a design, without its text', () => {
  expect(specfitSource(`<p>${FOOTER('coffee-api', 7)}</p>`)).toEqual({ name: 'coffee-api', version: 7, md: null });
});
test('a page with neither is a document', () => expect(specfitSource('<p>Specfit is great</p>')).toBeNull());
test('the summary says what it is', () => expect(sourceMacro('a', 3, 'x', 'zh')).toContain('<summary>Specfit source (design.md, version 3)</summary>'));
```

```ts
// tests/confluence.test.ts (stub globalThis.fetch as the file's other readPublic tests do)
test('a page read carries its Confluence version', async () => { /* fetch answers {title, version:{number:14}, body:{export_view:{value:'<p>x</p>'}}} */ expect((await readPage(URL, () => {})).version).toBe(14); });
test('a page with a source macro is a Specfit design', async () => { /* export_view holds the no-export hole; atlas_doc_format holds the macro with sourceMacro(...) base64 */ expect((await readPage(URL, () => {})).design).toEqual({ name: 'coffee-api', version: 7, md: MD }); });
test('readPageVersion asks for no body', async () => { /* assert the fetched URL has no body-format */ expect(await readPageVersion(URL, () => {})).toBe(16); });
```

- [ ] **Step 2: Run, expect FAIL** — `bun test tests/source-macro.test.ts tests/confluence.test.ts` → module/exports not found.
- [ ] **Step 3: Implement.** The macro is `<details><summary>Specfit source (design.md, version N)</summary><pre data-specfit-source="NAME" data-version="N">ESCAPED_MD</pre></details>` (summary in English in both languages: it is read by machines as well). `specfitSource` matches the `pre` by attribute and unescapes `&lt; &gt; &quot; &#39; &amp;` (in that order, `&amp;` last); else the footer regex `/Specfit design · ([^·<]+?) · version (\d+)/`. `readPage` looks for the source in the macro bodies it already reads (`appMacros`) and in the exported HTML (footer), and fills `version` from the API answer.
- [ ] **Step 4: Run, expect PASS**, then `bunx tsc --noEmit && bun test`.
- [ ] **Step 5: Commit** `feat(confluence): read a page's version, and a Specfit design's source`.

### Task 3: References gain a role, following, and the version seen

**Files:**
- Modify: `src/refs.ts`, callers of `prd` in `src/design-app.ts`, `src/prd.ts`, `src/generate.ts`, `src/importer.ts`, `ui/refs-modal.ts`
- Test: `tests/refs.test.ts`, `tests/refs-routes.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Seen { version: number; source: string; design?: number }
export interface PageRef { url: string; kind: 'page' | 'figma'; role?: 'prd' | 'design'; follow: boolean; seen?: Seen; latest?: number }
export function setRole(dir: string, url: string, role: 'prd' | 'design' | null): boolean
export function setFollow(dir: string, url: string, follow: boolean): boolean
export function setSeen(dir: string, url: string, seen: Seen | null, latest?: number | null): boolean
```

`prd: true` is gone from the type; `readRefs` maps a stored `prd: true` to `role: 'prd'`; a stored entry without `follow` reads as `follow: kind === 'page'`. `addRef` sets `follow: true` for a page, `false` for Figma. `setPrd` is replaced by `setRole` (PATCH `/api/refs` takes `{ url, role }` and still accepts `{ url, prd }`). `referencesMarkdown` writes `- PRD: [..](..) · v9`, `- Design: [..](..) · v14`, `- Page: [..](..)` (version only when `seen`).

- [ ] **Step 1: Failing tests**: `old prd:true reads as role prd, followed, no seen` (Review Focus 5); `a Figma file is never followed`; `setFollow false keeps seen`; `referencesMarkdown shows role and version`; route: `PATCH /api/refs {url, role:'design'}` → 200 and `refs.pages[0].role === 'design'`; `PATCH {url, follow:false}` → 200.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement**, then change every `x.prd` to `x.role === 'prd'` (PRD sources, `generatedFrom`, regenerate, the import form's `kind === 'prd'`).
- [ ] **Step 4: Run, expect PASS** (whole `bun test`; the existing PRD tests must still pass unchanged apart from the field name).
- [ ] **Step 5: Commit** `feat(refs): a reference has a role, is followed or not, and remembers the version seen`.

### Task 4: Checking the followed pages

**Files:**
- Create: `src/upstream.ts`
- Modify: `src/design-app.ts` (route, state in `refsView`, broadcast), `src/server.ts` (option `pages`)
- Test: new `tests/upstream.test.ts`, `tests/refs-routes.test.ts`

**Interfaces:**
- Consumes: Task 2 `readPage`, `readPageVersion`, `Page`; Task 3 `setSeen`, `setRole`, `readRefs`.
- Produces:

```ts
export interface Pages { read(address: string, say: (l: string) => void): Promise<Page>; version(address: string, say: (l: string) => void): Promise<number> }
export const livePages: Pages // readPage, readPageVersion
export interface CheckResult { url: string; state: 'baseline' | 'same' | 'updated' | 'failed'; version?: number; error?: string }
export async function checkRefs(dir: string, pages: Pages, only?: string): Promise<CheckResult[]>
```

`checkRefs` goes through followed Confluence pages one after another. No `seen`: read the whole page, save it as `source/confluence-<id>-v<version>.html` (`saveSource`), `setSeen`, and if `page.design` and no role, `setRole(…,'design')` → `baseline`. With `seen`: `pages.version`; greater → `setSeen(dir, url, seen, latest)` → `updated`; equal → `same`. A throw → `failed` with the message, nothing written for that page. `startServer` and the design app take `pages?: Pages` (default `livePages`). Route `POST /api/refs/check` (body `{ url? }`) answers 202 and runs in the background; `refsView()` gains `checking: boolean` and `results: CheckResult[]` from the last check; each step broadcasts `refs:changed`. A check while one runs is 409. Adding a Confluence page (POST `/api/refs`) starts a check of that page.

- [ ] **Step 1: Failing tests** (fake `Pages` in the test): `first check reads the page and sets the baseline`; `a Specfit design becomes role design`; `a newer version marks latest and changes nothing else`; `a page that fails says why and the others still check` (Review Focus 1); `not followed and Figma are skipped`; route: `POST /api/refs/check` → 202, then `GET /api/doc` refs show `results`; second POST while checking → 409.
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS** (+ tsc, bun test).
- [ ] **Step 5: Commit** `feat(upstream): check the followed pages for new versions`.

### Task 5: The review round: a change becomes "To confirm" points

**Files:**
- Create: `skills/design-review-upstream/SKILL.md`
- Modify: `src/upstream.ts`, `src/agent.ts` (`importRound` skill union and its check), `src/design-app.ts` (route, round kind `review`), `src/skills-install.ts` (internal skill, not installed — as `design-discuss`)
- Test: `tests/upstream.test.ts`, `tests/agent.test.ts`, `tests/refs-routes.test.ts`

**Interfaces:**
- Consumes: Task 4 `Pages`, `checkRefs` state; `importRound`, `diffDocs` (`src/diff.ts`), `parseDoc`, `toMarkdown`.
- Produces: `changeText(old: { md: string; design: boolean }, now: { md: string; design: boolean }): string` (for two designs: one line per changed element, `~ openapi:api#postBookings: requestBody.required += phone`, from `diffDocs` plus the two elements' source; for documents: a unified diff of the Markdown, 3 lines of context) and `reviewUpstream(dir: string, config: AgentConfig, url: string, pages: Pages, opts: RoundOpts & { lang: Lang }): Promise<{ ok: true; version: number | null; added: number } | { ok: false; reason: string; detail: string }>`. `importRound` accepts `skill: 'design-review-upstream'` with check `reviewProblems(work, end)`: every new comment is an open "to confirm" with a target; `design.md` without its comment markers is unchanged; zero new comments is fine. Route `POST /api/refs/review {url}` → 202; 409 while any round runs (Review Focus 2); 400 for a page without `latest`.

- [ ] **Step 1: Failing tests**: `changeText of two designs names the changed elements`; `reviewProblems refuses an edit outside comments`; `reviewProblems accepts no comment`; with `tests/fake-agent.ts` in a mode that adds one to-confirm comment: `review adds the comment, saves the new source, and moves seen to latest`; `a refused round leaves seen where it was`; route: two POSTs → second 409.
- [ ] **Step 2: FAIL.**
- [ ] **Step 3: Implement.** The skill says: you get this design and what changed in a page it depends on; add a "To confirm" comment on each element of this design the change affects, naming what changed and where, with options in the comment text only if obvious; change nothing else; if nothing is affected, add nothing. The prompt fences the change text and the page's role and title as data (as `generate.ts` does) and writes in the design's language.
- [ ] **Step 4: PASS.**  **Step 5: Commit** `feat(upstream): review a page's change into points to confirm`.

### Task 6: A design written from a PRD uses the upstream design's API as given

**Files:** Modify `src/generate.ts`, `skills/design-generate/SKILL.md`. Test `tests/generate.test.ts`.

**Interfaces:** Consumes Task 3 roles and `seen.source`; `specfitSource`/`toMarkdown` for the saved source.

- [ ] **Step 1: Failing test** `the prompt carries each design reference as upstream/<n>-<name>.md and says its API is given` (capture the prompt with the fake agent; assert the file key and the sentence `Its API is given: use its endpoints and fields as they are, name them under "Depends on", and leave a "To confirm" comment where this part needs something it does not offer`).
- [ ] **Step 2: FAIL.**  **Step 3: Implement**: the upstream file is the source macro's `md` when there is one, else the page as Markdown.  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(generate): an upstream design's API is given, not redesigned`.

### Task 7: References dialog, status line and coach line

**Files:** Modify `ui/refs-modal.ts`, `ui/main.ts` (status line, coach line, background check on open), `ui/i18n.ts` as needed, `ui/styles.css`. Test `tests/ui/refs.spec.ts`; `tests/ui/serve.ts` gains argv `upstream` (writes refs to `.local.json` and passes a fake `Pages` whose versions a test can raise through a file).

**Interfaces:** Consumes Task 3/4/5 routes and `refsView()` fields.

Copy and layout exactly as `upstream-references.html` steps ③–④: row states `v9 · 已是最新` / `v9 · up to date`, tag `v14 → v16` with tooltip `你上次採用的是 v14，Confluence 上現在是 v16`, primary button `檢視改動` / `Review changes`, dimmed row `v3 · 不再追蹤` / `v3 · not followed`, Figma `只存連結` / `link only`; `⋯` menu `不再追蹤` (sub `停在 v14，之後有新版本也不提醒`) / `恢復追蹤` (sub `從現在 Confluence 上的版本開始`) and `移除這個參考` in red; `檢查更新` / `Check for updates` at the right of PAGES, `Checking… (1 / 3)` while running; Design tag tooltip as in the prototype. Status line adds ` · 1 個參考有更新` / ` · 1 reference updated` in `--amber-ink`. Coach line once (localStorage `sf-hint-upstream`): `參考的頁面有新版本` → `打開 References` → `檢視改動` → `在討論裡一題一題決定`, with `知道了`. On open the page posts `/api/refs/check` once. After a review round ends, the page opens the Discuss tab. Narrow screens: the CSS rule in the prototype build (`.rf-ref{flex-wrap:wrap}` …).

- [ ] **Step 1: Failing Playwright tests**: `an updated page shows its versions and Review changes`; `Stop following dims the row and keeps its version`; `Follow again`; `the status line counts updated references`; `the coach line shows once`; `on a phone the row wraps and the menu stays on screen` (390×844, `isMobile`).
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS**, full Playwright suite.
- [ ] **Step 5: Compare** screenshots of the built page with `upstream-references.html` steps ②–⑤ at both sizes; fix any difference.
- [ ] **Step 6: Commit** `feat(ui): references show their versions, follow or not, and review changes`.

### Task 8: The export carries the source

**Files:** Modify `ui/confluence.ts` (`ConfluencePage` gains `source: Picture`-like `{ name, code, height }`), `ui/export-modal.ts`. Test `tests/ui/export.spec.ts`.

**Interfaces:** Consumes Task 2 `sourceMacro`, `FOOTER`; the design's version from page state.

- [ ] **Step 1: Failing tests**: `the Confluence export lists Source · design.md last, 64 px high`; `its HTML reads back to the design` (`specfitSource(code).md === design.md as the store has it`); `the copied page ends with the footer line`.
- [ ] **Step 2: FAIL.**  **Step 3: Implement** (row copy: `Source · design.md · 高度 64 px` with the prototype's tooltip; no extra standing text).  **Step 4: PASS.**
- [ ] **Step 5: Compare** with `upstream-references.html` step ①.  **Step 6: Commit** `feat(export): a design's source goes along to Confluence`.

### Task 9: A design's files

**Files:** Create `src/files.ts`; modify `src/design-app.ts` (routes); test new `tests/files.test.ts`, `tests/files-routes.test.ts`.

**Interfaces:**

```ts
export const FILES_DIR = 'files';
export const MAX_FILE_BYTES = 2 * 1024 * 1024; // the import limit
export type Node = { type: 'dir'; path: string; name: string; count: number; children: Node[] } | { type: 'file'; path: string; name: string; size: number; added: string };
export function listFiles(dir: string): Node[]                // sorted: folders first, then names, case-insensitive
export function addFiles(dir: string, items: { path: string; bytes: Uint8Array }[], into?: string, replace?: boolean): { added: string[]; refused: { path: string; why: string }[] }
export function moveFile(dir: string, from: string, to: string): void      // files and folders; to must not exist
export function removePath(dir: string, path: string, home: string): string // moves to <home>/.trash/<name>-files-<date>/…, returns where
export function fileView(dir: string, path: string): { kind: 'text'; md: string } | { kind: 'binary'; size: number }
export function taskFiles(dir: string, budget: { files: number; bytes: number }): { files: Map<string, Uint8Array>; left: string[] } // keys `files/<path>`; text kinds only
```

Refusals (Review Focus 3, 4): a path that is absolute, has `..`, an empty part or a NUL; over `MAX_FILE_BYTES`; a name the repo copy never takes (reuse the importer's never-copied test: `seed`, `dump`, `backup`, `secret`, `credential`, `password`, `.env`); an existing path without `replace`; a path equal case-insensitively to an existing one. Text kinds: `.md .markdown .txt .html .htm .csv .json .yaml .yml` (HTML through `htmlToMarkdown`), and `.pdf` listed but given by name only. Routes: `GET /api/files` → `{ tree }`; `POST /api/files` multipart (`file` parts whose filename is the relative path, `into`, `replace`) → 201 `{ added, refused, tree }`; `PATCH /api/files {from,to}`; `DELETE /api/files {path}`; `GET /api/files/view?path=`; `GET /api/files/raw?path=` (attachment); `GET /api/refs/view?url=` (the page's seen source as Markdown). Every change broadcasts `files:changed`. Refused while a round runs that reads files (409).

- [ ] **Step 1: Failing tests** for each function and each refusal above, and routes (multipart with a nested path `notes/a.md`; a folder with `.env` inside → that one refused, the rest added).
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(files): a design keeps files of its own, in folders`.

### Task 10: The agents read a design's files

**Files:** Modify `src/discuss/controller.ts`, `src/discuss/prompt.ts` (a `files` fence beside `repo`), `src/generate.ts`, `src/scope.ts`, `src/chat-session.ts` (system text gets the files block when a session opens). Tests `tests/discuss-session.test.ts`, `tests/generate.test.ts`, `tests/chat-session.test.ts`.

**Interfaces:** Consumes Task 9 `taskFiles` with the repo budget (`REPO_LIMIT`, shared with linked repos: files first, repos with what is left).

- [ ] **Step 1: Failing tests**: `Discuss's first message lists the design's files as background`; `generate puts files/ beside repo/`; `a new chat session's system text holds the files block`; `a PDF is named, not read`.
- [ ] **Step 2: FAIL.**  **Step 3: Implement** (the sentence: `Files the captain added to this design, as background:`).  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(agents): Discuss, Chat and generate read the design's files`.

### Task 11: The tree under Document, and the read-only view

**Files:** Create `ui/file-tree.ts`, `ui/file-view.ts`; modify `ui/main.ts` (rail, `--rail` 264 px / 216 px under 1100 px, middle view for a node, drop handling), `ui/styles.css` (the `TREE_CSS` of `file-tree.build.ts`, as is), `ui/state.ts` (`UI.node: string | null`). Test new `tests/ui/files.spec.ts`.

**Interfaces:** Consumes Task 9 routes, Task 3/4 refs view, Task 5 route (the Design node's `檢視改動`).

Exactly as `file-tree.html`: top level `design.md` (with `v<N>`), folder `參考頁面` / `Reference pages` (count), folder `檔案` / `Files` (count, holding the design's folders and files), `＋ 加檔案` / `+ Add files` (tooltip `也可以把檔案或整個資料夾直接拖到這裡`); chevrons, folder icons, one 15 px step per level with the guide line; open folders kept in localStorage `sf-tree-open:<name>`; `⋯` menus with the items and subs of the prototype per node kind; drop: the tree outlined, the folder under the pointer marked, the add row reads `放開，加入 <name> 到 <folder>/` / `Drop to add <name> to <folder>/`; folders dropped through `DataTransferItem.webkitGetAsEntry()` keep their paths; the read-only view's bar `唯讀 · 從 Confluence 讀進來的 v9` with `在 Confluence 打開`, or for a file its name and date, or for a binary file its size and `下載`; on a phone the tree is the card under the rail while Document is the view, rows 14 px with 18 px steps, `⋯` always visible, and the add row says `＋ 加檔案（手機上點這裡選檔案）` only while picking. Refused files are reported in one toast naming each with its reason.

- [ ] **Step 1: Failing Playwright tests**: `the tree lists design.md, reference pages and files in folders`; `a folder opens and closes and stays so after reload`; `clicking a PRD shows it read-only`; `dropping a folder adds its files in place` (synthesize the drop with a DataTransfer of `File`s carrying relative paths); `a refused file is named with its reason`; `Remove moves a file to the trash`; phone: `the tree is a card under the rail`.
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS**, full suite.
- [ ] **Step 5: Compare** with `file-tree.html` steps ①–④ at both sizes.  **Step 6: Commit** `feat(ui): a tree of what the design reads, under Document`.

### Task 12: Discuss wider, or the whole window

**Files:** Modify `ui/main.ts` (tab bar), `ui/side-width.ts` (`toggleWide` callers), `ui/chat.ts` (remove its own wide button), `ui/styles.css`. Test `tests/ui/chat.spec.ts` (the widen test moves), `tests/ui/discuss.spec.ts`.

Two buttons at the right of the tab bar on every tab (`.side-acts`, icons and tooltips of `file-tree.html` step ⑤): `把面板加寬到約半個視窗` / `回到一般寬度`, and `整個視窗（再按一次回來）` / `回到原本的版面`. Whole window: `#app.sidemax` (CSS from the prototype); `Esc` leaves it unless a menu or dialog is open (that closes first). Hidden at 860 px and below.

- [ ] **Step 1: Failing tests**: `Discuss can be widened from its own tab`; `the whole window shows only the header and the panel, and Esc comes back`; `the buttons do not show on a phone`; existing widen test passes from the new place.
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS.**
- [ ] **Step 5: Compare** with `file-tree.html` steps ⑤–⑥.  **Step 6: Commit** `feat(ui): the side panel widens, or takes the whole window, from any tab`.

### Task 13: Docs

**Files:** Modify `docs/guide.md` (References: roles, following, checking, review; a new "Files" section; Exports: the source macro; Files on disk: `files/`, `.trash` for files), `README.md` (one line under "Why Specfit": `**Follow what it is written from.** A PRD or another builder's design on Confluence: when it changes, the change becomes points to decide.`), spec status line `Status: implemented, <date>.`

- [ ] **Step 1:** Write them; `grep -nP "[\x{4e00}-\x{9fff}]" README.md docs/guide.md` prints nothing.
- [ ] **Step 2: Commit** `docs: references that are followed, a design's files, a wider Discuss`.
