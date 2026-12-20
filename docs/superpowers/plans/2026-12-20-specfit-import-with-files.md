# Files Added While Importing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The home page's Import takes related files and folders that land in the new design's `files/` before the import agent runs, and the per-file limit becomes 20 MB.

**Architecture:** The import request gets a `hold` flag; a held import makes the design and converts the document but does not start the agent stage until `POST /api/import/go`. The home page uploads the files one by one to the new design's existing `POST /api/files` in between. The design-import agent reads the design's files like generate does.

**Tech Stack:** Bun 1.3, TypeScript, Playwright for UI tests.

**Spec:** docs/specs/2026-12-20-specfit-import-with-files-design.md

## Global Constraints

- No Chinese in repo docs, README, skills or code comments; UI copy goes through `T(en, zh)`; tests and fixtures may hold Chinese.
- No company or product names, Confluence page content or page ids anywhere in the repo.
- No real agent, Codex or Confluence calls in tests: use the fakes (`tests/fake-agent.ts`, the injected `Pages` in `tests/ui/serve.ts`).
- The UI matches the approved prototype `.superpowers/prototypes/import-files.html` (desktop steps ①–④, phone ①–③); compare screenshots at 1440×900 and 390×844.
- 20 MB a file: `MAX_FILE_BYTES = 20 * 1024 * 1024`; the server body cap is that plus 64 KB. The imported document keeps `MAX_IMPORT_BYTES` (2 MB).
- Refusal reasons in the form come from the server's `code` (path, size, secret, hidden, link, case, exists, folder, file, write, busy) mapped to `T(en, zh)`, as `reason()` in ui/file-tree.ts does; reuse it, do not copy it.
- No `prompt`/`confirm`/`alert`.

## Review Focus

1. A refused file in the form (secret name, 25 MB, dot-file) never blocks the import of the others; the person sees why, in their language.
2. The page is closed or the network fails between hold and go: the design is left with its converted text, no agent running, no lock held; a later import into a new design works.
3. A PRD import and an exported page with files: no hold, files uploaded, the design opens; nothing waits on a `go` that never comes.
4. A folder with nested folders and a `.DS_Store`: paths kept, the hidden file skipped in the page.
5. `go` twice, or `go` on a design that was never held: the second answers 409 and starts nothing.

---

### Task 1: 20 MB a file, the import agent reads files, hold and go

**Files:**
- Modify: `src/files.ts` (MAX_FILE_BYTES), `src/server.ts` (MAX_BODY_BYTES and its comment; `importDesign` passes `hold` through), `ui/file-tree.ts` (its 2 MB page-side limit and the size reason now say 20 MB), `src/importer.ts` (`importStage` reads the design's files), `src/design-app.ts` (`startImport` honours `hold`; new `POST /api/import/go`)
- Test: `tests/files.test.ts`, `tests/files-routes.test.ts`, `tests/import.test.ts`, `tests/server.test.ts` or `tests/home-server.test.ts` (wherever the home import route is tested), `tests/ui/files.spec.ts`

**Interfaces:**
- Produces: form field `hold=1` on `POST /api/designs/import` (home) and `POST /api/import` (design). A held import answers 202 with `{ name, source, version, held: true }` and starts no stage; a PRD import or an exported page ignores `hold` (no stage anyway) and answers as today.
- Produces: `POST /d/<name>/api/import/go` → 202 `{ at }` and starts the stage held for this design; 409 when nothing is held or a round runs.
- Produces: `importStage` passes the design's files (`taskFiles(dir, FILES_BUDGET)`, `leftNames`, `FILES_SENTENCE`) to the agent the way `src/generate.ts` does, files first and repos getting `budgetLeft`.

- [ ] **Step 1: Write the failing tests**
  - files: a 19 MB file is added; a 21 MB file is refused with code `size` and a reason naming 20 MB.
  - files route: a 19 MB multipart POST is accepted (not a bodyless 413).
  - import: a held design-spec import returns `held: true`, runs no agent (the fake agent's call count stays 0), leaves no round; `go` starts it and the fake agent sees the text of a file put in `files/` before `go`; a second `go` is 409; `go` on a never-held design is 409.
  - import stage: the prompt the fake agent receives names `FILES_SENTENCE` and holds the file's text; with a file over the budget, its name is listed and its text is not.
  - Playwright (files.spec): dropping a file of 3 MB into the tree now adds it.
- [ ] **Step 2: Run them, watch them fail** — `bun test tests/files.test.ts tests/import.test.ts …` and `bunx playwright test tests/ui/files.spec.ts`; expected failures on the 20 MB values, the missing `held`, the missing route and the missing files block.
- [ ] **Step 3: Implement** as in Interfaces. The held state is kept in memory per design (the prepared import); `go` takes it, clears it, then starts the stage exactly as `startImport` does today (one function shared by both, not copied).
- [ ] **Step 4: Run the tests, then the whole suites** — `bunx tsc --noEmit`, `bun test`, `bunx playwright test --workers=4`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat: files go in before the import agent runs, and a file may be 20 MB`

### Task 2: Related files in the home Import form

**Files:**
- Modify: `ui/home.ts`, `ui/styles.css`; extract the folder walk (`webkitGetAsEntry`, dot-file skip) and `reason()` from `ui/file-tree.ts` into a small shared module (e.g. `ui/drop-files.ts`) used by both
- Test: `tests/ui/home.spec.ts`

**Interfaces:**
- Consumes: Task 1's `hold`, `POST /d/<name>/api/files` (one file per request, `path` field as in the tree's upload), `POST /d/<name>/api/import/go`.

- [ ] **Step 1: Write the failing Playwright tests** (home.spec):
  - The form shows the part "Related files (optional)" / 「相關檔案（選填）」 under the repos, with a drop area whose tooltip explains it; the drop area for the document is unchanged.
  - Dropping (synthetic DataTransfer) `brand/brand-copy.md`, `notes.md`, `.env` and a 21 MB file lists four rows: two with sizes and ✕, `.env` and the big one struck through with their zh reasons; the summary says 2 files. ✕ removes a row.
  - Import as a Design spec with files: requests in order are the import with `hold=1`, one `api/files` POST per accepted file, then `api/import/go`; the design opens and its tree holds `brand/brand-copy.md` and `notes.md`.
  - Import as a PRD with files: no `hold`, no `go`; files uploaded; the design opens with them.
  - A file upload that fails (route answers 500 once): the others still go in, `go` still runs, and the design opens (the failure is listed in the form before leaving, or as a toast on the design — pick one and test it).
- [ ] **Step 2: Run them, watch them fail.**
- [ ] **Step 3: Implement** to match the prototype: the markup and CSS of the new part are in `.superpowers/prototypes/import-files.build.ts` (`NEW_CSS`, the `form()` helper). Phone: the drop area reads 「加相關檔案」 and opens the picker.
- [ ] **Step 4: Screenshots** of the built form (empty, dragging over, list with refusals) and of the opened design at 1440×900 and 390×844, compared with the prototype steps; fix what differs.
- [ ] **Step 5: Run** `bunx tsc --noEmit`, `bun test`, `bunx playwright test --workers=4`. Expected: all pass.
- [ ] **Step 6: Commit** — `feat(home): bring related files in with the import`

### Task 3: Docs

**Files:**
- Modify: `docs/guide.md` (Import: related files; Files: 20 MB), `docs/specs/2026-12-20-specfit-import-with-files-design.md` (status line → `Status: implemented, 2026-12-20.`)

- [ ] **Step 1:** Update the guide's Import section with the related files (what they are for, the same refusals, 20 MB) and the Files section's limit; check every relative link resolves and `grep -nP "[\x{4e00}-\x{9fff}]" docs/guide.md` prints nothing.
- [ ] **Step 2: Commit** — `docs: related files on import; 20 MB a file`
