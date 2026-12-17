# Specfit: circle, talk, and fix the design until it is right

> Status: approved by the captain on 2026-12-16 (prototype: `prototype/index.html`). Name: Specfit (settled by the captain on 2026-12-16). The captain's quotes are translated from Chinese.

## 1. Intent and why

Before writing code, people should spend more time on the design: take a design (a design.md, or the Confluence PRD most companies use) and translate it into the technical documents engineers already know (an agentic sequence diagram, a database ER diagram, a user flow chart, and API docs in Swagger/OpenAPI), then, the way open-slide edits slides, **circle and talk on the diagrams, watching them change as you go**, until the design is right. This tool does only that part (the inner loop). Implementation and review after the design is settled (the outer loop) are Crew Studio's job.

open-slide (github.com/open-slide/open-slide) proved this experience: press `C` to circle an element or drag across a region and leave a sentence; the comment is saved as a marker in the source file; one click on "Apply comments" has the agent make all the changes in one go, and the result re-renders immediately. People are willing to keep editing until it is right because of two things: **feedback is fast enough, and the picture is simple enough to understand**.
Those two are the only measure of this tool's success.

Terms:
- **Inner loop (design)**: circle → talk → apply → redraw, in seconds, without touching code.
- **Outer loop (implementation)**: after the design is settled, write the code, review it, and fix it until it is right. **Out of scope for this tool**; Crew Studio owns it. What this tool hands over is the design and its exports.

## 2. Goals, non-goals, anti-goals

**Goals**
- G1 Design input in any format (design.md, pasted or exported Confluence HTML, Word/Google Docs exports) can be imported into the same kind of design file.
- G2 The design renders as five views: document, sequence, ER, user flow, API docs. When the file changes, the views redraw within one second, without going through an LLM.
- G3 In any view, circle something (click an element or drag a region) and leave a comment, typed or dictated. Comments are saved in the design file. Apply them with one click, and the agent changes only what was circled.
- G4 After each apply, the differences between the old and new versions are highlighted on the diagrams (added / changed / deleted nodes), and you can go back to any version.
- G5 The views agree with each other, guaranteed by deterministic checks (see 5.5). Inconsistencies are marked directly on the diagrams.
- G7 Everything is processed locally, and the results can be exported at the end (see 5.8).
- G9 Scenario walkthroughs can verify that the design works end to end (5.12).
- G8 General purpose: works with any repo and any coding agent CLI (Claude Code, Codex, and so on), published like open-slide as an npm package plus agent skills.

**Non-goals**
- No multi-person collaboration, permissions, or approval flow (it does not matter who owns the PRD; there is no PM sign-off flow).
- No writes to Confluence or any service that needs a login: the captain pastes the exported result back. Reading is limited to one Confluence Cloud page at a time, by its address, with `specfit import` (5.2).
- No writing code, no code review, no touching PRs, no baton: the outer loop (implementation, AI review, baton's asking until you understand) is all Crew Studio's job. This tool's agent may only change files under `design/`.
- v1 has no real-time multi-user editing of the design and no cloud hosting.
- Checking PRs against the design, and Missions (a goal plus several PRs), stay with Crew Studio (captain 2026-12-16: "Just leave the PR comparison to Crew Studio"). Studio can later read Specfit's design files and element ids and do the comparison itself.
- The agent does not raise failure scenarios (timeouts, duplicate submissions, and so on) on its own initiative: that is left to the code review stage after the code is written (captain 2026-12-16).

**Anti-goals** (technically working, but counts as failure)
- Every edit waits for an LLM to redraw the whole set of diagrams (feedback slows down, and people stop editing).
- Screens so dense that you need to read instructions to understand them.
- After import, the original text is silently rewritten or loses paragraphs, or the four kinds of diagram contradict each other without any warning.

## 3. Constraints

- C1 Runs locally: a local server plus a browser page. All files live in the user's own Specfit folder, `~/Specfit` by default, outside any repo (see 5.13).
- C2 Does not handle credentials: the tool stores no API keys. Agent calls go through the CLI the user is already logged in to.
- C3 Deterministic rendering: the same design always draws the same set of diagrams. The LLM only edits text and structured blocks.
- C4 Visuals: follow open-slide's restrained style. One focus at a time, color used only to show state (added / changed / inconsistent / has comments), and both light and dark are required.
- C5 Language: the interface comes in English, Traditional Chinese, and Simplified Chinese (Simplified is converted with OpenCC). The top bar has a language menu, and the choice is remembered. With no choice made, it follows the browser language; any other language falls back to English. The design stays in whatever language it was written in. The README and its pictures are always in English, and the pictures use an English example.

## 4. Approach (the captain chose A)

| Option | How | Trade-offs |
|---|---|---|
| **A Standalone general-purpose tool (chosen)** | Like open-slide: an npm package, `npx specfit` starts a local page; ships with agent skills (import, apply comments) | Works with any repo / agent and has the shortest inner loop; Studio is connected separately later |
| B Built into the Crew Studio review room (a "design room") | Reuses Studio's agents, Missions, and asking until you understand | Only Studio users can use it; every apply goes through Studio's execution confirmation, which slows the inner loop |
| C Extend the baton packet itself | Adds circling and applying to the packet | baton is an after-the-fact summary; it does not fit designing from scratch or "settle it, then build it" |

In the captain's words: "A general-purpose tool, like open slide." "It's all processed locally, and the results can be exported at the end." "Code waits until our design is fully settled and I give the order." "Don't worry about the outer loop, that's Crew Studio's job."

## 5. Design

### 5.1 The design file: `design/design.md`

One Markdown file, the single source of truth. The body is prose written by people; technical structure goes in fenced blocks with ids:

````markdown
## Checkout flow
After the user submits an order...

```sequence id=checkout
%% Mermaid sequenceDiagram
```

```flow id=user-checkout
%% Mermaid flowchart: user actions
```

```erd id=core
// DBML
```

```openapi id=api
# OpenAPI 3.1 YAML (only the paths this design involves are needed)
```
````

- One design can have several blocks of the same kind (for example, two sequences), each with its own id.
- Comments are stored as markers next to the block they are about (similar to open-slide's `@slide-comment`), in this format:
  `<!-- @sf-comment id=c7 target="sequence:checkout#msg-3" at=2026-12-15T10:02 status=open -->This step should check stock first<!-- /@sf-comment -->`
  `target` points to a block id plus an element (message, participant, table, field, relationship, path, operation, flow node, or body paragraph).
- History: before each apply, the whole design is snapshotted to `design/.history/<n>.md`. Undo = restore a snapshot.

### 5.2 Import (one-off, may be slow)

- `specfit import <file>`, or drag a file onto the page. Supports `.md`, Confluence's exported `.html` / `.doc`, pasted rich text, and `.docx`. On the command line it also takes the address of a Confluence Cloud page: read once, directly when it is public, else in the captain's own logged-in Chrome through Claude Code. Specfit keeps no login.
- First convert to Markdown deterministically (keeping headings, tables, and image references). The original is saved separately in `design/source/` and never rewritten.
- Then the agent (skill `/design-import`) reads the Markdown and fills in the four kinds of structured blocks. Where it cannot infer something, it leaves a "to be confirmed" comment at that spot instead of guessing.
- For a repo that already has code: during import the agent can read the repo (schema, migrations, routes, existing OpenAPI) to derive the ER and API. Derived elements are labeled with their source (`from: db/schema.sql`) and colored differently on the diagrams from elements the design adds.

### 5.3 Five views

A column on the left of the page switches views: Document · Flow · Sequence · ER · API. Each view:
- **Document**: the rendered Markdown, with comments shown as bubbles beside paragraphs. Mermaid diagrams of the document itself are drawn in place, by a bundled Mermaid.
- **Flow** (user actions) and **Sequence**: Mermaid rendered to SVG; every node / message is clickable. A flow with many branches and loops is drawn as a path running down with the outcomes of each step beside it; an edge into a step drawn elsewhere ends in a reference to it, so lines never cross.
- **ER**: DBML rendered to SVG (tables, fields, relationships), with a draggable layout (the layout is stored only in `design/.layout.json`, not in the design file).
- **API**: OpenAPI rendered as a compact documentation view (list of paths → expand to see request / response / examples), not the full Swagger UI.
  - The request body and every response that has a body show a **real JSON example** (keys with values, copyable in one click, and valid JSON when copied). A column beside each key gives its type, whether it is required, enum, and foreign key (`→ classes.id`); that column is not part of the JSON. Captain 2026-12-16: "The json response isn't written in real json key value format."
  - Example values are generated deterministically: if the schema has an `example`, use it; otherwise generate by type / format / enum (integer → 1, email → `user@example.com`, date-time → a fixed time, enum → the first value). A response-level `example` overrides the field values (for example, the error code `{ "code": "class_full", "message": … }`).
  - Schemas go in `components/schemas`, and responses refer to them with `$ref`. Arrays are shown as `[ {…} ]`. A 2xx response with only a description and no schema (except 204) counts as an inconsistency.
  - **Requests must be written out in full** (captain 2026-12-16: "If a GET request has a query string, write out its parameters too" and "also the http headers, signing algorithm, and so on"):
    - Each operation first shows one line with an example request (`GET /classes?from=2026-12-20&level=beginner&limit=20`, with example values substituted into path parameters and the query sorted by key), then lists Path / Query / Header parameters in groups: name, type (including format, enum, default, upper limit), required or not, description, example.
    - Response headers are listed too (for example, `Location` on a 201, `Retry-After` on a 429).
    - **Authentication and signing** sit in a card at the very top of the API view: the headers to send (for example `X-Client-Id`, `X-Timestamp`, `X-Nonce`, `X-Signature`), the order in which the string to sign is composed, the algorithm and encoding (for example hex(HMAC-SHA256(client_secret, string to sign))), the time window, and the error codes on failure. The card computes a **real signature value** from an example secret (browser WebCrypto), so implementers can check their own program against it.
    - Every operation has "Copy curl": the complete request, with the signing headers and body.
    - How to write it: OpenAPI `parameters` (in: path/query/header), response `headers`, and `components/securitySchemes`; signing details go in the extension field `x-signature` (`algorithm`, `encoding`, `window-seconds`, `headers`, the `string-to-sign` list, `errors`).
    - Every `{id}` in a path must have a matching path parameter; otherwise it counts as an inconsistency.
- **Cross-view linking**: hovering over an API operation also highlights the messages that call it in the sequence and the tables it reads and writes in the ER (the links come from the checks in 5.5).
- File watching: as soon as `design.md` is saved, the current view redraws within one second, keeping the scroll position and selected element.

### 5.4 Circle, comment, apply (the inner loop)

- Press `C` to enter comment mode: click an element, or drag out a region (every element in the region becomes a target). The input box takes typing, system dictation, or dictation through Here.
- Comments are listed in the right-hand panel and can be edited or deleted. You can also edit text directly in the Document view (small changes do not need the agent).
- "Apply comments" in one click (`⇧A`): hands the open comments to the agent CLI the user has configured (for example `claude -p`, `codex exec`), using the skill `/design-apply`:
  - Change only the block a comment targets and the related prose. Any other block changed along the way to keep things consistent must be listed in the reply.
  - Comments it cannot carry out or has questions about are not applied; it writes back an "agent question" at the same spot, which Discuss then asks with options.
- The page shows progress while applying. When done it redraws automatically and **highlights the differences**: added in green, changed in yellow, deleted shown as a dashed ghost for a few seconds before fading out. The right side lists what changed this round, which can be undone item by item or as a whole round.
- Target speed: rendering < 1 second. A round of applying (a few comments) depends on the agent's speed, with a target of < 30 seconds; meanwhile you can keep looking and keep circling (new comments queue for the next round).

### 5.5 Consistency checks (deterministic, no LLM)

Run on every redraw, with results marked directly on the diagrams (a red dot plus one sentence):
- An API called in a sequence (`POST /orders`) must exist in the OpenAPI, with the same method and path.
- If a data entity referenced in the OpenAPI has `x-table`, the corresponding table must exist in the ER.
- If a screen action referenced in the user flow has an `api:` annotation, the corresponding operation must exist.
- Both fields of an ER relationship exist and have the same type.
- When an OpenAPI schema has `x-table`, each of its fields must exist in that table (for example `Booking.email` ↔ `bookings.email`); a mismatch is marked on the responses that reference the schema.
- When parsing fails (broken Mermaid / DBML / YAML): keep the previous rendering and mark the line with the error; never show a blank page.

### 5.6 Chat (the Agent panel, like open-slide)

Captain 2026-12-16: "It needs a chat box like open slide." open-slide's Agent panel: press `A` to open it and drive the local Claude Code / Codex from the browser, with the current page and selected element sent along with every message. Specfit does the same:

- Press `A`, or "Agent" in the top bar, to open the "Chat" tab on the right (alongside "Comments" and "This round", open by default). `⇧A` becomes the key for applying comments.
- **Selection is context**: outside comment mode, clicking an element on a diagram selects it (dashed outline) and shows it above the input box as a removable chip; the current view is sent too. So "add a timeout retry here" is enough.
- **One continuous session** (since 2026-12-16, [design](2026-12-16-specfit-chat-session-design.md)): with Claude Code and the Agent SDK, a chat is one session that stays open, and a message is a turn of it. The agent changes a copy of the design in memory with its one tool, `edit_design`; may add, rename and delete anything; and remembers the whole conversation, also after a restart. The lock, the stale rule, the one version per message and the log are those below. Codex, a custom command, and Claude Code without the SDK keep one new agent per message.
- **Messages queue**: a message sent while a round runs waits its turn, in memory. Stopping or failing a turn holds the queue until the captain resumes it or sends another message. "New chat" drops it, and says so.
- **One message, one round**: it takes the same path as applying comments (§5.4, §5.9). The agent changes only a working copy; Specfit validates it, writes it back, saves a snapshot, and bumps the version by 1, and the diagrams redraw immediately with the differences marked.
  - The agent did not change the working copy: it is just an answer and creates no new version ("What does this API affect?", "Summarize this").
  - The agent changed it: the reply lists what changed (including changes made along the way for consistency), the new version number, and "Undo". Clicking any item jumps to that view and flashes it once.
  - It does not know what to change: the agent asks back, does not guess, and changes nothing.
  - Element ids mentioned in a reply become clickable links when they match something in the design.
- **In progress**: the top of the canvas shows "Claude Code is editing · design.md" with an outline around the canvas, and the chat shows the agent's steps line by line. Only one round runs at a time (either chat or applying comments); a message sent meanwhile waits, and you can still look at the diagrams and circle comments (queued for the next round).
- **The chat is the operation log**: each round of applying comments is recorded in the chat too ("Apply 3 comments" → result). The log is stored in `design/<name>/.chat/<id>.jsonl`, on this machine only, and does not go into `design.md`, exports, or the handoff. "New chat" starts a new log; the design stays the same.
- **The model can be chosen** (captain 2026-12-16: "Let me choose the model"): "✳ Claude Code · Opus ▾" at the top of the chat panel opens a menu (captain 2026-12-16: "Use opus for everything for now, but the model must be selectable": the default is Opus and can be changed) listing the agents and their models (Claude Code: Opus / Sonnet / Haiku; Codex: its own default). The choice is saved in `design/<name>/specfit.json` and used for both chat and applying comments; each reply shows which model was used. Show only the model name and what it is for ("Fastest, good for small edits and questions"), not prices or tokens.
- **Multi-turn**, without a session: each message's prompt carries the last 6 rounds of the same chat. It does not rely on any CLI's resume feature, so it still works after switching agents.
- Speed: a round of changes takes the same time as applying comments (measured median about 30 seconds, see `docs/measurements/2026-12-16-apply-speed.md`). Questions are read-only, with a target of < 15 seconds.

### 5.7 Visuals

- One focus at a time: the current view in the middle; chat / comments / this round's changes on the right; one line of status at the top (version, open comments, number of inconsistencies).
- Color only expresses state: has comments (blue dot), added (green), changed (yellow), inconsistent (red), from existing code (gray background).
- Animation is only for differences appearing (fade in, ghosts fading out); no infinite loops.

### 5.8 Export

`specfit export` or the button on the page writes to `design/export/`:
- `design.md` (a clean version with the structured blocks and without comment markers; a version that keeps the comments is optional)
- `openapi.yaml`, `schema.dbml`, and an `.svg` / `.png` of every diagram
- A self-contained interactive HTML page (all five views, works offline)
- A page to paste into Confluence, copied from the page as rich text (inline styles, images embedded as PNG, each also copyable alone); and a Markdown "summary of this round of changes" for people who only want to see the differences
- **Dispatch prompt (`handoff.md`)**: a self-contained prompt to give to another agent (Claude Code, Codex, ...) or dispatch through Crew Studio once the design is settled, copyable from the page in one click. Contents:
  - What to build and why (taken from the start of the design), and what is out of scope;
  - The design itself: the clean prose plus the original OpenAPI, DBML, sequence, and user flow blocks (the agent implements from these and does not need to look at the diagrams);
  - Acceptance criteria, listed deterministically from the design: every API operation must exist with request/response matching the schema, every table and relationship must have a corresponding migration, every sequence step must have a corresponding implementation, and every user flow node must be reachable and work;
  - Known limits and comments still unresolved (if any, marked "design not fully settled");
  - The design's path (`design/<name>/`) and version number, so an agent in the same repo can read the original directly;
  - **Incremental mode**: if a handoff was exported before, you can choose to export only "changes since the last handoff". The prompt then describes only the differences and the affected acceptance criteria, so an implementation already under way can catch up;
  - No tool-specific instructions: the same prompt works pasted into any agent or Studio's dispatch box. Studio can later read `handoff.md` directly as the dispatch content.

### 5.9 Agent and skills

- Config file `design/specfit.json`: the agent command (`claude -p` / `codex exec` / custom), the model (`model`, added to the command, for example Claude's `--model sonnet` or Codex's `-m <model>`; the list of selectable models, `models`, can be customized), and the language. The agent is called with permission to write only `design/` (for example, Claude's acceptEdits plus a restricted directory, or Codex's workspace-write pointed at `design/`) and does not run a shell.
- Skills shipped with the package: `/design-import` and `/design-apply`. They can be installed into Claude Code's / Codex's skills directory, or called by hand directly in the agent (as with open-slide, the page is only one of the entry points).
- The tool never stores credentials. When the agent is not logged in, it shows that CLI's login command for the captain to run.

### 5.12 Scenario walkthrough

Captain 2026-12-16: "1 and 2 are fine." Pick a scenario and press play to see whether the design works with real data, circling as you watch.

- Scenarios are written in the design file, as a new kind of block, ```` ```scenario id=last-seat ```` (YAML): a name, initial data (a few rows for each table), and steps. Each step points to a message in the sequence (`step: m4`) and can carry a request / response example and data changes (insert / update / delete, which table, which row). At an `alt`, it states which branch is taken.
- Playback: the sequence view lights up step by step (the current step is highlighted, past steps fade, and branches not taken turn gray). A panel beside it shows this step's request and response in sync, along with what the tables look like after this step (changed cells are marked). Previous step / next step / autoplay.
- Deterministic checks (no LLM): requests / responses are checked against the OpenAPI schema, and data changes against the DBML's columns, types, and enums. Mismatches are marked with a red "!", presented the same way as the consistency checks. A scenario that points to a message that does not exist, or does not say which branch it takes, is marked red too.
- Circling and commenting work as usual: press `C` to circle any step of a scenario or any cell of a table and leave a comment. When applying, the agent can change the scenario itself or the design block whose problem it exposed.
- Where scenarios come from: the captain writes them by hand, or leaves a comment asking the agent to draft one (for example, "add a scenario where two people grab the last spot at the same time"), and the agent writes the scenario block into the design through the apply flow.
- v1 supports only steps that run in order. "Two people at the same time" is expressed with `actor: A / B` on the steps to mark the interleaving; there is no real concurrent simulation.
- Handoff: each scenario becomes one acceptance criterion ("Scenario 'last spot' works end to end: …") with its steps and data, usable directly as a test case.

### 5.13 Where designs live

Captain 2026-12-16: "Can it have its own deck, like open-slide, to hold these local spec materials? Don't stuff them into every repo and into version control." This replaces `design/` in the repo as the default; where other sections say `design/<name>/`, read `~/Specfit/<name>/`.

- One folder per design: `~/Specfit/<name>/` with `design.md`, `source/` (the imported original and materials), `export/`, `.history/`, `.chat/` and `.discuss/`. Shared settings are in `~/Specfit/specfit.json`.
- `specfit` with no name opens a home page from any directory: every design, when it last changed, its open comments, and New / Import. `specfit <name>` opens one directly.
- The location can be changed (a setting, or `SPECFIT_HOME`). `--here` keeps a design in the current project's `design/` for those who want it in version control.
- Undo and versions do not depend on git: they are Specfit's own snapshots.
- A design can link to a repo by path, read-only, so import can derive the ER and API from existing code. The link is stored on this machine and never exported.
- The handoff prompt is already self-contained. It gives the design's absolute path for an agent on the same machine, instead of assuming the same repo.
- The agent may write only inside the one design's folder.
- Nothing backs this folder up. The home page says so once; syncing the folder is up to the user.
- Until this is built, running the current build from `~/Specfit` works, with files under `~/Specfit/design/<name>/`.

### 5.10 Relationship with Crew Studio (later, not in v1)

- Crew Studio: a Mission's material can be a `design/` folder, and opening it shows the Specfit page. Once the design is settled, Studio dispatches the coding and runs AI review and baton (asking until you understand). Design problems found in review come back to Specfit to be handled as comments. Specfit itself does not know about Studio or baton.

## 6. First test case (my proposal)

Run through it once with the design for Crew Studio's own next stage (for example, "every Mission has its own Firstmate"): import → circle and fix until it is right → export; then hand it to Studio for the outer loop.
Reasons: the new feature is built on existing code, so import exercises both "derived from code" and "newly designed" elements; the captain knows it best; and it touches no company content. The captain tries company Confluence PRDs privately on their own machine, and they do not go into any repo.

## 6.5 Designer's decisions (added after the builder check; the captain can overrule them)

- **Multiple designs**: a repo can have several, at `design/<name>/design.md` (one per feature, each with its own `.history/` and `export/`, and a `specfit.json` that inherits the parent settings). Designs are kept as living docs and not archived. The CLI uses `specfit <name>`.
- **Stable element IDs**: comments and differences both rely on explicit IDs. Mermaid uses `%% @id verify-stock` line annotations, DBML uses table/field names (stable by nature), OpenAPI uses `operationId` (the tool fills in missing ones), and body paragraphs use the heading path plus `<!-- @id … -->`. The agent must give an ID to every element it adds and must not change existing IDs. The clean export (5.8) strips all `@id` annotations, so nothing noisy is pasted back into Confluence.
- **Undo**: v1 only supports undoing a whole round (restoring a snapshot) and "go back to any version". The right side still lists this round's changes by comment, to help decide whether to undo the whole round. Undoing item by item is left for later.
- **Entry point for outside feedback**: any text feedback (for example, review results from Studio's outer loop) can be pasted into the page or imported with `specfit comment --from <file>`. Each item becomes an unattached comment, which the captain then drags onto the matching element.

## 7. Left to the builder

Tech stack (my suggestion: a local Bun + TypeScript server, lightweight React for the page, and pinned versions of Mermaid, the DBML renderer, and the YAML parser), which libraries to use or write for DBML → SVG and the compact OpenAPI view, how difference highlighting is implemented, how files are watched, how many snapshots to keep, and the package and CLI names.

## 8. To be decided

- ~~The tool's official name~~: settled as Specfit. The captain still needs to register the npm package name and domain.
- Whether to open-source it, and under which GitHub account.

## From a PRD

Importing a PRD, picking your part of it, the references a design keeps and regenerating from them are specified in [From a PRD to a design spec](2026-12-17-specfit-from-prd-design.md).
