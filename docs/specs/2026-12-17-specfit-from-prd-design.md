# From a PRD to a design spec

Status: implemented, 2026-12-18.

## Intent

A PRD is the document a PM team, the boss and the other roles agree on. Reaching that agreement is Confluence's job, not Specfit's. Specfit starts where a builder picks up an agreed PRD that has no design spec yet: it helps them work out the part they are responsible for, write the design spec for it, and iterate on that spec.

Today an import turns any document into `design.md` as it is. That is right for a document that already is a design spec, and wrong for a PRD: the organisation's whole task becomes "the design", the agent draws parts the builder does not own, and the PRD's text gets edited as if it were the builder's.

## Goals

- Importing a document asks what it is: a PRD, or already a design spec.
- A design spec imports as today.
- A PRD starts a discussion about which part is the builder's, and only then becomes a `design.md` for that part, with architecture, flows, ER and API.
- A design keeps a list of references: the PRD's address, more pages, a Figma file, repos and branches. Any number of each.
- Changing the references and asking for it regenerates the design from them.

## Non-goals

- Reaching agreement on the PRD itself, or editing it. The PRD is read, never written.
- A live check of the design against each PRD requirement (numbered requirements, coverage). Discussion and the "To confirm" comments carry the gaps for now.
- Reading Figma's content. A Figma address is a reference the design links to; see "Left to the builder".

## Approaches considered

- A. Keep the PRD apart, and compare against it on request (an agent round listing covered, missing and to-ask-the-PM).
- B. Split the PRD into numbered requirements and have design elements declare what they cover, so coverage is computed live.
- C. Treat the PRD as a reference the design is generated from, and iterate the design from there.

Chosen: C, by the captain. It is the smallest change, uses the Discuss and apply machinery as it is, and matches how the builder works: decide the scope, get a first design, then iterate. A and B add a parallel structure to maintain.

## The design

### Import asks what the document is

The import form on the home page and `specfit import` gain a choice: **PRD** or **Design spec**. The CLI flag is `--prd`; without it, the document is a design spec, as today. The same choice is offered when a file is dropped on an empty design.

### References

A design has a list of references, kept in the design folder (beside today's repo links in `.local.json`, which they replace and extend):

- `page`: an address (a Confluence page, any URL). Each has an optional role: `prd` or none.
- `figma`: a Figma address.
- `repo`: a git work tree and branch, read-only, as today's links.

The design page shows the references and lets the captain add, remove and change them; the import form takes several. `design.md` gets a `## References` section listing the addresses, so a handed-off design carries them; Specfit writes that section and keeps it in step with the list.

### A PRD import

1. The page is read (by address or from the file) and kept in `source/`, as today. `design.md` starts with only the title and the References section.
2. Discuss opens with one question from the agent, which has read the PRD: **which part is yours?** The options are the pieces of work the agent sees in the PRD; several may be chosen, and free text is allowed. With it, a second question asks which repos and branches that part touches, offering the linked ones and free text.
3. When the scope is decided, a generate round writes `design.md` for that part only: prose, architecture, flows, sequences, ER and API. What the PRD does not settle becomes "To confirm" comments, as an import does today. Other teams' parts appear only as a short "Depends on" section of interfaces, not drawn.
4. From there the design is iterated as any other: Discuss, comments, apply, chat.

### Regenerating

After the references change (a PRD replaced by a newer page, a Figma file added), the captain can press **Regenerate**. It re-reads every reference, keeps the decided scope and the decisions confirmed in Discuss, and writes a new `design.md`. That is one new version, so `Z` and the version history take it back. Regenerating never runs by itself.

## Constraints

- No Confluence or Figma token. Pages are read as they are today: public directly, else in the captain's Chrome.
- The Agent SDK, no API key.
- No Chinese in repo documents; the page keeps its translations.
- Keep it small: no requirement numbering, no coverage engine.

## Left to the builder

- Whether a Figma address is opened in Chrome for its text (frame names, notes) or only linked. Default: only linked.
- The exact wording of the scope question's prompt to the agent.
- How the References section is marked so Specfit can find and rewrite it without touching the captain's text around it.

## Decided while building

The UI follows the approved prototype; where the plan's wording differed, the prototype won.

- Scope is a card in the side panel, not a Discuss question: Discuss questions point at elements and take one answer, and an empty design has no elements while scope is a multi-pick. Questions about the PRD go to Chat.
- The References section is bounded by `<!-- specfit:references -->` and `<!-- /specfit:references -->`; Specfit rewrites only what lies between them. Repos show there by folder name and branch.
- Page references live in `.local.json` under `refs`, beside `links`.
- The PRD reaches the agent as files, `prd/<n>-<title>.md`, never quoted in the prompt.
- The home page's Import defaults to PRD, and so does the empty design's import panel; the command defaults to a design spec (`--prd` to say otherwise). The page has no name field: the design is named after the first heading.
- The agent proposes the pieces when the page asks for them (the card does, when there are none), so a PRD imported on the command line gets them too.
- Generate has its own contract: the title and the References section stay as they are, comments already there stay, new comments follow the import's rules, and the design has at least one block. Its own prose and elements may change or go, which Regenerate needs.
- Regenerate is offered in the References window when the PRD references differ from those the design was written from. It reads the PRD pages again (a page that cannot be read stops it, with its address), keeps the scope and every decision taken in Discuss, and makes one version.
