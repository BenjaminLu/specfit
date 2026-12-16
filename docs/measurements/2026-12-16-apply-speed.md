# Apply speed, 2026-12-16

Real apply rounds through Claude Code (model: the CLI's default, claude-opus-5-5 at the time) on fresh copies of `fixtures/coffee/`, run by `bun scripts/measure-apply.ts`.
Each round with n comments uses the first n of these, in this order (the rounds used them in Traditional Chinese; translated here):

- `sequence:booking#m4`: Check that seats are left before submitting; return 409 when full
- `erd:core#bookings`: Record the booking status: pending / confirmed / cancelled
- `flow:user-booking#submit`: Send the customer a confirmation email after this step
- `openapi:api#getClasses`: Return 429 when queried too often
- `erd:core#classes`: Add an updated_at column to this table

Times run from spawning the agent. "Validation" is Specfit's contract check of the agent's edit. "Seats issue fixed" is
whether the fixture's red `GET /classes/{id}/seats` inconsistency is gone afterwards (only asked when the m4 comment was in the
round). Changed targets: `+` new, `~` modified, `-` deleted.

## default Claude config

Command: `claude -p --restricted --strict-mcp-config --tools Read,Edit --output-format stream-json --verbose --permission-mode acceptEdits <prompt>`

| # | comments | first stdout byte | first readable line | total | validation | outcome | seats issue fixed | issues after | changed targets |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 | 0.3 s | 2.8 s | 24.2 s | ok | 1 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-seats, +sequence:booking#m-full, +sequence:booking#m-full-msg, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 2 | 2 | 0.3 s | 2.8 s | 30.1 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-full, +sequence:booking#m-409, +sequence:booking#m-full, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 3 | 2 | 0.3 s | 2.8 s | 32.5 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m9, +sequence:booking#m10, +sequence:booking#alt-full, +sequence:booking#m11, +sequence:booking#m12, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 4 | 3 | 0.3 s | 2.6 s | 37.2 s | ok | 3 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#mail, +flow:user-booking#e:submit-mail, +flow:user-booking#e:mail-done, ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-full, +sequence:booking#m-409, +sequence:booking#m-full, +sequence:booking#m-mail, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 5 | 5 | 0.3 s | 2.7 s | 42.6 s | ok | 5 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#mail, +flow:user-booking#e:submit-mail, ~prose:doc#p-sys, +sequence:booking#check-seats, +sequence:booking#seats-result, +sequence:booking#alt-full, +sequence:booking#full-409, +sequence:booking#show-full, +sequence:booking#send-mail, ~prose:doc#p-data, +erd:core#classes.updated_at, +erd:core#bookings.status, +openapi:api#getClasses@429, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |

With the default Claude config, 5 of 5 rounds passed validation. A round took 32.5 s at the median (range 24.2 s – 42.6 s); 1 of 5 finished inside the 30 s target. The first readable progress line arrived after 2.8 s at the median; the first stdout byte is Claude's startup event and says little about the agent's work. The `GET /classes/{id}/seats` inconsistency was resolved in 5 of the 5 rounds that included the m4 comment.

## Earlier run: prompt without the flagged inconsistencies

Command: `claude -p --restricted --strict-mcp-config --tools Read,Edit --output-format stream-json --verbose --permission-mode acceptEdits <prompt>`

| # | comments | first stdout byte | first readable line | total | validation | outcome | seats issue fixed | issues after | changed targets |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 | 0.3 s | 2.7 s | 24.2 s | ok | 1 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-seats, +sequence:booking#m-full, +sequence:booking#m-full-msg, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 2 | 2 | 0.3 s | 2.8 s | 31.5 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-full, +sequence:booking#m-409, +sequence:booking#m-full, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 3 | 2 | 0.3 s | 2.8 s | 31.7 s | ok | 2 applied, 0 asked | no | 2 | ~prose:doc#p-flow, +flow:user-booking#e:submit-pick, ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-full, +sequence:booking#m-409, +sequence:booking#m-full, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#postBookings@409 |
| 4 | 3 | 0.3 s | 2.7 s | 39.9 s | ok | 3 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#mail, +flow:user-booking#e:submit-mail, ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-seats, +sequence:booking#m-full, +sequence:booking#m-full-msg, +sequence:booking#m-mail, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 5 | 5 | 0.3 s | 2.6 s | 39.3 s | ok | 5 applied, 0 asked | no | 2 | ~prose:doc#p-flow, +flow:user-booking#mail, +flow:user-booking#e:submit-mail, ~prose:doc#p-sys, +sequence:booking#m9, +sequence:booking#m10, +sequence:booking#alt-seats, +sequence:booking#m11, +sequence:booking#m12, +sequence:booking#m13, ~prose:doc#p-data, +erd:core#classes.updated_at, +erd:core#bookings.status, +openapi:api#getClasses@429, +openapi:api#postBookings@409 |

Same config, but the prompt did not yet list Specfit's flagged inconsistencies: 5 of 5 rounds passed validation. A round took 31.7 s at the median (range 24.2 s – 39.9 s); 1 of 5 finished inside the 30 s target. The first readable progress line arrived after 2.7 s at the median; the first stdout byte is Claude's startup event and says little about the agent's work. The `GET /classes/{id}/seats` inconsistency was resolved in 3 of the 5 rounds that included the m4 comment.

Listing the flagged elements in the prompt took the seats fix from 3 of 5 to 5 of 5 rounds at about the same speed.

## --effort low

Command: `claude -p --restricted --strict-mcp-config --tools Read,Edit --output-format stream-json --verbose --effort low --permission-mode acceptEdits <prompt>`

| # | comments | first stdout byte | first readable line | total | validation | outcome | seats issue fixed | issues after | changed targets |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 | 0.3 s | 2.7 s | 26.5 s | ok | 1 applied, 0 asked | yes | 0 | +flow:user-booking#e:submit-pick, ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-seats, +sequence:booking#m-409, +sequence:booking#m-full, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 2 | 2 | 0.3 s | 2.9 s | 29.5 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m9, +sequence:booking#m10, +sequence:booking#alt-seats, +sequence:booking#m11, +sequence:booking#m12, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 3 | 2 | 0.3 s | 2.6 s | 30.1 s | ok | 2 applied, 0 asked | yes | 0 | ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-full, +sequence:booking#m-409, +sequence:booking#m-full, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 4 | 3 | 0.3 s | 2.7 s | 36.3 s | ok | 3 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#send_mail, +flow:user-booking#e:submit-send_mail, ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-left, +sequence:booking#alt-seats, +sequence:booking#m-full, +sequence:booking#m-full-msg, +sequence:booking#m-mail, ~prose:doc#p-data, +erd:core#bookings.status, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409 |
| 5 | 5 | 0.3 s | 2.6 s | 37.5 s | ok | 5 applied, 0 asked | yes | 0 | ~prose:doc#p-flow, +flow:user-booking#send-mail, +flow:user-booking#e:submit-send-mail, +flow:user-booking#e:send-mail-done, ~prose:doc#p-sys, +sequence:booking#m-check, +sequence:booking#m-seats, +sequence:booking#alt-full, +sequence:booking#m-full, +sequence:booking#m-full-msg, +sequence:booking#m-mail, ~prose:doc#p-data, +erd:core#classes.updated_at, +erd:core#bookings.status, +openapi:api#getClasses@429, +openapi:api#getClassSeats, +openapi:api#getClassSeats@200, +openapi:api#postBookings@409, -flow:user-booking#e:submit-done |

With the default Claude config plus `--effort low`, 5 of 5 rounds passed validation. A round took 30.1 s at the median (range 26.5 s – 37.5 s); 2 of 5 finished inside the 30 s target. The first readable progress line arrived after 2.7 s at the median; the first stdout byte is Claude's startup event and says little about the agent's work. The `GET /classes/{id}/seats` inconsistency was resolved in 5 of the 5 rounds that included the m4 comment.
