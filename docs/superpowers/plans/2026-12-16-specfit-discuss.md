# Specfit Discuss Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Discuss tab where the agent interviews the captain about the design, and every decision ends as a comment draft.

**Architecture:** Specfit owns the discussion as an append-only log that folds into state. The agent runs through one small session interface: the Agent SDK on the installed `claude` CLI, with two Specfit tools and no file access. Answers are sent as messages, so no tool call waits for the captain.

**Tech Stack:** Bun >= 1.3, TypeScript, `@anthropic-ai/claude-agent-sdk` 0.3.348, `zod` 4.6.7, `bun test`, Playwright.

**Spec:** `docs/specs/2026-12-16-specfit-discuss-design.md`. Visual and interaction reference: the Discuss tab in `prototype/design-loop.html`.

## Global Constraints

- No API key: the session runs the `claude` on the `PATH` through `pathToClaudeCodeExecutable`. Nothing asks for or stores a credential.
- Agent options, exactly: `tools: []`, `settingSources: []`, `strictMcpConfig: true`, `allowedTools: ['mcp__specfit__ask_round', 'mcp__specfit__propose_comments']`, the model from `loadConfig`.
- `design.md` is byte-identical from the start of a discussion until drafts are confirmed.
- A round has 1 to 4 questions, each with 2 to 4 options, the recommended one first, and always a free-text answer.
- Discuss neither takes nor waits for the round lock.
- Design text in a prompt goes inside a nonce fence, as in `src/chat.ts`.
- Every new string has English and Traditional Chinese.
- Start after `docs/superpowers/plans/2026-12-16-specfit-home.md` is done.

## Review Focus

- The captain answers after the design changed (an apply, an undo, a hand edit): the next message carries the new text, and a question whose elements are gone is shown as such, not as a broken link. (Tasks 1 and 4)
- The agent ends its turn without calling a tool: its text is shown with Continue and Turn into comments; the tab never looks stuck. (Tasks 2 and 4)
- Two browser tabs answer the same round: the second gets 409 and reloads. (Task 3)
- A typed answer holds markup, `-->` or an `@sf-comment` marker: it shows as text and cannot break `design.md` once it becomes a comment. (Task 3)
- The CLI is logged out or updated in the middle of a discussion: the saved answers stay and Retry works. (Task 2)

---

### Task 1: The discussion log

**Files:**
- Create: `src/discuss/log.ts`
- Test: `tests/discuss-log.test.ts`

**Interfaces:**
- Consumes: `atomicWrite` (`src/store.ts`), `targetsOf` (`src/ids.ts`).
- Produces:

```ts
export interface Option { key: string; label: string; consequence: string }
export interface Question { id: string; title: string; question: string; why: string; targets: string[]; options: Option[]; dependsOn: string[] }
export type Answer = { pick: string } | { own: string } | { skip: true };
export interface Decision { question: Question; answer: Answer | null; status: 'open' | 'decided' | 'skipped'; version: number; commentId?: string }
export interface Draft { id: string; decisions: string[]; targets: string[]; text: string }
export interface Discussion {
  id: string; scope: string | null; session: string | null; round: number;
  decisions: Decision[]; said: { role: 'agent' | 'captain'; text: string; question?: string }[];
  drafts: Draft[] | null; noChange: { decision: string; reason: string }[];
}
export type Event =
  | { t: 'start'; scope: string | null } | { t: 'session'; id: string }
  | { t: 'round'; questions: Question[]; version: number } | { t: 'answers'; answers: Record<string, Answer>; version: number }
  | { t: 'say'; role: 'agent' | 'captain'; text: string; question?: string } | { t: 'reopen'; id: string }
  | { t: 'drafts'; drafts: Draft[]; noChange: { decision: string; reason: string }[] } | { t: 'discard' }
  | { t: 'confirmed'; made: { draft: string; comment: string }[] };
export function readDiscussion(dir: string, id: string): Discussion | null;
export function currentDiscussion(dir: string): Discussion | null;
export function startDiscussion(dir: string, scope: string | null): Discussion;
export function append(dir: string, id: string, e: Event): Discussion;
```

- [ ] **Step 1: Failing tests**
  - `answers`: a pick and an own answer become `decided`, a skip becomes `skipped`, and an unanswered question stays `open`.
  - `reopen withdraws what depended on it`: with B `dependsOn: ['A']` and C on B, reopening A makes all three `open` with `answer: null`, and leaves an unrelated D decided.
  - `a decision that became a comment cannot be reopened`: `append` throws.
  - `confirmed`: every decision of a confirmed draft gets its `commentId`; `drafts` becomes null.
  - `survives a restart`: `readDiscussion` after any sequence equals the last state `append` returned.
  - `a torn or foreign line is skipped`: an unfinished last line and a line of the wrong shape are dropped, and the rest still folds.
- [ ] **Step 2: Run** `bun test tests/discuss-log.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One JSON event per line in `<design>/.discuss/<id>.jsonl`. Ids sort by time, as `newConversation` makes them. Add `*/.discuss/` to what `ignoreChatLogs` writes.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(discuss): the discussion log`

### Task 2: The agent session

**Files:**
- Create: `src/discuss/session.ts`, `src/discuss/sdk.ts`, `src/discuss/prompt.ts`, `skills/design-discuss/SKILL.md`, `tests/fake-session.ts`
- Modify: `src/agent.ts` (`Skill` gains `'design-discuss'`), `src/skills-install.ts` if it is there (do not install this skill: it only works inside Specfit)
- Test: `tests/discuss-session.test.ts`

**Interfaces:**
- Consumes: Task 1's types; `loadConfig`, `skillText`.
- Produces:

```ts
export interface Handlers {
  onRound(qs: Question[]): string | null;          // null = shown; a string = why it is refused, returned to the agent
  onDrafts(d: Draft[], noChange: { decision: string; reason: string }[]): string | null;
  onText(text: string): void;
}
export type TurnEnd = { ok: true; session: string } | { ok: false; reason: 'missing' | 'login' | 'agent' | 'stopped' | 'timeout'; detail: string };
export interface Session { send(text: string): Promise<TurnEnd>; stop(): void; close(): void }
export type OpenSession = (o: { system: string; model?: string; resume: string | null; handlers: Handlers }) => Session;
export function sdkState(): 'ready' | 'absent' | 'noCli';
export function installSdk(onLine: (l: string) => void): Promise<void>;
export function openSdkSession(...args: Parameters<OpenSession>): Session;
export function firstMessage(d: Discussion, doc: { md: string; version: number; issues: string[]; comments: string[] }, lang: Lang): string;
export function answersMessage(d: Discussion, changed: { md: string; version: number } | null, lang: Lang): string;
export function checkRound(qs: Question[], d: Discussion, known: Set<string>): string | null;
export function checkDrafts(ds: Draft[], noChange: { decision: string; reason: string }[], d: Discussion, known: Set<string>): string | null;
```

- [ ] **Step 1: Failing tests for the checks**
  - `checkRound` refuses, naming the culprit: an unknown target, an id already used, 0 or 5 questions, 1 or 5 options, a `dependsOn` that is not a decided question.
  - `checkDrafts` refuses: an unknown target, a decided question neither in a draft nor in `noChange`, one in both, two drafts with the same targets.
- [ ] **Step 2: Failing tests for the messages**
  - `firstMessage` holds the design inside a nonce fence, the open comments and the scope. A design containing the text of a closing fence cannot close it.
  - After a restart with no session, `firstMessage` also lists every decision and open question.
  - `answersMessage` carries the design again only when the version changed.
- [ ] **Step 3: Run** `bun test tests/discuss-session.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement the checks, the messages and the skill.** `SKILL.md` covers section 4.2 of the spec and adds: ask only through `ask_round`, then end the turn; when the captain asks something first, answer in text and then call `ask_round` with the same question id; one draft per decision, or one for several decisions on the same element; no drafts for follow-on changes in other views; when nothing is left to ask, say so in one sentence.
- [ ] **Step 5: Implement `sdk.ts`.** `ask_round` and `propose_comments` are in-process tools (`createSdkMcpServer`, `tool`) whose schemas mirror `Question` and `Draft`. They call the handlers and return at once. Streaming input keeps the session open. It closes after 10 minutes idle, and the next `send` resumes it by id. A turn stops after 5 minutes without output. `ask_round` may be called again with the id of a question that is still open, which replaces it.
- [ ] **Step 6: `installSdk`** runs `bun add --omit=optional` with the two pinned versions in `<home>/.specfit/sdk/`, and `openSdkSession` imports from there. Test with a fake `bun` on the `PATH`: the exact arguments, and a failed install leaves `sdkState()` at `'absent'`.
- [ ] **Step 7: Run** `bun test`. Expected: PASS.
- [ ] **Step 8: One real run, recorded in the commit body:** on `fixtures/coffee`, with `ANTHROPIC_API_KEY` unset: one round, one typed answer, drafts. Record both wall times and the number of drafts. `design.md` must be unchanged.
- [ ] **Step 9: Commit** `feat(discuss): the agent session`

### Task 3: Routes

**Files:**
- Create: `src/discuss/controller.ts`
- Modify: `src/design-app.ts`
- Test: `tests/discuss-routes.test.ts` (with `tests/fake-session.ts`)

**Interfaces:**
- Consumes: Tasks 1 and 2; `DesignStore.addComment(target, text)`.
- Produces, under `/d/<name>/`:
  - `GET api/discuss` → `{ state: 'ready' | 'absent' | 'noCli', discussion: Discussion | null, busy: boolean }`
  - `POST api/discuss/install` → 202
  - `POST api/discuss/start {scope}`, `POST api/discuss/answers {round, answers}`, `POST api/discuss/ask {question, text}`, `POST api/discuss/reopen {id}`, `POST api/discuss/drafts`, `POST api/discuss/stop`, `POST api/discuss/retry` → 202
  - `POST api/discuss/confirm {drafts: {id, text}[]}` → 201 `{ comments: string[], version }`
  - SSE `discuss` `{ discussion, busy, live?, error? }` after every change.

- [ ] **Step 1: Failing tests**
  - `a whole discussion`: start → answers → drafts → confirm adds ordinary open comments with the edited texts, and `design.md` is byte-identical up to the confirm.
  - `the same round twice`: the second `answers` with an old `round` is 409 and changes nothing.
  - `works during an apply round`: `answers` is 202 while a fake apply runs. `confirm` then adds comments that wait for the next round.
  - `confirm is all or nothing`: one draft whose element was deleted → 409 naming it, and no comment is added.
  - `hostile text`: an own answer of `--><!-- @sf-comment id=x -->` ends as that literal comment text, and the document parses with the expected number of comments.
  - `a failed turn keeps the answers`: the fake session fails with `login`; the state still has the answers, the event carries the login hint, and `retry` sends them again.
  - `restart`: a new app on the same folder returns the same discussion and resumes with its session id. When resuming fails, it opens a new session with `firstMessage`.
- [ ] **Step 2: Run** `bun test tests/discuss-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The controller takes an `OpenSession`, so tests pass the fake. `confirm` checks every target first and then adds the comments.
- [ ] **Step 4: Run** `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(discuss): routes and events`

### Task 4: The tab

**Files:**
- Create: `ui/discuss.ts`
- Modify: `ui/side.ts`, `ui/main.ts` (tab, `D`, SSE, help), `ui/state.ts`, `ui/styles.css`
- Test: `tests/ui/discuss.spec.ts`, `tests/ui/serve.ts` (the fake session)

**Interfaces:**
- Consumes: Task 3's routes and event.
- Produces: `discussHTML(): string`, `discussFootHTML(): string`, `initDiscuss(): void`.

- [ ] **Step 1: Failing Playwright tests**, against the fake session with the prototype's questions:
  - `D` opens the tab. Start, then the first question's element is highlighted on the diagram.
  - Pick one, type one, skip one → `Send round 3/3` is enabled. The next round shows `Decided 2` and `Skipped 1`.
  - Ask about this first → the reply appears in that question's card and the question stays open.
  - Reopen a decision → the dependent one is open again, and the agent's line names it.
  - Turn into comments → edit one draft, delete one, add → the Comments tab lists the rest, and `⇧A` applies them.
  - A typed answer, the focus and the scroll position survive an SSE update.
  - `absent` shows what will be installed, its size and one button; `noCli` shows the install and login commands.
  - A turn that ends in text alone shows the text with Continue and Turn into comments.
  - A question whose element was deleted shows `no longer in the design` (and its translation) instead of a link.
  - At 390 px wide nothing scrolls sideways, and all four tab labels can be reached in English.
- [ ] **Step 2: Run** `bunx playwright test discuss`. Expected: FAIL.
- [ ] **Step 3: Implement**, porting the markup, styles and copy from the prototype. Chat stays the tab open on load.
- [ ] **Step 4: Run** `bun test && bunx playwright test`. Expected: PASS.
- [ ] **Step 5: README**: a short "Talk it through" section before "Circle it", and the sentence that it uses the existing Claude Code login and needs no API key.
- [ ] **Step 6: Manual check, recorded in the commit body:** a real discussion on `fixtures/coffee` to the end, then apply. The consistency checks pass.
- [ ] **Step 7: Commit** `feat(discuss): the Discuss tab`

---

**Before publishing to npm (not a coding task):** get Anthropic's answer on offering claude.ai login through the Agent SDK (section 5 of the spec).
