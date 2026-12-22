# Specfit guide

Everything Specfit does, in detail. For a first look, see the [README](../README.md).

## Install

Specfit runs on [Bun](https://bun.sh) 1.3 or newer. It is not on npm yet, so run it from a checkout:

```bash
gh repo clone BenjaminLu/specfit && cd specfit
bun install
bun link                       # puts `specfit` on your PATH
```

Or, without linking, use `bun run /path/to/specfit/bin/specfit.ts` wherever this guide says `specfit`.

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

1. **Look.** Five views of one design, and a sixth when it keeps data in Redis. Press `1` to `6` to switch.

   | Key | View | Drawn from |
   | --- | --- | --- |
   | `1` | Document | Markdown |
   | `2` | User flow | Mermaid flowchart |
   | `3` | Sequence | Mermaid sequence diagram |
   | `4` | Database | DBML |
   | `5` | API | OpenAPI 3.1 |
   | `6` | Redis (only with a `redis` block) | YAML |

   Any view can be enlarged: `+`, `-` and `0` (or ⌘ / Ctrl and the wheel), kept for each view. `F` gives the middle the whole window, and `F` again or `Esc` brings the rest back; the keys work there as usual, and during a discussion the question at hand sits in a strip under the view.

   ![The sequence view with the whole window, and the question at hand in a strip under it](images/maximised.webp)

   The side panel has two buttons beside its tabs: **Widen** takes it to about half the window (the diagram refits beside it; the width is kept), and **Whole window** gives the header and the panel everything else, with `Esc` to come back.

   ![The sequence view: a message that calls an endpoint the API view lacks is red, and the chat panel offers questions to start with](images/sequence.webp)

2. **Talk it through.** Press `D` when you do not know yet what should change. The agent reads the design and asks about what it leaves open, one question at a time, each with what that part does today, what every option gives and costs, and the elements lit up in the diagram. Not sure? Talk that one question over beside it, then pick an option, write your own answer, or skip, and the next one comes. The questions end: after the open points, the agent asks at most three of its own, and puts the rest in one list of what it would settle, with the cost of each. Change what you disagree with and accept the rest at once; it looks for more only when you press "Look for more". Then "Turn into comments" drafts a comment for each decision that changes the design; edit or delete them, and add the rest. The options you weighed and why stay in an appendix under the Document. Nothing in `design.md` changes before that. If the design is linked to repos (see Import), at most 40 files and 100 KB of them go along, and so do the text files you added under [Files](#files) (same budget). Ask it to look something up first (the web, a repo's history, a pull request): it can, with the tools described under [What the agent may do](#what-the-agent-may-do). It uses the Claude Code login already on your machine and needs no API key. The first time, it asks to install the Claude Agent SDK and the browser tool, chrome-devtools-mcp (about 79 MB together), in your designs folder; an install from an earlier Specfit, without the browser, is offered again and says why.

   ![Discuss with the side panel widened: the first question with its options and what each one costs, and the message it is about lit up in the diagram beside it](images/discuss.webp)

3. **Circle it.** Press `C`, click an element or drag across a region, and write one sentence. The comment is saved in `design.md`, next to what it is about.

   ![Comment mode: a message in the sequence diagram is selected, with a note being written under it; the numbered dot is a comment already left](images/comment.webp)

4. **Apply it.** Press `⇧A`. The agent works through the open comments in one round, and the views follow its working copy live while it edits. When it is done the diagrams show what is new in green and what changed in amber, and the side panel lists the changes under the comment that caused them. If the agent breaks a rule (renames an id, drops a comment it did not answer, breaks a block), the round is refused and `design.md` stays as it was.

   ![After an apply round: the changed message in the sequence diagram is amber, and the side panel lists each comment with what it changed](images/changes.webp)

5. **Or just say it.** Press `A` to open the chat beside the diagrams. The element you selected goes along, so "add a retry here" is enough. To ask about several, circle them as you would for a comment (`C`, then drag over them) and press **Ask the agent** (`⌘Enter`) instead of Comment: the question goes to the chat with every element in the box, and no comment is saved. A question gets an answer and leaves the design alone; a change becomes a new version, the views redraw with every edit, and the reply lists what was added, changed and removed. Keep typing while the agent works: the messages wait above the input, in order, and you can remove one. The Stop button, or `Esc` in the empty input, ends the reply, keeps nothing of it in the design, and holds the rest until you press Continue. Drag the panel's left edge, or press **Widen** at the right end of the tabs (on any tab, not only Chat), to make the side panel about half the window wide; **Whole window** gives it the header and the panel only, with the content centred, and `Esc` or the button again brings the rest back. Neither shows on a phone. With Claude Code and its Agent SDK (the one Discuss installs), a chat is one continuous session: the agent remembers all of it, also after Specfit restarts, and may add, rewrite, rename or delete anything in the spec, with nothing selected. It can also search the web, run git and gh, and read files, as in your CLI; each call shows as a step, and a call auto mode asks about waits for your Allow or Deny on a card (see [What the agent may do](#what-the-agent-may-do)). Each message that changes something is one version, and `Z` takes it back. With Codex, a command of your own, or without the SDK (the chat offers to install it), each message starts a new agent that gets the last six turns. The chat has a model picker: Opus (the default), Sonnet, Haiku, or Codex. In the measured apply rounds Sonnet was the quickest at the median: Sonnet 24.4 s, Haiku 31.8 s, Opus 32.5 s ([measurements](measurements)).

   ![The chat answering a question about the selected message; the element names in the answer link to the elements](images/chat.webp)

6. **Undo.** Every change is a version: a comment, an apply round, a chat edit, a hand edit of the file. `Z` undoes, `⇧Z` redoes, and the history rail opens any earlier version to look at.

`E` opens the exports, `?` lists every key, `Esc` backs out of anything. The page follows your system's light or dark theme; the buttons at the top right switch it.

![The same round in the dark theme](images/dark.webp)

### What the views give you

- **A flow you can read however it branches.** The main path runs down, the outcomes of each step stand beside it, and an edge back to a step that is already drawn ends in a small reference you can click, so lines never cross. A small flow is drawn left to right. Mermaid diagrams that came with the document are drawn where they stand in Prose.
- **Consistency checks, without an AI.** The views are checked against each other: a sequence message or flow step that calls an endpoint the API does not define, a table the API names that the ER view lacks, a response field the table does not have, a path parameter nobody declares, a relation to a field that does not exist or has another type, a duplicate id. Both ends turn red with a "!".
- **API details.** Each endpoint shows its query, path and header parameters, its response headers, and JSON examples of requests and responses. A request signing scheme written as `x-signature` (algorithm, encoding, signed headers, the string to sign) is spelled out with a real signature for the worked example, and "Copy curl" gives the request with its signing headers.

  ![The API view: an endpoint the sequence calls is missing, shown in red above the request signing card with its worked example](images/api.webp)

- **What lives in Redis.** A ```` ```redis id=… ```` block (YAML) lists the keys a design keeps in Redis and who touches them. The Redis view draws it in three layers: writers on the left, keys in the middle, readers on the right. Each key is a box like an ER table: its pattern, type and TTL, a row per field (name, type, meaning, example), and a footer with the table it comes from and when it is dropped. Each write (solid) or read (dashed) is a line in the colour of its writer or reader, with the Redis command on it, ending on the field it touches or on the key's header. Hover a box to keep only its lines lit. A writer or reader that is neither an API operation nor an actor of the block, a field a line names that the key lacks, and a source the ER view does not have are red. It zooms like the diagrams, and only the diagram scrolls sideways; on a phone each key stands with its writers above and its readers below. The layout is computed by elkjs, so the same block always gives the same picture. A design that does not touch Redis has no Redis view.

  ```yaml
  actors:
    - { name: syncUpcoming, kind: job, note: every 5 minutes }   # job | service
  keys:
    - key: "class:{class_id}:seats"
      type: hash               # string | hash | list | set | zset | stream
      ttl: class end + 1h
      fields:
        - { name: left, type: int, meaning: seats left, example: "7" }
      source: classes.seats    # an ER table.column, checked
      invalidate: DEL when the class changes
      writes:
        - { by: postBookings, cmd: "HINCRBY -1", field: left }   # by: an operationId or an actor
      reads:
        - { by: getClasses, cmd: HGET left, field: left }
  ```

  Comments go on a key (`redis:<block>#<key>`) or a field (`redis:<block>#<key>.<field>`), as on an ER table.

## Import

Start from a document you already have:

```bash
specfit import docs/prd.md --name booking
```

Or press Import on the home page and drop or pick a file (the design is named after the document's first heading), or open an empty design and drop a `.md` or `.html` file on it, pick one, or paste text (HTML copied from a web page is converted too).

The home page's Import also takes **related files** (optional): drop files or a whole folder on that part of the form, or click it to pick. They go into the new design's Files, folders kept, before any agent runs, so the first version is written with them; the same names are refused as in the file tree, each with its reason in the list, and a file may be at most 20 MB. While they are sent, the form counts them ("Sending files… 3 / 12"). The document being imported is still at most 2 MB.

![The home page's Import form: three related files listed with their sizes, and two refused with the reason, struck through](images/import.webp)

Import first asks what the document is:

- **PRD**: what the organisation wants done, agreed before you got it, with no design yet. It is kept as a reference and `design.md` starts with only its title. The agent reads the PRD and lists the pieces of work in it; you tick yours, add a note if you like, and press "Write the design". The agent then writes the design for that part only: a Scope, a "Depends on" list of the interfaces to the parts others own, and the prose, flow, sequence, ER and API, with "To confirm" comments wherever the PRD does not say. From there you discuss and iterate as with any design. On the command line, `specfit import prd.md --prd`; the design page asks for your part when you open it.
- **Design spec**: a document that already says how it is built. It is imported as below.

A page of a Confluence Cloud site can be given by its address: paste it into Import on the home page or the import panel of an empty design, or give it to the command, in quotes:

```bash
specfit import 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Booking' --name booking
```

A public page is read directly. Any other is read in your own Chrome, where you are logged in to Confluence: Specfit has Claude Code open the page's API address in a tab, read it and close the tab, which takes about 20 seconds, or 40 when part of the page is in an app's macro. For this, Chrome must be open with the [Claude extension](https://code.claude.com/docs/en/chrome) connected to Claude Code and allowed on your Confluence site. Specfit keeps no login and asks for no token.

It only reads: that one page, not the pages under it, and never writes to Confluence. HTML written in an app's macro (HTML Macro Pro, for example) comes along, with its Mermaid source. Pictures and draw.io diagrams do not: the text keeps the name and link of each. A long page is read in Chrome in parts of 25,000 characters, each in its own short `claude` run, up to about 500 KB; a longer one is refused, never cut. For that, or a self-hosted Confluence, copy the page's text and paste it into an empty design, or save it as `.html` and import that.

The page becomes one of the design's references, followed from the version that was read, which is kept as `source/confluence-<id>-v<version>.html`: a change made on Confluence after the import is offered at the next check, even one made before you first open the design.

Specfit converts the document to Markdown as it is and keeps the original in `~/Specfit/<name>/source/`. Then the agent adds the flow, sequence, ER and API blocks, and leaves an open "To confirm" comment wherever the document does not say. Those wait in Discuss as questions with options; what you decide there becomes a comment to apply.

If the agent stage fails, or never starts (a page closed while its files were still being sent, say), the converted text stays and the empty design's import panel names the document it kept, with **Run the import again**: it runs the agent stage on that document, with the design's files, as the import would have.

The agent also gets read-only copies of the files that describe the design's data and API: schemas, migrations, models, routes and OpenAPI files, at most 40 files and 400 KB in all. A file whose path contains `seed`, `dump`, `backup`, `secret`, `credential`, `password` or `.env` is never copied, nor is one that a link leads to. The files come from the repos the design is linked to, each at one branch; with no link they come from the tracked files of the git work tree the designs folder sits in (which `~/Specfit` does not, unless you made it one; `--here` does), as they are checked out.

A repo is only reference context, and a spec may open out into several repos and branches, so a design keeps a small list of them. To link one, run `specfit link booking ~/code/app --branch feat/booking`, pass `--repo ~/code/app --branch feat/booking` to `specfit import`, or fill in the repo and branch fields of Import on the home page (there the path must be absolute). The path must be a git work tree; a subfolder of one is fine, and then only that subfolder is read. With no `--branch`, the branch checked out when you link is used; with a detached HEAD, or a branch that does not exist, you get an error. The same repo may be linked on two branches. What is read is each branch's latest commit, whatever is checked out: git is asked for the files directly, so no work tree is touched, a link inside the tree or a submodule is skipped, and the 40 files and 400 KB are shared evenly over the links. The link is read-only: Specfit writes nothing in a repo, and the agent works on copies. It is used by import and Discuss, not by apply or chat. If a repo or branch is gone when you import, the import says so in one line and still reads the others. The design page shows the links as `folder @ branch`, under References.

### References

A design keeps a list of references: the pages it comes from, Figma files, and the linked repos. The References button in the header lists them; there you add a Confluence page, a GitHub issue or pull request, a Figma file or any other address, give a page a role, and remove any of them. The list is grouped by where each address lives: Confluence (per site), GitHub, Figma, then other links per host. Specfit keeps the list in a `## References` section at the end of `design.md`, between `<!-- specfit:references -->` and `<!-- /specfit:references -->`, so a design handed on carries its sources; it rewrites only what lies between those two lines, and the agents leave it alone. A Figma address, and any address that is not a Confluence page or a GitHub issue, is kept as a link: its content is not read. The section shows each page's role and version, for example `- Design: [..](..) · v14`.

![The References window: a PRD up to date, a Design page that moved from v14 to v16 with Review changes, a page not followed and a Figma link](images/references.webp)

**Roles.** A page has at most one role: **PRD** (what the organisation wants done) or **Design** (another builder's design that this one depends on), or none. A PRD page is a source of the design; a Design page is read as given. A page that turns out to be a Specfit design (see [Exports](#exports-and-handoff)) is marked Design when you add it. To change a role, click the tag at the start of the page's row: it goes from page to PRD to Design and back to page, so a page marked Design by mistake is one click from a plain page.

**Following.** Every Confluence page is followed when added: Specfit remembers the Confluence version the design last took in (`v9`) and keeps that version under `source/` as `confluence-<id>-v<version>.html`; older versions stay beside it. Each row says where it stands: `v9 · up to date`, `v14 → v16`, or `v3 · not followed`. The `⋯` menu has **Stop following** (the page stays at its version and a new one is never mentioned; the row is dimmed), **Follow again** (from the version on Confluence then, not from where it stopped) and **Remove**. A reference that is not a Confluence page has no version and is not checked. A reference from before versions were kept gets its baseline at the first check, which says so and shows no update. A check writes only `.local.json` and `source/`, never `design.md`: the version it took in shows in the References section with the next change to the design, which carries the section as it is then.

**Checking.** Press **Check for updates**, or let the page do it when a design opens and every 30 minutes while it stays open. Only followed pages are checked, one after another, asking Confluence for the version alone; through Chrome that takes about 20 seconds a page, and the page never waits for it. A newer version shows as `v12 → v14` on its row and as "1 reference updated" in the header; a page that cannot be read says why beside it and changes nothing. Specfit only reads: nothing is written to Confluence.

**Review changes.** On an updated reference, press **Review changes**. Specfit reads the new version, saves it beside the old one, works out the difference (for a Specfit design, by element: an endpoint, a table, a field, a flow step; for a document, as text) and has the agent add "To confirm" comments, in one new version of the design, on the parts of this design the change touches, each naming what changed and where. It edits nothing else. The reference moves to the new version only when the round succeeds, whether or not it added a comment; a failed round leaves it where it was, so the review can be taken again. A review that leaves design.md as it was writes no version: the References line shows the new version with the next change to the design. Then Discuss asks about the new points one at a time, as after an import: a change upstream is not an order, and you decide.

**GitHub issues and pull requests.** Paste `https://github.com/<owner>/<repo>/issues/<n>` or `…/pull/<n>`, and Specfit reads it with the `gh` on your machine (`gh issue view` or `gh pr view`, logged in as you): title, state, labels, description and comments become a Markdown snapshot in `source/github-<owner>--<repo>-<n>.md`, at most 24 KB, keeping the newest comments when a thread is long. Every round of Discuss, chat, Apply, Regenerate and import gets the snapshots under `references/`, before the design's files and within the same budget. An issue is followed like a page and read again at every check; only a snapshot whose text changed is written (a new comment, label or state does; a reaction does not), and the row says **Content updated** until the next check. There is no review round: the agent reads the new snapshot in the next one. The `⋯` menu has **Read again**, Stop following, Open on GitHub and Remove. When gh is missing, not logged in or cannot see the issue, the row says why and the last snapshot stays in use.

**Writing from a PRD and a Design page.** When the design is written from a PRD, every Design reference goes along as another builder's design: its API is taken as given, its endpoints and fields used as they are and named in "Depends on", and a "To confirm" comment is raised where this part needs something it does not offer.

When the PRD references change (a newer page replaces the old one, say), the References window offers to write the design again. Regenerate reads every PRD page again, keeps your part of the PRD and what Discuss decided, and writes the design anew as one new version, so the version history takes it back. A PRD reference that is not a Confluence page is kept as a link and not read; a page that cannot be read stops it, with the address, and nothing changes. It never runs by itself.

The links are kept in `<home>/<name>/.local.json` on this machine, as `{ "links": [{ "repo": "/path", "branch": "main" }] }`, beside the page references under `refs`. The file itself is never exported, never in the handoff and never given to the agent, and `.gitignore` keeps it out of git; what the References section of `design.md` shows of it is the page addresses and each repo's folder name and branch, never a full path.

### Files

Under Document in the left rail, a tree lists everything the design reads: `design.md` with its version, the **References** grouped by where they live (Confluence pages with their role and `v9` or `→v16`, GitHub issues with their state, Figma and other links; dimmed when not followed) and **Files**, the ones you add. A dot at the end of each row says whether the agent reads it: solid, every round; half, only when the design is written or regenerated (a Confluence page marked PRD or Design); hollow, not at all (a link, a plain page, which goes by its address, a file that is not text, or one past the budget). A line at the top says how many it reads and how much of the 100 KB they take. Folders open and close with a chevron and show how many files they hold; which are open is kept in this browser. Click a node to read it in the middle: a reference page or a file is shown read-only as Markdown under a bar that says where it came from; a file that is not text (a spreadsheet, a PDF), or a text file over 2 MB, shows its name, size and a Download button.

To add files, drag them, or a whole folder, onto the tree (onto a folder to put them in it, anywhere else for the top of Files), or press **+ Add files**, which is the only way on a phone. Each file goes to `<home>/<name>/files/`, in the same folders. Each file is at most 20 MB, and they are sent one by one, and a file whose name contains `seed`, `dump`, `backup`, `secret`, `credential`, `password` or `.env` is refused, with the reason. A dropped folder leaves its hidden files and folders behind (`.DS_Store`, a `.git` folder); a hidden file dropped by itself is refused. The `⋯` menu of a file has Replace, Move to folder, Download and Remove; of a folder, Add files here, Rename and Remove (its files with it, after asking on the row); of a reference page, Review changes, Stop following or Follow again, Open in Confluence and Remove. A removed file, and the old version of a replaced one, is moved to `<home>/.trash/<name>-files-<date>/`, as deleting a design does. A rename that differs only in case is fine, unless another entry already has that name in another case. While the agent works, the files do not change: a move or remove is refused, and says so.

![The tree under Document: reference pages with their roles, a folder of files open, and one file shown read-only in the middle](images/files.webp)

Discuss, Chat and Regenerate are given the list of files and read the text ones (Markdown, text, HTML, CSV, JSON, YAML) within the same budget as repo files; the rest go by name only, the first 20 of them and then how many more. The files stay on this machine, like `.chat/`: `design.md`'s References section does not list them, `*/files/` is kept out of git, and they are not exported.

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

**Confluence.** Export → Confluence → Copy the page, then paste into a page you are editing: the text, the tables and the API. Confluence drops pictures in a pasted page, so each diagram has a marked place and its own HTML: insert an HTML macro there (HTML Macro Pro, for example), paste that diagram's HTML and set the height the dialog gives. It is only copied, so Specfit needs no login and writes nothing there.

The export also ends with a footer line, `Specfit design · <name> · version <n>`, and one more macro, listed after the diagrams as "Source · design.md": a folded block holding `design.md` itself, without your comments, which stay on this machine. Paste it as an HTML macro too. When someone adds or imports that page, Specfit finds the source in the page's macro bodies, knows it is a Specfit design (the "PRD or design spec?" question is skipped) and takes `design.md` back as it is, with two guards for a page anyone could have edited: a comment marker in it stays text, and a block id that holds anything but letters (any script), digits and `-` `_` `.` `:`, or an invisible character, or is not in Unicode NFC, is renamed. (Inside a flowchart or sequence diagram, node ids and participants stay ASCII letters, digits, `_` and `-`, and an ER block's table and field names ASCII letters, digits and `_`; labels and notes may be in any language. An `@id` line with an unsafe id is renamed in place too.) Without the macro, the footer line still marks the page, and it is read as a document. `<n>` is the design's own version in Specfit, not the Confluence page's.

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
| `<home>/<name>/files/` | Files you added under Document; stay on this machine | ignored |
| `<home>/.trash/` | Deleted designs (`<name>-<date>`) and removed files (`<name>-files-<date>/`) | not in git unless `<home>` is |
| `<home>/<name>/.local.json` | The repos and branches this design is linked to, on this machine only; never exported | ignored |
| `<home>/<name>/.chat/` | The chat, which stays on your machine | ignored |
| `<home>/<name>/.discuss/` | The discussions, which stay on your machine | ignored |
| `<home>/<name>/.round.lock` | Held while a round runs | ignored |
| `<home>/<name>/.server.lock` | Held while Specfit has the design open, with its address | ignored |
| `<home>/<name>/.apply/` | The agent's working folder during a round: removed when the round ends; may survive a forced kill | ignored |
| `<home>/.gitignore` | Only when `<home>` is inside a git work tree: written when a design is opened, with `*/.chat/`, `*/.round.lock`, `*/.apply/`, `*/.server.lock`, `*/.*.lock.*`, `*/.local.json`, `*/.discuss/`, `*/files/` and `*/.trash/` | yes |
| `~/Specfit/.specfit/sdk/` (or under `$SPECFIT_HOME`) | The Claude Agent SDK and chrome-devtools-mcp (the browser), once you let Discuss or Chat install them | ignored |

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
- In a Chat session the agent changes the design only through a tool that replaces text in a copy of the design in memory. Specfit refuses an edit that breaks a block, touches a comment or question marker, or uses an id twice, and the agent corrects it in the same turn. The copy becomes a version when the turn ends well; nothing is kept of a turn that is stopped or fails, or goes five minutes without output. Deleting and renaming are allowed.
- In Chat and Discuss sessions the agent also has Claude Code's own tools, as in your CLI: the web (WebSearch, WebFetch), a shell (with git and gh) and reading files. Your user settings (`~/.claude/settings.json`: allow and deny rules, hooks) apply, and the session runs in auto mode. Each call shows as a step line (Web, git, gh, Bash, Read, or the tool's name) while the agent works. A call auto mode cannot decide waits for you on a card with the whole command and why it was asked: **Allow** (this call), **Allow … for this conversation** (the allow rules auto mode suggests, kept for this session only, never written to your settings; offered only when the button can name them all, and never for a mode change, removed or replaced rules, or extra folders) or **Deny**; Stop, or the session closing, denies it. A call auto mode refuses shows a card with **Allow**, which sends, in the same conversation, your word that you allow that exact call, and the agent runs it again. A call too long to show in full (over 4,000 characters) is never offered for Allow: it is refused, and its card can only be dismissed. An answered card becomes one line. The agent is told where the design's linked repos are (path, branch, origin): it uses git in those clones for code history and `gh` for anything else, and never searches the disk for other clones. It ends an answer built on what it looked up with a `Sources:` line. Every shell command runs in Claude Code's OS sandbox (macOS and Linux), and no command may ask to run outside it. The shell can read what your CLI can read, with your git and gh credentials, and reach any host, as before; it can write only its own work folder and the temp dir, never the designs folder (`~/Specfit`, or `./design` with `--here`: every design and the shared `specfit.json`) nor `.specfit`. Specfit sets every sandbox switch that would weaken it (unsandboxed commands, Apple Events, a weaker nested sandbox, nested user namespaces, new repositories, weaker network isolation, a disabled filesystem rule), so your user settings cannot turn them on. `sandbox.excludedCommands` in your user settings cannot be cleared that way, so a Chat or Discuss command whose first word is the first word of one of those patterns is refused. Unix sockets are switched off (`allowAllUnixSockets`); a socket list (`allowUnixSockets`, such as Docker's) or a Mach service beyond the ones git and gh need (`allowMachLookup`) in your user settings cannot be cleared either, because a service behind it, such as a Docker daemon, writes outside the sandbox, so with one of those set the agent has no tool that runs a command, and a card says so once. Where the sandbox cannot run (another platform, or a Linux without bubblewrap), the agent has no tool that runs a command (Bash, Monitor, PowerShell, Workflow), and a card says so once. The agent runs in an empty folder of its own under the temp dir (`<temp>/specfit-agent-<uid>/<id>/`). What is enforced, and by what: a file tool (Write, Edit, MultiEdit, NotebookEdit) anywhere in the designs folder or in `.specfit` is refused by Claude Code's deny rules, a hook and the permission check; a shell command (Bash, Monitor, PowerShell) that writes there is stopped by the OS sandbox; a shell command that names the design, the shared `specfit.json` or `.specfit` is also refused early by a hook, which is a convenience, not the boundary. Behind that, the design's folder and the shared `specfit.json` are checked when each turn ends (after the agent has stopped, when the turn was stopped or failed; a turn that ends well keeps its session for the next message): what changed there that Specfit did not write is put back, the agent's version goes to `<design>/.trash/turn-<date>/`, and the turn fails saying so. While a turn runs, a change to `design.md` that Specfit did not write is never taken as a manual edit. A change you make by hand in another editor during a turn is put back the same way; one you make between turns becomes its own version when the next turn starts. Apply, import, Regenerate and review rounds keep their restricted tools.
- In Chat and Discuss sessions the agent also has a browser: your own Chrome, logged in as you, so it can read pages the web tools cannot reach, such as Confluence or a private GitHub page. It is chrome-devtools-mcp 1.17.0, installed with the SDK in `.specfit/sdk` and started by the SDK with the `node` on your PATH (it does not run under Bun, so it needs Node.js 20.19+, 22.12+ or 23+; Specfit itself still needs only Bun; without such a node the session has no browser, the rest works, and a card says once what to install) and `--autoConnect` (and with usage statistics, CrUX lookups and update checks off); nothing is fetched while it runs. To let it attach, open `chrome://inspect/#remote-debugging` in Chrome (144 or later) and allow remote debugging; if Chrome is not reachable, the agent tells you that. Reading runs without asking, whatever auto mode would say: opening an `http`/`https` page (with no script of the agent's) on a host of the design's references or linked repos, or one you named in your own messages in this conversation (any other host is asked each time, with the whole address, since an address can carry out what the agent read or change something with your cookies; back, forward and reload are not asked; a navigation never accepts a "leave this page?" dialog), list and select pages, snapshots, screenshots, waiting, console and network messages, resizing. Every action on a page asks you each time on a card with the whole call, never "for this conversation", even where auto mode would allow it: click, fill, type, press a key, hover, drag, upload a file, run a script, answer a dialog, emulate, start a trace, close a page, any tool not in the reading list, and opening a page with a script or a non-`http(s)` address. A file path in a browser call (a screenshot, snapshot, trace or heap file, an upload) inside the designs folder or `.specfit` is refused. Each call shows as a step line, Browser, with the address or the action. The agent is told to read only, and to act only when you asked for that exact action. The risk, plainly: whatever the agent opens, it opens as you, and a page it reads can try to talk it into acting; that is why every action waits for you. The browser stays when the agent has no shell, as it runs no commands.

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

Codex runs commands inside its `workspace-write` sandbox, which limits where it writes (the working folder and temp), not what it reads. `--skip-git-repo-check` lets it run outside a git repository, where designs live; the sandbox still holds. It runs its own default model unless you set one (`-m`). In chat, Specfit adds `--approve-for-me`, `-c sandbox_workspace_write.network_access=true` and `-c web_search="live"`, so Codex can reach the network and search the web as Claude Code's chat does, still inside the same sandbox; a value you set yourself in `extraArgs` wins. With `--approve-for-me` an automated reviewer may let a command run outside the sandbox, so in chat Specfit no longer treats Codex as confined: a change outside the design during a chat round fails the round, as with any unconfined command. With the network on, whatever Codex can read could be sent out. Apply, Discuss and the other rounds run as configured.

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

Refused in `command`, `extraArgs`, `modelFlag` and `model`: `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`, `--permission-mode bypassPermissions`, `Bash` in `--tools` or `--allowedTools`, `--sandbox danger-full-access` and `-c sandbox_mode=danger-full-access`. A Codex command is taken as confined only when every argument after `codex` is one of `exec`, `--skip-git-repo-check`, `--json`, `-`, `--sandbox`/`-s` with `workspace-write` or `read-only`, `-C`/`--cd` with a folder, `-m`/`--model` with a model, or `-c`/`--config` with `model`, `model_reasoning_effort`, `web_search` or `sandbox_workspace_write.network_access` (as `--flag value` or `--flag=value`). Any other argument, a short flag with its value attached (`-pX`, `-cX`, `-sX`), or `--approve-for-me` (which chat adds) leaves it running, but not confined: a change outside the design during its round fails the round. A flag that takes several values, such as `--tools`, cannot be the last one, where it would swallow a prompt passed as an argument.

## Agent skills

The prompts Specfit gives the agent are skills: `design-apply`, `design-chat` and `design-import`, in [`skills/`](../skills) (beside two that only work inside Specfit). Install them to call them by hand in your agent too:

```bash
specfit skills install            # Claude Code: ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills)
specfit skills install --codex    # Codex: ~/.codex/skills (or $CODEX_HOME/skills)
```

It prints what it installed. A skill already there that differs is kept, with a summary of how it differs, and nothing is installed until you pass `--force`. Files of your own inside a skill folder are kept either way. Inside the skills folder Specfit never follows a link: a skill folder or file that is a link is refused. The skills folder itself may be a link, for example into a dotfiles repository.

## Repository

| Path | Description |
| --- | --- |
| [`bin/specfit.ts`](../bin/specfit.ts) | The `specfit` command |
| [`src`](../src) | Parser, checks, store, server, agent rounds, import, exports |
| [`ui`](../ui) | The page |
| [`skills`](../skills) | The agent skills |
| [`prototype`](../prototype) | The interactive prototype the page was ported from |
| [`scripts/screenshots.ts`](../scripts/screenshots.ts) | Takes the pictures in the README and this guide |
| [`docs/specs`](specs) | What Specfit is, and why |
| [`docs/superpowers/plans`](superpowers/plans) | How version 1 is being built |

Not in this version: scenario walkthroughs, `.docx` and Confluence `.doc` import, and SVG, PNG and HTML exports. They are planned for v1.1.

Tests: `bun test`, and `bunx playwright test` for the page.

## Licence

MIT; see [`LICENSE`](../LICENSE). The bundled fonts keep their own licence, the SIL Open Font License: Geist and Geist Mono ([`ui/fonts/geist/OFL.txt`](../ui/fonts/geist/OFL.txt)) and Newsreader ([`ui/fonts/newsreader/OFL.txt`](../ui/fonts/newsreader/OFL.txt)). The bundled Mermaid is MIT ([`ui/vendor/mermaid/LICENSE`](../ui/vendor/mermaid/LICENSE)). The bundled elkjs 0.12.2 is used unmodified under the EPL-2.0 ([`ui/vendor/elkjs/LICENSE.md`](../ui/vendor/elkjs/LICENSE.md)).
