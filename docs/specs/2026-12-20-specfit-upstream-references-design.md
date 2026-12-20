# Following the pages a design is written from, and a design's files

Status: implemented, 2026-12-20.

## Intent

One PRD is often built by several people: a backend builder, a frontend builder, sometimes more. Each writes the design spec for their own part. The frontend's part depends on two things: the PRD, and what the backend's design promises (its API above all). Both keep changing after the frontend's design is written.

Specfit stays a tool one builder uses. The shared place is Confluence, as it already is: the backend exports its design to a Confluence page, and the frontend adds that page and the PRD as references of its own design. What Specfit adds is following those pages: knowing which version of each the design was written against, noticing when one changes, and turning the change into points the builder decides, one at a time, in Discuss.

A change upstream is not an order. A PRD edit or a backend API change may or may not affect this design, and if it does, the builder may follow it, keep their own, or go back and ask. Specfit points out what is affected; the builder decides.

## Goals

- A design exported to Confluence can be recognised as a Specfit design when it is read back, and its `design.md` recovered exactly.
- A reference has a role: `prd`, `design` (another builder's design this one depends on), or none.
- Each Confluence reference remembers the version the design last took in.
- The builder chooses which references are followed: some documents change and matter, others are background read once.
- The builder can see when a reference has a newer version, and what changed.
- A change becomes "To confirm" points on the parts of the design it touches, which Discuss then takes one at a time, as it does after an import.
- A design written from a PRD with an upstream design among its references takes that design's API as given: it uses it, it does not redesign it.

- Everything a design reads is visible in one place: a tree under Document, with the design, its reference pages and files the builder adds, in folders that open and close.
- The Discuss panel can be widened, and can take the whole window, as the middle can.

## Non-goals

- Writing to Confluence. Specfit stays read-only there; exporting remains a copy the builder pastes by hand.
- Live push. No webhooks, no Confluence app, no polling while the page is not open.
- A shared server, shared storage or accounts. Each builder keeps their own `~/Specfit`.
- Editing the design from a change by itself. A change only adds points to decide.
- Reading the Confluence comments of a reference. Possible later; not part of this.

## Approaches considered

How a Specfit design is recognised and read back from Confluence:

- A. A visible footer line ("Specfit design · name · version 12"), and the API read back from the exported tables. Survives any paste; reading tables back is lossy (schemas, ids).
- B. A source macro: the export adds one more HTML macro holding the whole `design.md`, folded away. Read back exactly through the page's macro bodies, which the importer already reads. Costs the builder one more macro to paste.
- C. Keep designs in a shared store everyone's Specfit reads. Exact, but it is the shared server this design avoids.

Chosen: B, with A's footer line as well (my call). B makes the upstream API exact, which is the point of following it; the footer tells a reader, and a check, that the page is a Specfit design even if the source macro was left out. Without the macro, the page is read as a document, as any other.

## The design

### Export carries the design

The Confluence export gains, at its end:

- A footer line: `Specfit design · <name> · version <n>`.
- A source macro, listed in the export dialog after the diagrams as "Source · design.md", with its own code and height. Its HTML is a folded `<details>` whose summary reads "Specfit source (design.md, version n)" and whose body holds `design.md` in an element marked `data-specfit-source` with the name and version as attributes, the Markdown escaped as text.

`<n>` is the design's own version in Specfit (the store's version number), not the Confluence page's: the page gets its own number each time someone saves it. The two are kept apart below.

Whether HTML Macro Pro keeps that element and its attributes as pasted is the first thing checked, on the captain's test page, before anything else is built; the importer reads the macro's stored body, not what it renders. If it is not kept, the plan falls back to A: the footer line marks the page as a Specfit design, and the page is read and compared as a document (my call).

### Reading a page back

When a Confluence page is read (import, adding a reference, checking one), the reader looks for the source macro in the page's macro bodies:

- Found: the page is a Specfit design. Its `design.md`, name and version are taken from it. An import of such a page skips the "PRD or design spec?" question and imports that `design.md` as it is.
- Not found: the page is a document, read as today.

### References gain a role and a version

`PageRef` gains:

- `follow`: whether the page is checked for new versions. Every Confluence page is followed when it is added, whatever its role. Each page row in the references dialog shows where it stands (`v9 · up to date`, `v14 → v16`, `v3 · not followed`) and has a `⋯` menu with "Stop following" (it stays at the version it is at, and a new one is never mentioned) or "Follow again" (from the version on Confluence then), and "Remove". A page no longer followed is shown dimmed. There is no switch on the row.
- `role`: `'prd' | 'design'`, or absent. `prd: true` becomes `role: 'prd'`; an old `.local.json` with `prd: true` still reads.
- `seen`: for a Confluence page, followed or not, `{ version: number; source: string }`: the page's Confluence version the design last took in, and the file under `source/` holding that version. For a page that is a Specfit design, `seen` also keeps `design: number`, the design version its source macro carried, for showing.

`seen` is set when the page is added, from the read that adds it. A reference from before this change has no `seen`: its first check sets it to what it reads, says "now followed from v14", and shows no update (my call: an unknown baseline is not a change). A source file for a page is named `source/confluence-<id>-v<version>.html`, so two versions sit side by side; older versions are kept. The regenerate path of the PRD design, which today replaces a page's sources with the newest read, keeps doing so for `role: 'prd'` pages and matches the new names.

Roles are one each. `role: 'design'` pages are not PRD sources (`prd.json` does not list them); they go to the generate round and to the comparison on their own path. A reference that is not a Confluence page (a Figma file, any other address) has no version and is not checked; the dialog shows it as "not followed".

Adding a page that is a Specfit design sets `role: 'design'` by itself; the captain can change any role in the references dialog. The `## References` section shows the role and the version: `- Design: [..](..) · v14`.

### Checking for changes

The Confluence v2 page answer carries `version.number`; the reader passes it on with the title and body (`Page.version`). A check covers only followed pages. It asks for each page without its body, so only the version comes back, and compares it with `seen`. Through Chrome that is still one short `claude` per page; references are checked one after another, not at once.

- When: on the builder's request (a "Check for updates" button in the references dialog), and once in the background when the design page opens. A page that needs Chrome takes about 20 seconds, so the check never blocks the page; it shows "Checking references…" and then its result.
- A reference with a newer version shows as "updated: v12 → v14" in the dialog, and the design's header shows "1 reference updated".
- A page that cannot be read says why, beside that reference, and changes nothing.

### Taking a change in

The builder presses "Review changes" on an updated reference. Then:

1. The new version is read and saved under `source/`, beside the old one.
2. The difference is worked out: for a Specfit design, between the two `design.md` (by element: an API endpoint, a table, a field, a flow step, by id); for a document, between the two texts as Markdown.
3. An agent round gets the difference and the current `design.md`, and writes "To confirm" comments on the parts of this design the change touches, anchored to their elements as an import's comments are (`src/points.ts`). Each names what changed and where ("Upstream design v14 removed `status` from `GET /orders`; this list shows it"). It adds no other edit. That is one new version of the design.
4. Only when the round succeeds does `seen` move to the new version, whether or not it added a comment; if nothing in this design is touched, the round says so. A failed round leaves `seen` where it was, so the change is reviewed again; a review already taken in cannot be pressed again, so no comment is made twice.
5. Discuss shows the new points one at a time, with options, as it does after an import.

### Writing a design from a PRD and an upstream design

The generate round of `docs/specs/2026-12-17-specfit-from-prd-design.md` also gets every `role: 'design'` reference's `design.md`, marked as another builder's. The prompt says: its API is given; use its endpoints and fields as they are, name them in "Depends on", and raise a "To confirm" comment where this part needs something it does not offer, rather than changing it.

### How it is explained, and narrow screens

No new standing explanation text. What a Design tag, a row's state, a version change or "Review changes" means is in each one's tooltip (on a touch screen, shown on a long press). The first time a reference shows an update, the page's coach line says once: references updated → open References → Review changes → decide in Discuss, with "Got it", as the existing coach line does.

On a narrow screen (860 px and below) a reference row wraps: the tag and address on the first line, its version, buttons, switch and remove on the second, with the `⋯` at its end.

### The file tree under Document

Under Document in the left rail, a tree lists everything the design reads. Three levels at the top:

- `design.md`, with its version.
- **Reference pages**: each Confluence page of the references, by its title, with its role tag (PRD, Design) and its state (`v9`, `→v16` for an update, dimmed when not followed).
- **Files**: files the builder added, in their folders.

Folders open and close with a chevron; an open folder's children are indented one step and joined to it by a line; a folder shows how many files it holds. Which folders are open is kept in this browser.

Clicking a node shows it in the middle. `design.md` is the Document view as today. A reference page or a file is shown read-only, as Markdown, under a bar that says where it came from ("Read-only · read from Confluence, v9", with "Open in Confluence"; for a file, its name and when it was added). A file that cannot be shown as text (a spreadsheet, a PDF) shows its name, size and a Download button.

Adding files:

- Drag files or a whole folder onto the tree; a folder keeps its structure. Dropping onto a folder puts them in it; anywhere else in the tree, at the top of Files. While dragging, the tree is outlined and the folder under the pointer is marked, with "Drop to add <name> to <folder>/".
- "+ Add files" at the end of the tree opens the file picker; on a phone, that is the only way.
- A file goes into `<home>/<name>/files/`, in the same folders. The same size limit as an import applies to one file (2 MB); a file whose name matches the never-copied list of repo files (`seed`, `secret`, `.env`, …) is refused with the reason.

Each node has a `⋯` menu:

- Reference page: Review changes (when there is an update), Stop following / Follow again, Open in Confluence, Remove.
- File: Replace with a new version, Move to folder…, Download, Remove.
- Folder: Add files here, Rename, Remove the folder (its files with it, after asking on the row).

Removing a file moves it to `.trash` in the designs folder, as deleting a design does.

What the agent gets: Discuss, Chat and a regenerate get the list of files with their paths, and read the text ones (Markdown, text, HTML, CSV, JSON, YAML; PDF where the agent can read it) within the budget the repo files have today (my call), the rest by name only. The `## References` section of `design.md` does not list files: they stay on this machine, like `.chat/`.

On a phone the rail is a row of buttons; the tree shows as a card under it while Document is the view, with larger rows.

### Discuss wider, or the whole window

The side panel's tabs get two buttons at the right end, on every tab: **Widen** (to about half the window, and back), which the Chat tab has today and now moves here, and **Whole window**: the header and the side panel only, the panel's content centred up to 860 px; `Esc` or the button again comes back. Neither shows on a phone, where the panel is already the full width.

### Prototypes

The prototypes for this design are built from the real page (`.superpowers/prototypes/` in the work tree, not in git): `upstream-references.html` and `file-tree.html`, each with a desktop and a phone layout. What is built matches them.

## Constraints

- Confluence is read only. The only page Specfit's checks may be tried on is the captain's own test page; no page or draft is ever created.
- No company names, page content or PRD-derived names in the repo, tests or commits.
- Repo documents in English.
- The agent runs through the Claude Agent SDK on the person's own login; no API key.

## Left to the builder

- The exact HTML of the source macro, once the test page shows what is kept.
- How the difference between two documents is shown to the agent (a unified diff, or old and new sections side by side), as long as each change can be pointed at.
- Whether the background check runs again when the page has been open a long time. Default: no.
- Copy in the dialog, in both languages.
