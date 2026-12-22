# GitHub issues and pull requests as references

Prototype: `.superpowers/prototypes/issue-links.build.ts` (four steps: add, the snapshot in the tree, updated, failed).

## Why

A design is discussed against the tickets it answers. Today only Confluence pages are read; any other address
is taken for a Confluence page, followed, and fails its check. The captain wants a GitHub issue or pull request
pasted into References to reach the agent as context, the way an added file does.

## What it does

- **Kinds.** A reference is a Confluence `page`, a `figma` file, a GitHub `issue` (an issue or a pull request:
  `https://github.com/<owner>/<repo>/(issues|pull)/<n>`), or a `link` (any other address). A link and a Figma
  file are kept as links only. An address added with "This is a PRD" checked stays a page, as before.
- **Reading.** An issue is read with the `gh` on this machine (`gh issue view` / `gh pr view` with `--json`),
  no shell, 30 s at most, always on github.com (GH_HOST is not passed on). Its title, state, author, labels, body and comments become one Markdown snapshot in
  `source/github-<owner>--<repo>-<n>.md`. A snapshot is cut at 24 KB, keeping the newest comments.
- **When.** An issue is followed when added. A check reads every followed page and issue: when the design
  is opened, every 30 minutes while it is open, from "Check for updates", and for one issue from its ⋯
  "Read again" (and the tree's and the snapshot view's).
- **Only a changed snapshot is written.** The snapshot text is compared with the one kept; a reaction does
  not change it, a new comment, label or state does. A changed snapshot is written and the reference counts it (`seen.version`);
  the row says "Content updated" until the next check. Nothing else happens: no review round.
- **Failure.** gh missing, not logged in, no access: the row shows why; the last snapshot stays in use.
- **To the agent.** Every snapshot goes with the design's own files (discuss, chat, apply, generate, scope,
  import), under `references/`, inside the same budget, before the files.
- **UI.** References modal: tags Issue / PR / Link, `Open · 8 comments`, the ⋯ menu (Read again, Stop following,
  Open on GitHub, Remove). The tree's "Reference pages" becomes "References" and lists issues with their state;
  a snapshot opens read-only with Read again and Open on GitHub.

## Non-goals

Jira, Linear and other trackers are links only. No review round or points to confirm from an issue change.
No GitHub Enterprise hosts.

## Approaches

Read when added and on checks, kept as a snapshot (chosen): fast rounds, works offline, the agent stays in
its folder. Reading before every round was slower and needs a failure path per round. Letting the agent run
`gh` itself needs a wider sandbox.
