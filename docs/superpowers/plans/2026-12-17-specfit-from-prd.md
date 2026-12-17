# From a PRD to a design spec: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Importing asks whether the document is a PRD or a design spec. A PRD is kept as a reference. The builder picks their part of it, and only then is a `design.md` generated for that part. A design keeps any number of references (pages, Figma, repos), and can be regenerated from them.

**Architecture:**
- References live in the design's `.local.json` beside today's repo `links`, and Specfit mirrors them into a marked `## References` section of `design.md`.
- A PRD import saves the source and writes a title-only `design.md`. A one-shot agent call (new skill `design-scope`) proposes the pieces of work, which the page shows as a checklist.
- The pick starts a generate round: `importRound` with a new skill `design-generate`, which gets the PRD as files in the working folder.
- Regenerate re-reads the PRD references and reruns that round, with the saved scope and the decisions confirmed in Discuss.

**Tech Stack:** Bun 1.3, TypeScript, vanilla TS page in `ui/`, `bun test`, Playwright, fake agent `tests/fake-agent.ts`.

**Spec:** `docs/specs/2026-12-17-specfit-from-prd-design.md`

## Global Constraints

- No Confluence or Figma token. Pages are read only through `readPage` in `src/confluence.ts`: public pages directly, otherwise in the captain's Chrome.
- The Agent SDK, no API key. Tests never run a real agent; they use `tests/fake-agent.ts` modes.
- No Chinese in repo documents (README, docs, skills, code comments). Page strings use `T('en', '中文')` and stay translated.
- No company content (pages, product or company names from real work) in code, tests or docs.
- Keep it small: no requirement numbering and no coverage engine (spec, Non-goals).
- Nothing writes into a linked repo.
- A design spec import (the default) behaves exactly as today.

## Rulings made while planning (the spec left these open)

- **Scope is a checklist card, not a Discuss question.** Discuss questions need element targets and take one option (`src/discuss/session.ts` `checkQuestion`). An empty design has no elements, and scope is a multi-pick. The card has the agent's pieces, free text and repo rows; questions about the PRD can go to Chat. If this is wrong, the cost is one task (Task 6) redone as Discuss changes.
- **The References section is bounded by `<!-- specfit:references -->` and `<!-- /specfit:references -->`.** Specfit rewrites only what lies between them. The skills tell agents to leave it alone.
- **Page references are stored in `.local.json`** (as links are). `design.md`'s section is the portable copy.
- **PRDs reach the agent as files** (`prd/<n>-<slug>.md` in the working folder), never quoted in the prompt, so a long PRD never hits the prompt budget.
- **Regenerate rewrites the whole design in one round, so one version.** It keeps the ids of elements that are still the same element.

## Review Focus

1. A PRD reference whose page can no longer be read (logged out, deleted) during Regenerate: nothing changes, and the reason is shown. Pinned in Task 8.
2. Editing references while a round runs: 409, and nothing written. Pinned in Task 2.
3. The scope proposal failing (no login, agent error): the card says why, offers Retry, and still allows a free-text scope. Pinned in Task 5/6.
4. A non-Confluence address marked as a PRD: it is kept as a link, and Regenerate says it was not read. Pinned in Task 8.
5. The captain's own text next to the References section is never touched when references change. Pinned in Task 1.

---

### Task 1: References model and the References section

**Files:**
- Create: `src/refs.ts`
- Modify: `src/link.ts` (export the `.local.json` read/write helpers for a second key)
- Test: `tests/refs.test.ts`

**Interfaces:**
- Produces:
  - `export interface PageRef { url: string; kind: 'page' | 'figma'; prd?: true }`
  - `export function refKind(url: string): 'page' | 'figma'`: `figma` when the host is `figma.com` or ends in `.figma.com`.
  - `export function readRefs(dir: string): PageRef[]`, `addRef(dir, ref): boolean` (false when the url is already there), `removeRef(dir, url): boolean`, `setPrd(dir, url, prd: boolean): boolean`.
  - `export const REFS_START = '<!-- specfit:references -->'`, `REFS_END = '<!-- /specfit:references -->'`
  - `export function referencesMarkdown(refs: PageRef[], links: Link[], lang: Lang): string`: the section, markers included. A heading (`## References`, `## 參考資料`, `## 参考资料`), then one bullet per item: pages as `[url](url)` with a "PRD" tag when `prd`, Figma as `Figma: [url](url)`, repos as `` `folder` · `branch` ``. Empty refs and links give `''`.
  - `export function withReferences(md: string, section: string): string`: replaces the marked section, or appends it after the first heading's paragraph when absent. With `section === ''`, it removes the section.
- Store refs under the key `refs` in `.local.json`, writing through the same atomic write `writeLinks` uses. Rewriting `links` keeps `refs` and the other way round.

- [ ] **Step 1: Write failing tests** in `tests/refs.test.ts`:
  - `refKind('https://www.figma.com/design/abc/X')` → `'figma'`, a Confluence address → `'page'`.
  - Add, add again → false, set PRD, remove; `.local.json` keeps an existing `links` array untouched.
  - `withReferences` replaces only between the markers. Text before and after the markers, a captain's paragraph included, is byte-for-byte the same.
  - `withReferences(md, '')` removes the markers and what is between them, and nothing else.
  - A section is appended under the title when none exists.
- [ ] **Step 2:** `bun test tests/refs.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `src/refs.ts`. Generalise `writeLinks` in `src/link.ts` into `writeLocalKey(dir, key, value)` and use it for both.
- [ ] **Step 4:** `bun test tests/refs.test.ts tests/link.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(refs): a design's references, and the References section`.

### Task 2: References API on a design, and the panel on its page

**Files:**
- Modify: `src/design-app.ts` (doc view, routes), `ui/state.ts` (`DocView.refs`), `ui/main.ts` (header), `ui/styles.css`
- Create: `ui/refs-modal.ts`
- Test: `tests/server.test.ts` (new describe), `tests/ui/refs.spec.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - Doc view: `refs: { pages: PageRef[]; repos: { path: string; folder: string; branch: string }[] }`. This replaces `links`, so every `d.links` use in `ui/` moves to `d.refs.repos`.
  - `POST /api/refs` takes `{ url, prd? }` or `{ repo, branch? }`. A repo goes through `resolveLink`, then `addLink`; a bad path is 400 with LinkError's message. Answers 201 `{ version }`.
  - `DELETE /api/refs` takes `{ url }` or `{ path, branch }`. Answers 200 `{ version }`.
  - `PATCH /api/refs` takes `{ url, prd: boolean }`.
  - Every write rewrites `design.md`'s section with `withReferences(md, referencesMarkdown(...))` through the store, as one version noted `references`, then calls `changed()`.
  - Every write is 409 `busy: …` while `round` is set.
  - `ui/refs-modal.ts`: `openRefs(d: DocView): void`. A modal listing pages (with a PRD toggle and ✕), Figma (✕), repos (✕). Below the list: an address input that adds a page or Figma by `refKind`, and a path input plus branch input that add a repo.
  - The header's `#docLinks` line becomes a button `#btnRefs`: "References · N" / "參考資料 · N", always shown, opening the modal.

- [ ] **Step 1: Write failing server tests:**
  - Add a page, a Figma address and a repo (a temp git work tree, as in `tests/link.test.ts`). `GET /api/doc` lists all three, and `design.md` has the section with all three.
  - Remove the page: it is gone from both.
  - While a fake round runs (`FAKE_AGENT=sleep`), POST is 409 and `design.md` is unchanged.
- [ ] **Step 2: Write a failing Playwright test** `tests/ui/refs.spec.ts`:
  - Open the modal, add `https://acme.atlassian.net/wiki/spaces/X/pages/1/A`, toggle PRD, and add a Figma address.
  - The header reads "References · 2" (in English, as the tests run).
  - The Prose view shows the section, with both links.
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** `bunx tsc --noEmit && bun test tests/server.test.ts && bunx playwright test tests/ui/refs.spec.ts tests/ui/page.spec.ts`. Expected: PASS.
- [ ] **Step 6:** Commit `feat(refs): add, remove and mark references from the design page`.

### Task 3: Import kind and several repos (home page, server, CLI)

**Files:**
- Modify: `ui/home.ts`, the empty design's drop/pick/paste import on the design page (find it with `grep -n "api/import" ui/*.ts`; it gets the same kind control), `src/server.ts` (`importDesign`), `src/design-app.ts` (`startImport`), `bin/specfit.ts` (`importCommand`, USAGE), `src/importer.ts` (`prepareImport` opts)
- Test: `tests/home-server.test.ts`, `tests/import.test.ts`, `tests/ui/home.spec.ts`

**Interfaces:**
- Consumes: Task 1 (`addRef`).
- Produces:
  - Form field `kind`: `'prd' | 'design'`, default `'design'`. Repeated `repo`/`branch` pairs, read with `form.getAll` and paired by position. An empty repo row is skipped.
  - `prepareImport(input, { …, kind?: 'prd' | 'design' })`. With `'prd'`, it saves the source and writes `design.md` as the document's first heading (or the file's name) plus a references section, and writes `prd.json` (Task 4 defines it). It returns `Prepared` with `prd: true`.
  - An import by address adds that address with `addRef(dir, { url, kind: refKind(url), ...(kind === 'prd' ? { prd: true } : {}) })`.
  - CLI: `specfit import <file|address> [--prd] [--repo P [--branch B]]...`. Each `--branch` belongs to the `--repo` before it, and a `--branch` with no `--repo` before it is an error.
  - Home form:
    - A two-option segmented control at the top: "Design spec" / "設計規格" (default) and "PRD" / "PRD（還沒有設計）".
    - The repo and branch inputs become rows, with a "+ Another repo" / "＋ 再加一個倉庫" button adding a row.
    - The submit button reads "Import".

- [ ] **Step 1: Write failing tests:**
  - Server: an import with two repo rows links both.
  - Server: an import with `kind=prd` of a Markdown file makes `design.md` that holds only the title and the section, plus `prd.json`, and runs no agent. Use `FAKE_AGENT=crash`, so a run would fail the test.
  - Server: a Confluence address with `kind=prd` (fetch faked as in the existing address test) is stored as a PRD reference.
  - CLI (`tests/import.test.ts`): `--repo a --repo b --branch x` links a on its checked-out branch and b on x. `--branch` first is an error.
  - UI: the kind control and "+ Another repo" are present. Two rows submit two `repo` fields (check the request with `page.waitForRequest`).
  - UI: dropping a file on an empty design with "PRD" chosen sends `kind=prd`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bun test tests/home-server.test.ts tests/import.test.ts && bunx playwright test tests/ui/home.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(import): say whether it is a PRD; link several repos`.

### Task 4: PRD state and the design page's PRD stage

**Files:**
- Create: `src/prd.ts`
- Modify: `src/design-app.ts` (doc view, `startImport` 202 body), `ui/state.ts`
- Test: `tests/prd.test.ts`

**Interfaces:**
- Produces:
  - `prd.json` in the design folder:
    ```ts
    export interface PrdState {
      sources: string[];                 // file names under source/, oldest first
      pieces: { id: string; title: string; summary: string }[] | null;   // null until proposed
      scope: { picked: string[]; note: string } | null;                  // null until decided
      generated: number | null;          // the version the last generate round made
    }
    ```
  - `readPrd(dir): PrdState | null` (null when there is no file, or a broken one, which `prdProblem(dir)` explains), and `writePrd(dir, s: PrdState): void` (atomic).
  - `prdMarkdown(dir): { name: string; md: string }[]`: each source converted with `toMarkdown`, named `prd/<n>-<slugName(title)>.md`.
  - Doc view gains `prd: { stage: 'scope' | 'generating' | 'designed'; pieces: …; scope: …; error?: string } | null`.
    - `'scope'` while `scope` is null.
    - `'generating'` while the generate round runs.
    - `'designed'` once `generated` is set.

- [ ] **Step 1:** Write failing tests: write/read round-trip; a broken file reads as null with a reason; `prdMarkdown` converts an HTML source and a Markdown source.
- [ ] **Step 2:** Run `bun test tests/prd.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Task 3's `prepareImport` (`kind: 'prd'`) writes `{ sources: [source], pieces: null, scope: null, generated: null }`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(prd): a PRD design's state`.

### Task 5: Proposing the pieces of work (`design-scope`)

**Files:**
- Create: `skills/design-scope/SKILL.md`, `src/scope.ts`
- Modify: `src/agent.ts` (`Skill` union), `src/design-app.ts` (route, start after a PRD import), `tests/fake-agent.ts` (modes `scope`, `scope-bad`), `src/skills-install.ts` if it lists skills by name
- Test: `tests/scope.test.ts`

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `export async function proposeScope(dir: string, config: AgentConfig, opts: { lang: Lang; signal?: AbortSignal; onLine?(l: string): void }): Promise<{ ok: true; pieces: PrdState['pieces'] & {} } | { ok: false; reason: FailReason; detail: string }>`
    - Run `runAgent` once (skill `design-scope`) in a fresh temp folder that holds the PRD files from `prdMarkdown` and the repo files the import gets (`repoFiles`). Remove the folder afterwards.
    - The prompt names the files and the language, and holds the page references as data, fenced with a nonce as `importPrompt` does.
    - Parse lines of the reply of the form `piece: <id> | <title> | <summary>`. The id matches `[a-z0-9-]{1,40}`. Keep 2 to 8 pieces; anything else is `{ ok: false, reason: 'contract' }`.
    - Save the pieces with `writePrd`.
  - `POST /api/prd/propose`: 202. It runs `proposeScope`, broadcasts `prd` with the doc view's `prd`, and is 409 while a round or a proposal runs. `startImport` calls it right after a PRD import.
  - The skill:
    - Read the PRD files, and list the pieces of work a builder could own: by service, client, or capability, as the PRD divides it.
    - Each piece gets one line, in the captain's language.
    - Do not design anything, and do not judge the PRD.

- [ ] **Step 1: Write failing tests:**
  - The fake `scope` mode prints three pieces. The test checks they are saved and returned.
  - `scope-bad` prints one piece: contract failure, and nothing saved.
  - The prompt (recorded with `FAKE_RECORD`) fences the reference URLs, and does not quote the PRD text.
- [ ] **Step 2:** Run `bun test tests/scope.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, plus `bun test tests/skills.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(prd): the agent proposes the pieces of work in a PRD`.

### Task 6: The scope card

**Files:**
- Create: `ui/scope-card.ts`
- Modify: `ui/side.ts` (shows the card in place of the side tabs' body while `prd.stage !== 'designed'`), `ui/main.ts` (event `prd`), `src/design-app.ts` (`POST /api/prd/scope`), `ui/styles.css`
- Test: `tests/ui/prd.spec.ts`, `tests/server.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4, 5, 7 (`generateDesign`; until Task 7 lands, the route answers 202 and stores the scope only).
- Produces:
  - `POST /api/prd/scope` with `{ picked: string[]; note: string; repos: { repo: string; branch?: string }[] }`.
    - At least one piece is picked, or the note is not empty; otherwise 400.
    - Every picked id is a known piece; otherwise 400.
    - Repos are linked as in `POST /api/refs`.
    - Then it saves `scope` and starts the generate round. 202.
  - The card:
    - Title: "Which part is yours?" / "哪幾塊是你負責的？"
    - One checkbox per piece (title bold, summary muted), then a free-text textarea, then repo rows prefilled with the linked repos, then "+ Another repo".
    - Button: "Write the design" / "產生 design".
    - While the proposal runs: "Reading the PRD…" / "正在讀 PRD…". On failure: the reason, plus a "Retry" button; the free text and the button stay usable.
    - While generating: the round's lines, as the import shows them today.

- [ ] **Step 1: Write failing tests:**
  - UI with fake `scope`: after a PRD import the card lists three pieces. Picking two and typing a note sends them; the request body is checked.
  - UI with fake `crash`: the card shows the failure and Retry. A note alone is accepted.
  - Server: picked ids that are not pieces get 400.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bunx playwright test tests/ui/prd.spec.ts && bun test tests/server.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(prd): pick your part of the PRD`.

### Task 7: Generating the design (`design-generate`)

**Files:**
- Create: `skills/design-generate/SKILL.md`
- Modify: `src/agent.ts` (`importRound` takes `skill?: Skill`, default `'design-import'`), `src/importer.ts` or a new `src/generate.ts`, `src/design-app.ts`, `tests/fake-agent.ts` (mode `generate`), skills `design-apply`, `design-chat`, `design-chat-session`, `design-import` (one line each: leave the section between the references markers as it is)
- Test: `tests/generate.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 4, 6.
- Produces:
  - `export async function generateDesign(dir: string, config: AgentConfig, opts: RoundOpts & { lang: Lang; decisions?: string[] }): Promise<ImportResult>`
    - Run `importRound` with skill `design-generate`.
    - The files are the PRD files (`prdMarkdown`) and the repo files.
    - The prompt holds, fenced as data: the scope (picked pieces with titles and summaries, then the note), the page and Figma references, and `decisions` (Discuss decisions as JSON lines, for Task 8).
    - It names `prd/` and `repo/`, and says: write the whole design for this scope in the working file; keep the references section and the title; mark what the PRD does not settle with the pending prefix.
    - On success, set `prd.generated` to the new version.
    - Note: `generate` for the first run, `regenerate` for Task 8.
  - The skill says:
    - Prose first. Then architecture, flows, sequences, ER and API blocks, in the formats `design-import` uses (link to it, do not copy).
    - Only the scope's part. Other teams' parts go in one short "Depends on" section of interfaces, not drawn.
    - Use the repo files for the ER and API where they cover it.
    - Keep the ids of elements that already exist and are the same element.

- [ ] **Step 1: Write failing tests:**
  - Fake `generate` writes a flow block and one pending comment. The test checks `design.md` has the flow, the references section and the title; `prd.json` `generated` equals the version; the history note is `generate`.
  - The recorded prompt holds the picked pieces and no PRD text.
  - The `prd/` files are in the working folder while it runs; the fake checks they exist.
- [ ] **Step 2:** Run `bun test tests/generate.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement, and wire `POST /api/prd/scope` to it as a round: it broadcasts import-like start, line and done events so the page shows progress, and holds the round lock.
- [ ] **Step 4:** Run, plus `bun test tests/agent.test.ts tests/import.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(prd): write the design for your part`.

### Task 8: Regenerate

**Files:**
- Modify: `src/design-app.ts` (`POST /api/prd/regenerate`), `src/prd.ts` (`refreshSources`), `ui/refs-modal.ts` (button), `tests/fake-agent.ts` if needed
- Test: `tests/generate.test.ts`, `tests/ui/refs.spec.ts`

**Interfaces:**
- Consumes: Tasks 1, 4, 7.
- Produces:
  - `export async function refreshSources(dir: string, read = readPage): Promise<{ sources: string[]; notes: string[] }>`
    - Re-read every PRD page reference that `parsePageUrl` accepts, and save each as a new source (`saveSource`).
    - Keep file sources that are not tied to an address.
    - An address it cannot read throws `ImportError` naming it. The caller then changes nothing.
    - A PRD reference that is not a Confluence page goes into `notes` ("kept as a link, not read").
  - `POST /api/prd/regenerate`: 409 while busy, and 400 when the design has no PRD or no scope. Otherwise `refreshSources`, then `writePrd` with the new sources, then `generateDesign` with the decided decisions from `currentDiscussion(dir)` (`status === 'decided'`, as JSON of question title and answer). 202.
  - The modal shows "Regenerate the design" / "重新產生 design" when `d.prd` is not null. It asks for confirmation inside the modal (no browser dialog), saying the design is replaced by one new version that Z takes back.

- [ ] **Step 1: Write failing tests:**
  - With a faked reader returning new text, regenerate saves a second source and makes one new version noted `regenerate`. The prompt holds a decided Discuss decision written into the log with `append`.
  - With a reader that throws, it is 400 or 502 with the address in the message, and `design.md`, `prd.json` and `source/` are unchanged.
  - A Figma PRD reference ends up in `notes`.
  - UI: the button appears only for a PRD design; confirming starts the round.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bun test tests/generate.test.ts && bunx playwright test tests/ui/refs.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(prd): regenerate the design from its references`.

### Task 9: Documents and the full run

**Files:**
- Modify: `README.md` (import section: the two kinds, references, regenerate; `specfit import` usage line), `docs/specs/2026-12-15-specfit-design.md` (a short section pointing to the new spec), `docs/specs/2026-12-17-specfit-from-prd-design.md` (status: implemented; the rulings above under "Decided while building")

- [ ] **Step 1:** Write the docs, in English only.
- [ ] **Step 2:** `bunx tsc --noEmit && bun test && bunx playwright test`. Expected: all pass. The known flaky `home-server.test.ts` port test may fail once; rerun it alone to confirm.
- [ ] **Step 3:** `git diff origin/main -- README.md docs skills | grep -P '[\x{4e00}-\x{9fff}]'` prints nothing.
- [ ] **Step 4:** Commit `docs: from a PRD to a design spec`.
