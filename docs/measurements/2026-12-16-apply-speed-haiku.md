# Apply speed, 2026-12-16

Real apply rounds through Claude Code (model: haiku) on fresh copies of `fixtures/coffee/`, run by `bun scripts/measure-apply.ts`.
Each round with n comments uses the first n of these, in this order (the rounds used them in Traditional Chinese; translated here):

- `sequence:booking#m4`: Check that seats are left before submitting; return 409 when full
- `erd:core#bookings`: Record the booking status: pending / confirmed / cancelled
- `flow:user-booking#submit`: Send the customer a confirmation email after this step
- `openapi:api#getClasses`: Return 429 when queried too often
- `erd:core#classes`: Add an updated_at column to this table

Times run from spawning the agent. "Validation" is Specfit's contract check of the agent's edit. "Seats issue fixed" is
whether the fixture's red `GET /classes/{id}/seats` inconsistency is gone afterwards (only asked when the m4 comment was in the
round). Changed targets: `+` new, `~` modified, `-` deleted.

## default Claude config, model haiku

Command: `claude -p --restricted --strict-mcp-config --tools Read,Edit --output-format stream-json --verbose --permission-mode acceptEdits --model haiku <prompt>`

| # | comments | first stdout byte | first readable line | total | validation | outcome | seats issue fixed | issues after | changed targets |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 | 0.3 s | 2.0 s | 23.1 s | ok | 1 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#enough, +sequence:booking#full, +sequence:booking#full-msg, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 2 | 2 | 0.3 s | 1.9 s | 31.8 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#full, +sequence:booking#m9, +sequence:booking#m10, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#getClassSeats@404, ~openapi:api#postBookings@201, +openapi:api#postBookings@409 |
| 3 | 2 | 0.3 s | 2.0 s | 30.2 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, ~sequence:booking#m4, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, ~openapi:api#postBookings@201, +openapi:api#postBookings@409 |
| 4 | 3 | 0.3 s | 1.9 s | 42.1 s | ok | 3 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#mail, +flow:user-booking#e:submit-mail, +flow:user-booking#e:mail-done, ~prose:doc#p-sys, +sequence:booking#seats-check, +sequence:booking#m4-full, +sequence:booking#full-user, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, ~openapi:api#postBookings@201, +openapi:api#postBookings@409, -flow:user-booking#e:submit-done |
| 5 | 5 | 0.3 s | 2.5 s | 47.6 s | ok | 5 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#mail, +flow:user-booking#e:submit-mail, +flow:user-booking#e:mail-done, +sequence:booking#seat-check, +sequence:booking#m4-full, +erd:core#classes.updated_at, +erd:core#bookings.status, +openapi:api#getClasses@429, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, ~openapi:api#postBookings@201, +openapi:api#postBookings@409, -flow:user-booking#e:submit-done |

With the default Claude config, model haiku, 5 of 5 rounds passed validation. A round took 31.8 s at the median (range 23.1 s – 47.6 s); 1 of 5 finished inside the 30 s target. The first readable progress line arrived after 2.0 s at the median; the first stdout byte is Claude's startup event and says little about the agent's work. The `GET /classes/{id}/seats` inconsistency was resolved in 5 of the 5 rounds that included the m4 comment.
