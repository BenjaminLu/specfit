# Specfit: a Redis view

## Why

A technical design that changes what lives in Redis is hard to review from prose. A reviewer needs three answers, with the evidence on one screen:

1. What each key holds: its type, its TTL, and every field (or member, score, stream entry field) with a type, a meaning and an example value.
2. Who writes it and who reads it, and with which Redis command.
3. Where the data comes from, so it stays in step with the database.

The view is drawn only when the design has a `redis` block. A spec that does not touch Redis shows no Redis view at all.

## Approved look

The prototype `.superpowers/prototypes/redis-view.build.ts` (screenshots and HTML under the session scratchpad) is the contract:

- Three layers, left to right: writers, keys, readers.
- Each key is a box like an ER table: a header with the key pattern, a type badge and the TTL, then one row per field (name, type, meaning, example), then a footer line with the source and the invalidation rule.
- Edges carry the Redis command as a label sitting on the line. Writes are solid, reads are dashed. An edge ends on the row of the field it touches, or on the header when it touches the whole key.
- Each writer and reader has its own colour; its edges and labels use it, and its box has a left stripe in it.
- Hovering a writer, reader or key keeps only its edges and neighbours lit and dims the rest.
- Something that does not match the rest of the design (a reader or writer that is not an operation in the API block and is not declared as an actor; a source column that is not in the ER block) is red: the box, its edges and the key it touches.
- The diagram zooms like the other views: the − / + buttons, Ctrl or ⌘ with the wheel, and the keys `+`, `-` and `0`. When zoomed in, only the diagram scrolls, not the whole row of panes.
- On a phone the layers stack: each key with its writers above and its readers below. The stacked layout has no zoom: it is text that wraps to the width of the phone. The same stacked layout, with a note, is shown when elkjs cannot be loaded.

Layout is computed by ELK (`elkjs` 0.12.2, layered algorithm, orthogonal routing, fixed ports per field row), not placed by hand. The same block always gives the same picture.

## The block

A fenced YAML block, like the `openapi` block:

````markdown
```redis id=cache
actors:
  - name: syncUpcoming
    kind: job            # job | service
    note: every 5 minutes
keys:
  - key: "class:{class_id}:seats"
    type: hash           # string | hash | list | set | zset | stream
    ttl: course end + 1h
    fields:
      - { name: left, type: int, meaning: seats left, below 0 rolls back, example: "7" }
      - { name: version, type: int, meaning: classes.updated_at, example: "1766390400" }
    source: classes.seats          # ER table.column, optional
    invalidate: DEL when classes changes, rebuilt on read
    writes:
      - { by: createBooking, cmd: "HINCRBY -1", field: left }
    reads:
      - { by: listClasses, cmd: "HGET left", field: left }
```
````

- `by` is an `operationId` in the `openapi` block, or the `name` of an entry in `actors`.
- `field` is optional; without it the edge ends on the key's header.
- `source` is optional; when present it is checked against the `erd` block.
- For a `zset` the fields are `member` and `score`; for a `stream`, the entry fields; for a `string`, one field named `value`.

## Checks

Added to the existing inconsistency checks, shown the same way as the others:

- A `by` that is neither an operation nor an actor.
- A `source` whose table or column is not in the `erd` block.
- A `field` on an edge that is not one of the key's fields.

## Comments and agents

- Comment targets: `redis:<block id>#<key>` for a key, `redis:<block id>#<key>.<field>` for a field, like the ER targets.
- The skills that write blocks (`design-import`, `design-chat`, `design-chat-session`, `design-apply`, `design-discuss` where it lists the blocks) learn the block. They write it only when the design stores something in Redis; they never add an empty one.
- Export carries the block as it is, like the other blocks.

## Dependencies

- `ui/vendor/elkjs/` holds `elk.bundled.js` 0.12.2 (sha512 checked against the npm registry), its `LICENSE.md` and a `VERSION` file, the same way `ui/vendor/mermaid/` is held. elkjs is EPL-2.0 (or GPL-3.0-or-later); Specfit uses it unmodified under EPL-2.0, and the README's third-party list names it.
- No npm dependency is added.

## Not in this change

- Using ELK for the ER and flow views. It may follow later.
- Editing the diagram by dragging; the layout is always computed.
