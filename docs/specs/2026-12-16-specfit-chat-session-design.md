# Chat as one continuous session

> Approved by the captain on 2026-12-16. Extends section 5.6 of `2026-12-15-specfit-design.md`; the page keeps its Chat tab.

## Why

Commenting on a diagram is one way to change the spec. The captain also wants the open-ended one: keep talking with the
agent, as in a terminal, and have it change the spec directly while every diagram redraws. Chat looks like that already,
but each message starts a new agent that remembers six turns, may not delete or restructure, and refuses a message sent
while it works.

The spec stays the protagonist: a person has to see what each message changed, and be able to take it back.

## What changes for the person

1. **One conversation, one session.** The agent remembers the whole conversation, and a follow-up does not wait for a new
   agent to start. After a restart of Specfit the conversation goes on.
2. **It may change anything in the spec.** Add, rewrite, rename, delete, restructure, with nothing selected. No
   confirmation first: each message that changes the spec makes one version, the reply lists what was added, changed and
   removed, and Undo takes it back.
3. **The diagrams follow while it works.** Each edit redraws them; the version is made when the turn ends.
4. **Type while it works.** Messages sent meanwhile wait in a visible queue, in order, and can be removed. Stop ends the
   turn: nothing of it is kept in the spec, and the queue is held until the person sends or resumes it.
5. **More room.** The chat can be widened, with the diagrams still beside it.

## How

- The Claude Agent SDK session Discuss uses (`src/discuss/sdk.ts`), with the login already on the machine. Built-in tools
  stay off (`tools: []`): no files, no commands, no repo.
- Its one tool is `edit_design({edits: [{old, new}]})`. Each `old` must occur exactly once in the working text; all edits
  of a call apply, or none. The working text is in memory. The tool answers with what is wrong (text not found, a block
  that no longer parses, a comment or question marker touched, a duplicate id) so the agent can correct it in the same
  turn, and also lists the inconsistencies between views that the edit leaves.
- At the end of a turn: text unchanged means an answer and no version. Changed means one version, committed through the
  store under the same round lock and stale rule as today. A block that parsed before the turn must parse after it.
- The first message carries the design. A later one carries it again only when the spec changed outside this conversation
  (an undo, an apply, a direct edit). The selected element, the view and flagged issues go with each message, as today.
- Deleting or renaming is allowed. Comment and question markers are kept; a comment whose element is gone shows as it
  does today for a deleted element.
- The log stays `.chat/<id>.jsonl`, and also records the native session id, so it can be resumed. When that session is
  gone, a new one starts with the recent turns. "New chat" starts a new session.
- Model choice applies from the next message.
- **Fallback.** Codex, a custom command, or Claude Code without the SDK installed keep today's one-round-per-message chat.
  With Claude Code and no SDK, Chat offers the same install as Discuss, once, and works meanwhile.

## Not in this version

A shell, reading or writing a repo, a continuous session for Codex, several sessions at once on one design.
