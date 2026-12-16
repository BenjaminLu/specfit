![Specfit: circle it, say what is wrong, and fit the design before you write the code](docs/assets/hero.png)

# Specfit

Fit the design before you write the code. Specfit turns a design document into diagrams you can point at. Circle what is wrong, say why, and your own coding agent fixes the design while you watch.

Everything lives in one Markdown file in your repository, `design/<name>/design.md`. The diagrams are drawn from it, so they never drift from the text. Specfit writes only under `design/` (in your repository; `specfit skills install` writes to your agent's skills folder); it never touches your code.

The banner shows the prototype. The other pictures are screenshots of the page on the example design in [`fixtures/coffee-en`](fixtures/coffee-en), with a stand-in agent; `bun scripts/screenshots.ts` takes them again.

## Install

Specfit runs on [Bun](https://bun.sh) 1.3 or newer. It is not on npm yet, so run it from a checkout:

```bash
gh repo clone BenjaminLu/specfit && cd specfit
bun install
bun link                       # puts `specfit` on your PATH
```

Or, without linking, use `bun run /path/to/specfit/bin/specfit.ts` wherever this README says `specfit`.

Once it is published, `bunx specfit` (or `npx specfit`, with Bun installed) will be enough.

Specfit runs the Claude Code or Codex CLI already on your machine, logged in as you. See [Agent](#agent).

## Commands

Run them at the root of the repository the design belongs to.

| Command | What it does |
| --- | --- |
| `specfit <name>` | Opens `design/<name>/design.md` in your browser, creating it from a one-line template if it is not there. `--port N` (default 4870), `--no-open`. Ctrl-C stops it. When the design is already open in another Specfit, it opens that one instead. |
| `specfit` | Opens the only design, or lists them. |
| `specfit import <file>` | Turns a `.md` or `.html` document into a design. `--name N`, else the document's first heading. `--force` replaces a design that already has blocks or open comments. |
| `specfit export [name]` | Writes the exports to `design/<name>/export/` and prints their paths. `--kind K` (repeatable), `--delta`, `--comments`. |
| `specfit skills install` | Copies Specfit's agent skills into Claude Code (`--claude`, the default) or Codex (`--codex`). `--force` replaces a different version. |

`specfit --help` prints all of them.

## The loop

1. **Look.** Five views of one design. Press `1` to `5` to switch.

   | Key | View | Drawn from |
   | --- | --- | --- |
   | `1` | Document | Markdown |
   | `2` | User flow | Mermaid flowchart |
   | `3` | Sequence | Mermaid sequence diagram |
   | `4` | Database | DBML |
   | `5` | API | OpenAPI 3.1 |

   ![The sequence view: a message that calls an endpoint the API view lacks is red, and the chat panel offers questions to start with](docs/images/sequence.webp)

2. **Circle it.** Press `C`, click an element or drag across a region, and write one sentence. The comment is saved in `design.md`, next to what it is about.

   ![Comment mode: a message in the sequence diagram is selected, with a note being written under it; the numbered dot is a comment already left](docs/images/comment.webp)

3. **Apply it.** Press `⇧A`. The agent works through the open comments in one round, and the views follow its working copy live while it edits. When it is done the diagrams show what is new in green and what changed in amber, and the side panel lists the changes under the comment that caused them. If the agent breaks a rule (renames an id, drops a comment it did not answer, breaks a block), the round is refused and `design.md` stays as it was.

   ![After an apply round: the changed message in the sequence diagram is amber, and the side panel lists each comment with what it changed](docs/images/changes.webp)

4. **Or just say it.** Press `A` to open the chat beside the diagrams. The element you selected goes along, so "add a retry here" is enough. A question gets an answer and leaves the design alone; a change becomes a new version, shown the same way as an apply round. The chat has a model picker: Opus (the default), Sonnet, Haiku, or Codex. In the measured apply rounds Sonnet was the quickest at the median: Sonnet 24.4 s, Haiku 31.8 s, Opus 32.5 s ([measurements](docs/measurements)).

   ![The chat answering a question about the selected message; the element names in the answer link to the elements](docs/images/chat.webp)

5. **Undo.** Every change is a version: a comment, an apply round, a chat edit, a hand edit of the file. `Z` undoes, `⇧Z` redoes, and the history rail opens any earlier version to look at.

`E` opens the exports, `?` lists every key, `Esc` backs out of anything. The page follows your system's light or dark theme; the buttons at the top right switch it.

![The same round in the dark theme](docs/images/dark.webp)

### What the views give you

- **Consistency checks, without an AI.** The views are checked against each other: a sequence message or flow step that calls an endpoint the API does not define, a table the API names that the ER view lacks, a response field the table does not have, a path parameter nobody declares, a relation to a field that does not exist or has another type, a duplicate id. Both ends turn red with a "!".
- **API details.** Each endpoint shows its query, path and header parameters, its response headers, and JSON examples of requests and responses. A request signing scheme written as `x-signature` (algorithm, encoding, signed headers, the string to sign) is spelled out with a real signature for the worked example, and "Copy curl" gives the request with its signing headers.

  ![The API view: an endpoint the sequence calls is missing, shown in red above the request signing card with its worked example](docs/images/api.webp)

## Import

Start from a document you already have:

```bash
specfit import docs/prd.md --name booking
```

Or open an empty design and drop a `.md` or `.html` file on it, pick one, or paste text (HTML copied from a web page is converted too).

Specfit converts the document to Markdown as it is and keeps the original in `design/<name>/source/`. Then the agent adds the flow, sequence, ER and API blocks, and leaves an open **待確認** ("to confirm") comment wherever the document does not say. Those are ordinary comments: answer them and apply, like any other.

When the design sits in a git repository, the agent also gets read-only copies of the repo files that describe its data and API: schemas, migrations, models, routes and OpenAPI files, tracked files only, at most 40 files and 400 KB. A file whose path contains `seed`, `dump`, `backup`, `secret`, `credential`, `password` or `.env` is never copied.

Not yet: Word `.docx` and Confluence's `.doc` export. Paste their text instead.

## Exports and handoff

Press `E`, or run `specfit export`. Files go to `design/<name>/export/`:

| File | What it is |
| --- | --- |
| `design.md` | The design without comments and ids (`--comments` adds `design-with-comments.md`) |
| `openapi.yaml` | The API, as OpenAPI 3.1 |
| `schema.dbml` | The tables, as DBML |
| `changes.md` | What the last round changed, for a quick read |
| `handoff.md` | One prompt any coding agent, or a person, can build the design from: what to build and why, the design itself, the API with real examples and the signing scheme, acceptance criteria, open questions |

Writing `handoff.md` records the version handed off. Next time, `--delta` (or "Only changes since the last handoff" on the page) adds `handoff-delta.md`, with only what changed since then. The handoff comes from the design alone; nothing from the chat goes into it.

Not yet: SVG and PNG diagrams, a single-file HTML page and a Confluence-ready page.

## Files on disk

Specfit writes only under `design/` in your repository (`specfit skills install` writes to your agent's skills folder):

| Path | What it is | In git |
| --- | --- | --- |
| `design/<name>/design.md` | The design: prose, blocks, comments | yes |
| `design/<name>/source/` | Imported originals. Only ever added to; a file there is never rewritten | yes |
| `design/<name>/history.json`, `.history/` | The versions behind undo and redo | your choice |
| `design/<name>/.layout.json` | Where you dragged the ER tables | your choice |
| `design/<name>/export/` | The exports | your choice |
| `design/<name>/specfit.json` | This design's agent settings; the page's model picker writes here | your choice |
| `design/specfit.json` | Agent settings for every design; you write this one | your choice |
| `design/<name>/.chat/` | The chat, which stays on your machine | ignored |
| `design/<name>/.round.lock` | Held while a round runs | ignored |
| `design/<name>/.server.lock` | Held while Specfit has the design open, with its address | ignored |
| `design/<name>/.apply/` | The agent's working folder during a round: removed when the round ends; may survive a forced kill | ignored |
| `design/.gitignore` | Written when a design is opened, with `*/.chat/`, `*/.round.lock`, `*/.apply/`, `*/.server.lock` and `*/.*.lock.*` | yes |

Specfit never edits your repository's own `.gitignore`.

## Agent

Specfit hands each round to an agent CLI you already use, with a skill as the prompt and the design as the one file to edit.

Specfit never handles credentials: there are no keys to configure, and it stores and reads none. If the CLI isn't logged in, Specfit says so and shows the CLI's own login command; run it yourself (`claude`, then `/login`; or `codex login`).

### What the agent may do

- It edits a working copy, `design/<name>/.apply/design.working.md`, and runs inside `design/<name>/.apply/`. With the Claude default it has only Read and Edit, and no shell. The Codex default runs commands in its `workspace-write` sandbox: it writes only to the working folder and temp, and what it reads is not limited.
- Specfit checks the result before anything reaches `design.md`: the ids it must keep, the comments it must answer (and no comment of its own), blocks that must still parse, and no other file in the design folder touched. A broken rule refuses the round.
- A file elsewhere in the repository that changes during a round is listed on the page and in the terminal. With the Claude or Codex default the agent cannot write there, so the change is taken for yours (saving code, a build) and the round is kept; with any other command the round is refused.
- A round stops after 300 s. If you edit `design.md` by hand while a round runs, your edit wins: the round is reported as stale and its comments go back to open.
- For an import, repo files are copied into the working folder under the rules in [Import](#import); the agent works on the copies.

### Defaults

Claude Code (the default):

```
claude -p --restricted --strict-mcp-config --tools Read,Edit --output-format stream-json --verbose --permission-mode acceptEdits --model opus
```

`--restricted` removes the shell tools, ignores your own Claude settings and keeps the file tools inside the working folder. A Claude command without it gets a warning on the page.

Codex:

```
codex exec --sandbox workspace-write -C .
```

Codex runs commands inside its `workspace-write` sandbox, which limits where it writes (the working folder and temp), not what it reads. It runs its own default model unless you set one (`-m`).

### `design/specfit.json`

```json
{
  "agent": {
    "command": ["claude", "-p", "--restricted", "--strict-mcp-config", "--tools", "Read,Edit",
                "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits"],
    "model": "sonnet",
    "modelFlag": ["--model"],
    "models": [{ "id": "sonnet", "label": "Sonnet", "note": "The quickest" }],
    "extraArgs": ["--settings", "/path/to/settings.json"]
  },
  "lang": "en"
}
```

Every field is optional. `design/<name>/specfit.json` overrides `design/specfit.json` for one design.

| Field | Meaning |
| --- | --- |
| `agent.command` | The CLI and its flags. Claude and Codex get the prompt on stdin; any other CLI gets it as its last argument, at most 120 KB. Set it to the Codex default to use Codex. |
| `agent.model` | The model, passed as `[...modelFlag, model]` after `extraArgs`. `null` passes no model flag, so the CLI uses its own default. |
| `agent.modelFlag` | The flag that takes the model: `["--model"]` for Claude, `["-m"]` for Codex. |
| `agent.models` | What the page's model picker offers, as `{id, label, note}`. |
| `agent.extraArgs` | Flags added after `command`, without replacing it. |
| `agent.loginHint` | The login command to show when the CLI is not logged in. |
| `lang` | `zh-TW` (the default), `zh-CN` or `en`: the language of the page, the agent's replies and the exports. `?lang=en` on the page's address overrides it for the page. |

Refused in `extraArgs`, `modelFlag` and `model` (put it in `command` itself if you really mean it): `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`, `--permission-mode bypassPermissions`, `Bash` in `--tools` or `--allowedTools`, and `--sandbox danger-full-access`. A flag that takes several values, such as `--tools`, cannot be the last one, where it would swallow a prompt passed as an argument.

## Agent skills

The prompts Specfit gives the agent are skills: `design-apply`, `design-chat` and `design-import`, in [`skills/`](skills). Install them to call them by hand in your agent too:

```bash
specfit skills install            # Claude Code: ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills)
specfit skills install --codex    # Codex: ~/.codex/skills (or $CODEX_HOME/skills)
```

It prints what it installed. A skill already there that differs is kept, with a summary of how it differs, and nothing is installed until you pass `--force`. Files of your own inside a skill folder are kept either way. Inside the skills folder Specfit never follows a link: a skill folder or file that is a link is refused. The skills folder itself may be a link, for example into a dotfiles repository.

## 中文說明

Specfit 把設計文件畫成五種圖（文件、流程、時序、資料庫、API），讓你直接圈出問題、留一句話，再由你自己的 coding agent（Claude Code 或 Codex）改設計。

- **迴圈：** `C` 圈選並留言，`⇧A` 套用所有留言，`A` 打開對話（可選模型，預設 Opus），`Z`／`⇧Z` 復原與重做，`E` 匯出。
- **只動 `design/`：** Specfit 只寫 `design/` 底下的檔案（在你的 repo 裡；`specfit skills install` 會寫到 agent 的 skills 資料夾），包括開啟設計時寫入的 `design/.gitignore`（`*/.chat/`、`*/.round.lock`、`*/.apply/`、`*/.server.lock`、`*/.*.lock.*`）；`source/` 只增不改。
- **agent 能做什麼：** agent 只改 `design/<name>/.apply/` 裡的工作副本。Claude 預設只有 Read 和 Edit，沒有 shell；Codex 預設會在 `workspace-write` 沙盒裡執行指令，只能寫工作資料夾和暫存目錄，讀取不受限。一輪進行中 repo 裡其他檔案有改動時，頁面和終端機會列出來：用 Claude 或 Codex 預設指令時 agent 寫不到那裡，算你的改動、這一輪照常存下；用其他指令則這一輪作廢。
- **`.apply/`：** 一輪結束就刪除；強制結束（kill -9）時可能留下，已列入 gitignore。
- **匯入：** `specfit import`，或在頁面上拖入 `.md`、`.html`、貼上文字；agent 補上四種圖，看不出來的地方留下「待確認」留言。
- **匯出：** `design.md`、`openapi.yaml`、`schema.dbml`、`changes.md`、`handoff.md`（完整版，或只含上次交付後的變更）。對話內容不會進 handoff。
- **登入：** Specfit 不碰任何憑證。CLI 沒登入時，請自己執行它的登入指令。
- **還沒做（v1.1）：** `.docx`／Confluence `.doc` 匯入、SVG／PNG／HTML／Confluence 匯出、情境走查。

## Repository

| Path | Description |
| --- | --- |
| [`bin/specfit.ts`](bin/specfit.ts) | The `specfit` command |
| [`src`](src) | Parser, checks, store, server, agent rounds, import, exports |
| [`ui`](ui) | The page |
| [`skills`](skills) | The agent skills |
| [`prototype`](prototype) | The interactive prototype the page was ported from |
| [`scripts/screenshots.ts`](scripts/screenshots.ts) | Takes this README's pictures |
| [`docs/specs`](docs/specs) | What Specfit is, and why |
| [`docs/superpowers/plans`](docs/superpowers/plans) | How version 1 is being built |

Not in this version: scenario walkthroughs, `.docx` and Confluence `.doc` import, and SVG, PNG, HTML and Confluence exports. They are planned for v1.1.

Tests: `bun test`, and `bunx playwright test` for the page.

## Licence

MIT; see [`LICENSE`](LICENSE). The bundled fonts keep their own licence, the SIL Open Font License: Geist and Geist Mono ([`ui/fonts/geist/OFL.txt`](ui/fonts/geist/OFL.txt)) and Newsreader ([`ui/fonts/newsreader/OFL.txt`](ui/fonts/newsreader/OFL.txt)).
