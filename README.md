![Specfit: talk it through, circle what is wrong, and fit the design before you write the code](docs/assets/hero.png)

# Specfit

**Fit the design before you write the code.**

Specfit turns one Markdown design spec into five views you can point at: the document, user flow, sequence, database and API. Talk it through with your coding agent, circle what is wrong, and watch the agent fix the spec. The diagrams are drawn from the text, so they never drift apart.

![Discuss, with the side panel widened: one question at a time, with what each option gives and costs, and the element it is about lit up in the diagram](docs/images/discuss.webp)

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

![References: a Design page moved from v14 to v16 with Review changes, beside a PRD that is up to date](docs/images/references.webp)

## Why Specfit

- **One file.** A design is `~/Specfit/<name>/design.md`: prose plus Mermaid, DBML and OpenAPI blocks, and a Redis block when it keeps data in Redis. Outside your repos, unless you want it in one (`--here`).
- **Discussion that ends.** Questions come one at a time and stop. What you decide becomes comments, and the trade-offs stay in an appendix.
- **From a PRD to your part.** Import a PRD, pick the part that is yours, and get a design for that part only. Related files go in with it.
- **Follow what it is written from.** PRD and Design pages on Confluence: when one changes, Review changes turns the difference into points to decide.
- **Files and issues of its own.** Drag files or folders (20 MB each) onto the tree under Document, or paste a GitHub issue or PR into References (read with your `gh`); the agents read them, and the tree marks what they read.
- **Your own agent.** It runs the Claude Code or Codex already on your machine, as you. Specfit stores no credentials and never touches your code.
- **An agent that can look things up.** In Chat and Discuss it searches the web, reads your linked repos' history with git and pull requests with gh, in auto mode with your own settings; what auto mode asks about waits for your Allow on the page.
- **Room to talk.** Widen the side panel to half the window, or give it the whole window, for a long discussion.
- **Hand it off.** Export `handoff.md` for any coding agent, `openapi.yaml`, `schema.dbml`, or a Confluence page that carries the design's source.

## Learn more

- [Guide](docs/guide.md): every command, key, file and setting.
- [Design docs](docs/specs): what Specfit is, and why.

## License

[MIT](LICENSE)

Third-party code bundled in `ui/vendor/`, used unmodified:

- [Mermaid](https://github.com/mermaid-js/mermaid) 11.17.2, MIT ([`ui/vendor/mermaid/LICENSE`](ui/vendor/mermaid/LICENSE)).
- [elkjs](https://github.com/kieler/elkjs) 0.12.2, EPL-2.0 ([`ui/vendor/elkjs/LICENSE.md`](ui/vendor/elkjs/LICENSE.md)), which lays out the Redis view.

Not bundled: installed with the Claude Agent SDK in `.specfit/sdk`, when you agree to it:

- [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) 1.17.0, BSD-3-Clause, the browser of Chat and Discuss. It runs on Node.js 20.19+, 22.12+ or 23+ from your PATH, not on Bun; without it Chat and Discuss work with no browser. Specfit itself needs only Bun.
