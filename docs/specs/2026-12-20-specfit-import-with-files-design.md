# Files added while importing

Status: implemented, 2026-12-20.

## Why

A design is usually started from a document plus a handful of things around it: brand copy, meeting
notes, an error-code sheet, screens. Today those can only be added after the design exists, from the
file tree under Document, so the first version of the design is written without them. The captain
wants to bring them in the same step as the import, so the agent reads them while it writes the first
version.

## What

- The home page's Import form gets one more optional part, under the repos: **Related files**. It takes
  files and whole folders, by drag and drop or by clicking to pick. The part above it (the document to
  import) stays as it is; the two drop areas are separate.
- What was added is listed in the form: folder paths kept (`brand/brand-copy.md`), each with its size and
  a remove button. A file that is refused stays in the list, struck through, with its reason (looks like
  a secret, a hidden file, larger than 20 MB); there is no separate toast. Under the list: how many files
  will go into the new design's Files.
- The explanation (the agent reads them while writing the design; they can be changed later in the file
  tree; at most 20 MB a file) is a tooltip on the drop area, not standing text.
- On Import, the files go into the new design's `files/`, with their folders, before any agent runs.
  Then the import goes on as today. The design opens with the files already in the tree.
- The same rules as the file tree: names refused by `DENY`, hidden files and folders skipped or refused,
  links and paths outside refused, one file per request.
- **The limit is 20 MB a file**, both here and in the file tree (it was 2 MB). The document being
  imported keeps its own 2 MB limit.
- The agent that writes a design spec on import (the design-import stage) reads the design's files the
  way generate does, within the same budget: files first, repos get what is left. A file too big for the
  budget is named, not read.

## Approaches

1. **Send everything in the import request.** One multipart with the document and every file. Simple,
   but a folder of screens is far over any sane body cap, and a refused file would fail the whole import.
2. **Hold the agent stage until the files are in (chosen).** With files in the form, the import request
   says `hold`: the design is made and the document converted as today, but the agent stage does not
   start. The page uploads the files one by one to the new design's existing `POST /api/files`, then asks
   the design to go on (`POST /api/import/go`), which starts the stage. A PRD import and an exported
   page have no stage at import, so for them the page just uploads and opens.
3. **Upload after the agent started.** Simplest, but the first version would be written without the
   files, which is the thing being asked for.

## Left to the builder

- If the page is closed between hold and go, the design keeps its converted text and no agent stage
  ran: the same state as an import whose agent failed. Opening the design does not resume it.
- The held state lives in the server's memory; `go` on a design with nothing held answers 409.
