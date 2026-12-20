![Specfit: talk it through, circle what is wrong, and fit the design before you write the code](docs/assets/hero.png)

# Specfit

**Fit the design before you write the code.**

Specfit turns one Markdown design spec into five views you can point at: the document, user flow, sequence, database and API. Talk it through with your coding agent, circle what is wrong, and watch the agent fix the spec. The diagrams are drawn from the text, so they never drift apart.

![Discuss: one question at a time, with what each option gives and costs, and the element it is about lit up in the diagram](docs/images/discuss.webp)

## Quick start

You need [Bun](https://bun.sh) 1.3+ and [Claude Code](https://code.claude.com) (or Codex) logged in. No API key.

```bash
gh repo clone BenjaminLu/specfit && cd specfit
bun install && bun link
specfit
```

`specfit` opens the home page in your browser. Press **New**, or **Import** a document you already have: a Markdown or HTML file, a PRD, or a Confluence page by its address.

## How it works

| Step | Key | What happens |
| --- | --- | --- |
| **Look** | `1`–`5` | Five views of one spec, checked against each other: a call to an endpoint the API lacks turns red. |
| **Discuss** | `D` | The agent asks about what the spec leaves open, one question at a time, with options and trade-offs. |
| **Comment** | `C` | Click or circle any element and say what is wrong, in one sentence. |
| **Apply** | `⇧A` | The agent works through the comments; the diagrams show what changed. |
| **Chat** | `A` | Just say it: "add a retry here", with the element you selected. |
| **Undo** | `Z` | Every change is a version. |

![After an apply round: the changed message is amber, and the side panel lists what each comment changed](docs/images/changes.webp)

## Why Specfit

- **One file.** A design is `~/Specfit/<name>/design.md`: prose plus Mermaid, DBML and OpenAPI blocks. Outside your repos, unless you want it in one (`--here`).
- **Discussion that ends.** Questions come one at a time and stop. What you decide becomes comments, and the trade-offs stay in an appendix.
- **From a PRD to your part.** Import a PRD, pick the part that is yours, and get a design for that part only.
- **Follow what it is written from.** A PRD or another builder's design on Confluence: when it changes, the change becomes points to decide.
- **Your own agent.** It runs the Claude Code or Codex already on your machine, as you. Specfit stores no credentials and never touches your code.
- **Hand it off.** Export `handoff.md` for any coding agent, `openapi.yaml`, `schema.dbml`, or a page to paste into Confluence.

## Learn more

- [Guide](docs/guide.md): every command, key, file and setting.
- [Design docs](docs/specs): what Specfit is, and why.

## License

[MIT](LICENSE)
