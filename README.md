![Specfit: a sequence diagram with the changes an agent just made shown in green](docs/assets/hero.png)

# Specfit

Fit the design before you write the code. Specfit turns a design document into diagrams you can point at. Circle what is wrong, say why, and your coding agent fixes the design while you watch.

Everything lives in one Markdown file in your repository. The diagrams are drawn from it, so they never drift from the text.

> [!NOTE]
> Version 1 is being built. What you can try today is the interactive prototype: a sample design with a simulated agent. The pictures below are from it.

```bash
gh repo clone BenjaminLu/specfit && cd specfit
open prototype/index.html
```

The interface comes in English, Traditional Chinese and Simplified Chinese. It follows your browser, and the menu at the top right switches it. Your design stays in the language you wrote it in.

[Design](docs/specs/2026-12-15-specfit-design.md) · [Plan for version 1](docs/superpowers/plans/2026-12-16-specfit-v1.md) (the design document is in Chinese)

## Circle it

Press `C`, click an element or drag across a region, and write one sentence. Comments are saved in the design file, next to what they are about.

![Comment mode: a message in the sequence diagram is circled, with a note being written under it](docs/assets/comment.webp)

## Apply it

Press `⇧A`, and the agent works through every comment in one round. The diagrams redraw with what is new in green and what changed in amber. Not right? Press `Z` to undo the round.

![After applying two comments: a new branch for a full class, and the list of everything that changed](docs/assets/apply.webp)

- **Or just say it.** Press `A` to talk to the agent. The element you selected goes along, so "add a retry here" is enough.
- **Uses your existing login.** Specfit runs the Claude Code or Codex CLI already on your machine. No API keys to configure.
- **Stays in its lane.** The agent may change the design, never your code.

## Five views of one design

| Key | View | Drawn from |
| --- | --- | --- |
| `1` | Document | Markdown |
| `2` | User flow | Mermaid flowchart |
| `3` | Sequence | Mermaid sequence diagram |
| `4` | Database | DBML |
| `5` | API | OpenAPI 3.1 |

The views are checked against each other without an AI. If the sequence calls an endpoint the API does not define, both turn red.

![The API view: an endpoint the sequence calls is missing, shown in red above the request signature](docs/assets/api.webp)

## Hand it off

Press `E` when the design is right. Export the clean document, OpenAPI, DBML, diagrams, a page that works offline, a version to paste into Confluence, or a prompt for the agent that will build it.

![The export window with the hand-off prompt open](docs/assets/export.webp)

## Repository

| Path | Description |
| --- | --- |
| [`prototype`](prototype) | The interactive prototype. `design-loop.html` is the source, `build.ts` makes the page for each language |
| [`docs/specs`](docs/specs) | What Specfit is, and why |
| [`docs/superpowers/plans`](docs/superpowers/plans) | How version 1 is being built |
