![Specfit: talk it through, circle what is wrong, and fit the design before you write the code](docs/assets/hero.png)

# Specfit

Fit the design before you write the code. Specfit turns a design document into diagrams you can point at. Circle what is wrong, say why, and your own coding agent fixes the design while you watch.

Everything lives in one Markdown file, `~/Specfit/<name>/design.md`, outside any repository, so a design does not end up in every repo's history. The diagrams are drawn from it, so they never drift from the text. Specfit writes only in your designs folder; it never touches your code (`specfit skills install` writes to your agent's skills folder). Want a design in your repository anyway? Use `--here`.

The pictures in this README are screenshots of the page on the example design in [`fixtures/coffee-en`](fixtures/coffee-en), with a stand-in agent; `bun scripts/screenshots.ts` takes them again.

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

Run them from any folder. Designs live in `~/Specfit`; set `SPECFIT_HOME` to keep them somewhere else, or pass `--here` to use `design/` in the current folder instead (for a design you want in version control).

| Command | What it does |
| --- | --- |
| `specfit` | Opens the home page: every design, when it last changed and how many comments are open, with New, Import and Delete. |
| `specfit <name>` | Opens `~/Specfit/<name>/design.md` in your browser, creating it from a one-line template if it is not there. `--port N` (default 4870), `--no-open`. Ctrl-C stops it. When the design is already open in another Specfit, it opens that one instead. |
| `specfit import <file>` | Turns a `.md` or `.html` document, or a Confluence Cloud page given by its address, into a design. `--prd` keeps it as a PRD to pick your part of (see below). `--name N`, else the document's first heading. `--force` replaces a design that already has blocks or open comments. `--repo PATH [--branch B]`, once per repo, links repos and branches first (see below). |
| `specfit delete <name>` | Deletes a design: its folder is moved to `.trash` in the designs folder (`~/Specfit/.trash/<name>-<date>`), where it can be found again. Refused while an agent works on it or another Specfit has it open. The bin icon on each row of the home page does the same, after asking on the row. |
| `specfit link <name> [path]` | Links a design to a git repo and branch on this machine, read-only: `specfit link <name> <path> [--branch B]` adds one (the same repo and branch again changes nothing), `specfit link <name>` lists them, `specfit link <name> --remove <path> [--branch B]` removes one (without `--branch`, every branch of that path). A relative path or `~` is resolved from where you run it. Refused while a round is running in that design. |
| `specfit export [name]` | Writes the exports to `~/Specfit/<name>/export/` and prints their paths. `--kind K` (repeatable), `--delta`, `--comments`. With no name it exports the only design, or lists them. |
| `specfit skills install` | Copies Specfit's agent skills into Claude Code (`--claude`, the default) or Codex (`--codex`). `--force` replaces a different version. |

One Specfit serves every design, each at `/d/<name>/` on the same address, so the language and the theme you pick hold from one design to the next. While it has a design open, no other Specfit opens that one: its page there says where it is open, and the other designs work as usual. If a Specfit for the same folder is already running (on the port, or one of the next 19), a second `specfit` opens that one instead of starting another. Nothing backs `~/Specfit` up; sync or copy the folder yourself.

An older build kept designs in `~/Specfit/design/<name>`. Stop that older Specfit first: one from before designs were locked while open goes unnoticed, and its designs are moved while it still has them open. The next `specfit`, before it opens, imports or exports anything, moves each design up to `~/Specfit/<name>` (and `design/specfit.json` to `~/Specfit/specfit.json`, if that file is not there). It leaves a design where it is, and says so with both paths, when the name is already taken at the top, a round is still running in it, or a Specfit that locks its open designs has it open; opening such a design is refused until you stop that Specfit.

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

   Any view can be enlarged: `+`, `-` and `0` (or ⌘ / Ctrl and the wheel), kept for each view. `F` gives the middle the whole window, and `F` again or `Esc` brings the rest back; the keys work there as usual, and during a discussion the question at hand sits in a strip under the view.

   ![The sequence view with the whole window, and the question at hand in a strip under it](docs/images/maximised.webp)

   ![The sequence view: a message that calls an endpoint the API view lacks is red, and the chat panel offers questions to start with](docs/images/sequence.webp)

2. **Talk it through.** Press `D` when you do not know yet what should change. The agent reads the design and asks about what it leaves open, one question at a time, each with what that part does today, what every option gives and costs, and the elements lit up in the diagram. Not sure? Talk that one question over beside it, then pick an option, write your own answer, or skip, and the next one comes. The questions end: after the open points, the agent asks at most three of its own, and puts the rest in one list of what it would settle, with the cost of each. Change what you disagree with and accept the rest at once; it looks for more only when you press "Look for more". Then "Turn into comments" drafts a comment for each decision that changes the design; edit or delete them, and add the rest. The options you weighed and why stay in an appendix under the Document. Nothing in `design.md` changes before that. If the design is linked to repos (see Import), at most 40 files and 100 KB of them go along. It uses the Claude Code login already on your machine and needs no API key. The first time, it asks to install the Claude Agent SDK (about 68 MB) in your designs folder.

   ![Discuss: the first question with its options and what each one costs, and the message it is about lit up in the diagram](docs/images/discuss.webp)

3. **Circle it.** Press `C`, click an element or drag across a region, and write one sentence. The comment is saved in `design.md`, next to what it is about.

   ![Comment mode: a message in the sequence diagram is selected, with a note being written under it; the numbered dot is a comment already left](docs/images/comment.webp)

4. **Apply it.** Press `⇧A`. The agent works through the open comments in one round, and the views follow its working copy live while it edits. When it is done the diagrams show what is new in green and what changed in amber, and the side panel lists the changes under the comment that caused them. If the agent breaks a rule (renames an id, drops a comment it did not answer, breaks a block), the round is refused and `design.md` stays as it was.

   ![After an apply round: the changed message in the sequence diagram is amber, and the side panel lists each comment with what it changed](docs/images/changes.webp)

5. **Or just say it.** Press `A` to open the chat beside the diagrams. The element you selected goes along, so "add a retry here" is enough. To ask about several, circle them as you would for a comment (`C`, then drag over them) and press **Ask the agent** (`⌘Enter`) instead of Comment: the question goes to the chat with every element in the box, and no comment is saved. A question gets an answer and leaves the design alone; a change becomes a new version, the views redraw with every edit, and the reply lists what was added, changed and removed. Keep typing while the agent works: the messages wait above the input, in order, and you can remove one. The Stop button, or `Esc` in the empty input, ends the reply, keeps nothing of it in the design, and holds the rest until you press Continue. Drag the panel's left edge, or use the button at the top of the chat, to make it wider. With Claude Code and its Agent SDK (the one Discuss installs), a chat is one continuous session: the agent remembers all of it, also after Specfit restarts, and may add, rewrite, rename or delete anything in the spec, with nothing selected. Each message that changes something is one version, and `Z` takes it back. With Codex, a command of your own, or without the SDK (the chat offers to install it), each message starts a new agent that gets the last six turns. The chat has a model picker: Opus (the default), Sonnet, Haiku, or Codex. In the measured apply rounds Sonnet was the quickest at the median: Sonnet 24.4 s, Haiku 31.8 s, Opus 32.5 s ([measurements](docs/measurements)).

   ![The chat answering a question about the selected message; the element names in the answer link to the elements](docs/images/chat.webp)

6. **Undo.** Every change is a version: a comment, an apply round, a chat edit, a hand edit of the file. `Z` undoes, `⇧Z` redoes, and the history rail opens any earlier version to look at.

`E` opens the exports, `?` lists every key, `Esc` backs out of anything. The page follows your system's light or dark theme; the buttons at the top right switch it.

![The same round in the dark theme](docs/images/dark.webp)

### What the views give you

- **A flow you can read however it branches.** The main path runs down, the outcomes of each step stand beside it, and an edge back to a step that is already drawn ends in a small reference you can click, so lines never cross. A small flow is drawn left to right. Mermaid diagrams that came with the document are drawn where they stand in Prose.
- **Consistency checks, without an AI.** The views are checked against each other: a sequence message or flow step that calls an endpoint the API does not define, a table the API names that the ER view lacks, a response field the table does not have, a path parameter nobody declares, a relation to a field that does not exist or has another type, a duplicate id. Both ends turn red with a "!".
- **API details.** Each endpoint shows its query, path and header parameters, its response headers, and JSON examples of requests and responses. A request signing scheme written as `x-signature` (algorithm, encoding, signed headers, the string to sign) is spelled out with a real signature for the worked example, and "Copy curl" gives the request with its signing headers.

  ![The API view: an endpoint the sequence calls is missing, shown in red above the request signing card with its worked example](docs/images/api.webp)

## Import

Start from a document you already have:

```bash
specfit import docs/prd.md --name booking
```

Or press Import on the home page and drop or pick a file (the design is named after the document's first heading), or open an empty design and drop a `.md` or `.html` file on it, pick one, or paste text (HTML copied from a web page is converted too).

Import first asks what the document is:

- **PRD**: what the organisation wants done, agreed before you got it, with no design yet. It is kept as a reference and `design.md` starts with only its title. The agent reads the PRD and lists the pieces of work in it; you tick yours, add a note if you like, and press "Write the design". The agent then writes the design for that part only: a Scope, a "Depends on" list of the interfaces to the parts others own, and the prose, flow, sequence, ER and API, with "To confirm" comments wherever the PRD does not say. From there you discuss and iterate as with any design. On the command line, `specfit import prd.md --prd`; the design page asks for your part when you open it.
- **Design spec**: a document that already says how it is built. It is imported as below.

A page of a Confluence Cloud site can be given by its address: paste it into Import on the home page, or give it to the command, in quotes:

```bash
specfit import 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Booking' --name booking
```

A public page is read directly. Any other is read in your own Chrome, where you are logged in to Confluence: Specfit has Claude Code open the page's API address in a tab, read it and close the tab, which takes about 20 seconds, or 40 when part of the page is in an app's macro. For this, Chrome must be open with the [Claude extension](https://code.claude.com/docs/en/chrome) connected to Claude Code and allowed on your Confluence site. Specfit keeps no login and asks for no token.

It only reads: that one page, not the pages under it, and never writes to Confluence. HTML written in an app's macro (HTML Macro Pro, for example) comes along, with its Mermaid source. Pictures and draw.io diagrams do not: the text keeps the name and link of each. A long page is read in Chrome in parts of 25,000 characters, each in its own short `claude` run, up to about 500 KB; a longer one is refused, never cut. For that, or a self-hosted Confluence, copy the page's text and paste it into an empty design, or save it as `.html` and import that.

Specfit converts the document to Markdown as it is and keeps the original in `~/Specfit/<name>/source/`. Then the agent adds the flow, sequence, ER and API blocks, and leaves an open "To confirm" comment wherever the document does not say. Those wait in Discuss as questions with options; what you decide there becomes a comment to apply.

The agent also gets read-only copies of the files that describe the design's data and API: schemas, migrations, models, routes and OpenAPI files, at most 40 files and 400 KB in all. A file whose path contains `seed`, `dump`, `backup`, `secret`, `credential`, `password` or `.env` is never copied, nor is one that a link leads to. The files come from the repos the design is linked to, each at one branch; with no link they come from the tracked files of the git work tree the designs folder sits in (which `~/Specfit` does not, unless you made it one; `--here` does), as they are checked out.

A repo is only reference context, and a spec may open out into several repos and branches, so a design keeps a small list of them. To link one, run `specfit link booking ~/code/app --branch feat/booking`, pass `--repo ~/code/app --branch feat/booking` to `specfit import`, or fill in the repo and branch fields of Import on the home page (there the path must be absolute). The path must be a git work tree; a subfolder of one is fine, and then only that subfolder is read. With no `--branch`, the branch checked out when you link is used; with a detached HEAD, or a branch that does not exist, you get an error. The same repo may be linked on two branches. What is read is each branch's latest commit, whatever is checked out: git is asked for the files directly, so no work tree is touched, a link inside the tree or a submodule is skipped, and the 40 files and 400 KB are shared evenly over the links. The link is read-only: Specfit writes nothing in a repo, and the agent works on copies. It is used by import and Discuss, not by apply or chat. If a repo or branch is gone when you import, the import says so in one line and still reads the others. The design page shows the links as `folder @ branch`, under References.

### References

A design keeps a list of references: the pages it comes from (a PRD among them), Figma files, and the linked repos. The References button in the header lists them; there you add a page or Figma address, mark a page as a PRD or not, and remove any of them. Specfit keeps the list in a `## References` section at the end of `design.md`, between `<!-- specfit:references -->` and `<!-- /specfit:references -->`, so a design handed on carries its sources; it rewrites only what lies between those two lines, and the agents leave it alone. A Figma address is kept as a link: its content is not read.

When the PRD references change (a newer page replaces the old one, say), the References window offers to write the design again. Regenerate reads every PRD page again, keeps your part of the PRD and what Discuss decided, and writes the design anew as one new version, so the version history takes it back. A PRD reference that is not a Confluence page is kept as a link and not read; a page that cannot be read stops it, with the address, and nothing changes. It never runs by itself.

The links are kept in `<home>/<name>/.local.json` on this machine, as `{ "links": [{ "repo": "/path", "branch": "main" }] }`, beside the page references under `refs`. The file itself is never exported, never in the handoff and never given to the agent, and `.gitignore` keeps it out of git; what the References section of `design.md` shows of it is the page addresses and each repo's folder name and branch, never a full path.

Not yet: Word `.docx` and Confluence's `.doc` export. Paste their text instead.

## Exports and handoff

Press `E`, or run `specfit export`. Files go to `~/Specfit/<name>/export/`:

| File | What it is |
| --- | --- |
| `design.md` | The design without comments and ids (`--comments` adds `design-with-comments.md`) |
| `openapi.yaml` | The API, as OpenAPI 3.1 |
| `schema.dbml` | The tables, as DBML |
| `changes.md` | What the last round changed, for a quick read |
| `handoff.md` | One prompt any coding agent, or a person, can build the design from: what to build and why, the design itself, the API with real examples and the signing scheme, acceptance criteria, open questions, and the trade-offs behind the decisions made in Discuss |

Writing `handoff.md` records the version handed off. Next time, `--delta` (or "Only changes since the last handoff" on the page) adds `handoff-delta.md`, with only what changed since then. The handoff comes from the design and the decisions confirmed in Discuss; nothing from the chat goes into it.

**Confluence.** Export → Confluence → Copy the page, then paste into a page you are editing: the text, the tables, the API, and every diagram as a picture. It is only copied, so Specfit needs no login and writes nothing there. If Confluence drops a picture, copy that one alone with its button.

Not yet: SVG and PNG files, and a single-file HTML page.

## Files on disk

Specfit writes only in your designs folder: `~/Specfit`, `$SPECFIT_HOME`, or with `--here`, `design/` in the current folder (`specfit skills install` writes to your agent's skills folder). Below, `<home>` is that folder; the last column is for a `<home>` inside a git repository (`--here`).

| Path | What it is | In git |
| --- | --- | --- |
| `<home>/<name>/design.md` | The design: prose, blocks, comments | yes |
| `<home>/<name>/source/` | Imported originals. Only ever added to; a file there is never rewritten | yes |
| `<home>/<name>/history.json`, `.history/` | The versions behind undo and redo; Specfit's own snapshots, not git | your choice |
| `<home>/<name>/.layout.json` | Where you dragged the ER tables | your choice |
| `<home>/<name>/export/` | The exports | your choice |
| `<home>/<name>/specfit.json` | This design's agent settings; the page's model picker writes here | your choice |
| `<home>/specfit.json` | Agent settings for every design; you write this one | your choice |
| `<home>/<name>/.local.json` | The repos and branches this design is linked to, on this machine only; never exported | ignored |
| `<home>/<name>/.chat/` | The chat, which stays on your machine | ignored |
| `<home>/<name>/.discuss/` | The discussions, which stay on your machine | ignored |
| `<home>/<name>/.round.lock` | Held while a round runs | ignored |
| `<home>/<name>/.server.lock` | Held while Specfit has the design open, with its address | ignored |
| `<home>/<name>/.apply/` | The agent's working folder during a round: removed when the round ends; may survive a forced kill | ignored |
| `<home>/.gitignore` | Only when `<home>` is inside a git work tree: written when a design is opened, with `*/.chat/`, `*/.round.lock`, `*/.apply/`, `*/.server.lock`, `*/.*.lock.*`, `*/.local.json` and `*/.discuss/` | yes |
| `~/Specfit/.specfit/sdk/` (or under `$SPECFIT_HOME`) | The Claude Agent SDK, once you let Discuss install it | ignored |

The language and theme you pick on the page are kept in your browser (`sf-lang`, `sf-theme`), not in a file.

Specfit never edits your repository's own `.gitignore`.

## Agent

Specfit hands each round to an agent CLI you already use, with a skill as the prompt and the design as the one file to edit. Discuss, and Chat when `agent.command` starts with a plain `claude` and the SDK is installed, keep one Claude Code session open instead. They take `agent.model` from the settings, not the command's flags.

Specfit never handles credentials: there are no keys to configure, and it stores and reads none. If the CLI isn't logged in, Specfit says so and shows the CLI's own login command; run it yourself (`claude`, then `/login`; or `codex login`).

### What the agent may do

- It edits a working copy, `<home>/<name>/.apply/design.working.md`, and runs inside `<home>/<name>/.apply/`. With the Claude default it has only Read and Edit, and no shell. The Codex default runs commands in its `workspace-write` sandbox: it writes only to the working folder and temp, and what it reads is not limited.
- Specfit checks the result before anything reaches `design.md`: the ids it must keep, the comments it must answer (and no comment of its own), blocks that must still parse, and no other file in the design folder touched. A broken rule refuses the round.
- When the designs folder is inside a git repository, a file elsewhere in it that changes during a round (another design's too, unless Specfit wrote it) is listed on the page and in the terminal. With the Claude or Codex default the agent cannot write there, so the change is taken for yours (saving code, a build) and the round is kept; with any other command the round is refused.
- A round stops after 300 s. If you edit `design.md` by hand while a round runs, your edit wins: the round is reported as stale and its comments go back to open.
- For an import, repo files are copied into the working folder under the rules in [Import](#import); the agent works on the copies.
- In a Chat session the agent has no files and no commands, only a tool that replaces text in a copy of the design in memory. Specfit refuses an edit that breaks a block, touches a comment or question marker, or uses an id twice, and the agent corrects it in the same turn. The copy becomes a version when the turn ends well; nothing is kept of a turn that is stopped or fails, or goes five minutes without output. Deleting and renaming are allowed.

### Defaults

Claude Code (the default):

```
claude -p --restricted --strict-mcp-config --tools Read,Edit --output-format stream-json --verbose --permission-mode acceptEdits --model opus
```

`--restricted` removes the shell tools, ignores your own Claude settings and keeps the file tools inside the working folder. A Claude command without it gets a warning on the page.

Codex:

```
codex exec --skip-git-repo-check --sandbox workspace-write -C .
```

Codex runs commands inside its `workspace-write` sandbox, which limits where it writes (the working folder and temp), not what it reads. `--skip-git-repo-check` lets it run outside a git repository, where designs live; the sandbox still holds. It runs its own default model unless you set one (`-m`).

### `<home>/specfit.json`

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

Every field is optional. `<home>/<name>/specfit.json` overrides `<home>/specfit.json` for one design.

| Field | Meaning |
| --- | --- |
| `agent.command` | The CLI and its flags. Claude and Codex get the prompt on stdin; any other CLI gets it as its last argument, at most 120 KB. Set it to the Codex default to use Codex. |
| `agent.model` | The model, passed as `[...modelFlag, model]` after `extraArgs`. `null` passes no model flag, so the CLI uses its own default. |
| `agent.modelFlag` | The flag that takes the model: `["--model"]` for Claude, `["-m"]` for Codex. |
| `agent.models` | What the page's model picker offers, as `{id, label, note}`. |
| `agent.extraArgs` | Flags added after `command`, without replacing it. |
| `agent.loginHint` | The login command to show when the CLI is not logged in. |
| `lang` | `zh-TW` (the default for the exports, and for what the agent writes when it applies comments or imports), `zh-CN` or `en`: the language of the page, the agent's replies and the exports. With no `lang` written, the page follows your browser's language (English for any language but Chinese). The page's language menu (English, Traditional Chinese, Simplified Chinese) overrides it for that browser, and `?lang=en` on the address overrides both. In Discuss and Chat, with no `lang` written, the agent writes in the page's language. |

Refused in `extraArgs`, `modelFlag` and `model` (put it in `command` itself if you really mean it): `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`, `--permission-mode bypassPermissions`, `Bash` in `--tools` or `--allowedTools`, and `--sandbox danger-full-access`. A flag that takes several values, such as `--tools`, cannot be the last one, where it would swallow a prompt passed as an argument.

## Agent skills

The prompts Specfit gives the agent are skills: `design-apply`, `design-chat` and `design-import`, in [`skills/`](skills) (beside two that only work inside Specfit). Install them to call them by hand in your agent too:

```bash
specfit skills install            # Claude Code: ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills)
specfit skills install --codex    # Codex: ~/.codex/skills (or $CODEX_HOME/skills)
```

It prints what it installed. A skill already there that differs is kept, with a summary of how it differs, and nothing is installed until you pass `--force`. Files of your own inside a skill folder are kept either way. Inside the skills folder Specfit never follows a link: a skill folder or file that is a link is refused. The skills folder itself may be a link, for example into a dotfiles repository.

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

Not in this version: scenario walkthroughs, `.docx` and Confluence `.doc` import, and SVG, PNG and HTML exports. They are planned for v1.1.

Tests: `bun test`, and `bunx playwright test` for the page.

## Licence

MIT; see [`LICENSE`](LICENSE). The bundled fonts keep their own licence, the SIL Open Font License: Geist and Geist Mono ([`ui/fonts/geist/OFL.txt`](ui/fonts/geist/OFL.txt)) and Newsreader ([`ui/fonts/newsreader/OFL.txt`](ui/fonts/newsreader/OFL.txt)). The bundled Mermaid is MIT ([`ui/vendor/mermaid/LICENSE`](ui/vendor/mermaid/LICENSE)).
