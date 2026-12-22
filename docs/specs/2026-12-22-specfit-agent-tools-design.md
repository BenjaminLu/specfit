# Chat and Discuss agents with Claude Code's own tools

Date: 2026-12-22. Status: built.

## Why

People discuss a spec with the agent in Chat and Discuss. Until now those agents had no built-in tools: they
could not search the web, run git or gh, or read code history, so "look up how Stripe does refunds, dig out why
our refund is 80 %, then let us weigh the options" was not possible. They should work like the person's local
Claude Code CLI. The other agent rounds (apply, generate, import, scope, review of a reference) stay as they
are: `claude -p --restricted` with Read and Edit on a working copy (src/agent.ts).

## Decisions

1. **Tools and settings.** Chat and Discuss sessions (src/sdk.ts `openSession`) get Claude Code's full built-in
   tool set (`tools: { type: 'preset', preset: 'claude_code' }`) plus their own in-process MCP tools, and load
   the person's user settings (`settingSources: ['user']`), so their allow and deny rules, hooks and defaults
   apply as in their CLI. Project and local settings are not loaded; `strictMcpConfig` stays on.
2. **Auto mode** (`permissionMode: 'auto'`) is the default.
3. **Asks.** When auto mode asks (`canUseTool`), the panel shows a card: the whole command or input, why it was
   asked (title, decision reason, description, when given), and **Allow** (this call), **Allow X for this
   conversation** (the suggestions returned as `updatedPermissions`, destination forced to `session`, never written
   to the person's settings; hidden when there are no suggestions, or when the ask forbids a lasting rule or auto
   mode could not check it) and **Deny**. The tool call waits for the answer. Stopping the turn or closing the
   session denies what still waits; so does the end of the turn.
4. **Refusals.** When auto mode denies outright (`permission_denied` system message, matched to its `tool_use`
   by id for the input), the panel shows a card with the command, the reason and **Allow**. Allow sends, in the
   same conversation, a message from the person that allows that exact call and asks the agent to run it again
   (`I allow this exact call: …`, in the page's language). Auto mode reads that consent from the
   conversation. In Chat it is an ordinary message (a new turn, queued like any while one runs); in Discuss it is
   said in the discussion and sent as a turn of its own, after the running one. A refusal card stays until it is
   answered, or the conversation or the discussion is replaced (at most five per panel).
5. **Steps.** Each tool call of the main agent is a step line: a kind (Web for WebSearch and WebFetch, git, gh,
   Bash, Read for Read, Grep and Glob, otherwise the tool name) and one line (command, URL, query, path). In Chat
   they are progress lines (marked with a private-use character), so a finished reply keeps them in its "N steps"
   list; in Discuss they are `steps` in the state, under "the agent is thinking".
6. **Answered cards** collapse to one line: `✓ Allowed · <command>` or `✕ Denied · <command>`. In Chat that line
   is a progress line too.
7. **Sources.** The agent is told to end an answer built on what it looked up with one `Sources:` line. Links
   render as links already; there is no other UI for it.
8. **Linked repos first, then gh.** Both agents are told (system text, src/agent-tools.ts `toolsText`) the local
   paths of the design's linked repos with their branch and `remote.origin.url`, and the rule: code history with
   git in those clones; otherwise gh. Never search the disk for clones.
9. **The design's own files.** The agents must not write in the design's folder with built-in tools; the design
   changes only through Chat's `edit_design` and Discuss's tools. The system text says so, and it is enforced
   three times: `disallowedTools` path rules (`Edit(//<dir>/**)`, also Write, MultiEdit, NotebookEdit), a
   `PreToolUse` hook, and `canUseTool`, which deny such a call. Bash cannot be fully policed: the system text and
   auto mode are accepted for it.
10. **Where it runs.** `cwd` stays the SDK folder: native sessions are kept per folder, and resume keeps working.

## Plumbing

- `openSession` takes `design`, `onTool`, `onAsk(ask, signal)` and `onDenied`. A turn has an AbortController,
  aborted when the turn ends, that denies its asks; while an ask waits, the turn is not counted as silent.
- src/design-app.ts keeps the asks and refusals of both panels (`permissions`, in GET /api/doc and every
  `permissions` event) and answers them on `POST /api/permission { id, answer: allow | session | deny }`: 404
  for an id unknown or answered, 400 for a bad answer or `session` where it is not offered, and the server's
  usual origin check.
- The page draws the steps and cards with ui/agent-steps.ts, styled as the approved prototype (`.tl`, `.perm`).
