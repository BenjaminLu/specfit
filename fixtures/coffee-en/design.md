# Pour-over coffee class booking

<!-- @id h-goal -->
## Goal

<!-- @id p-goal -->
People who want to learn pour-over coffee see the upcoming classes in the app, pick a time, leave their contact details and are booked, with no messages back and forth.

<!-- @id h-flow -->
## User flow

<!-- @id p-flow -->
The customer browses the classes, picks a time, fills in a name and email and submits; the booking confirmation then shows on screen.

```flow id=user-booking
flowchart LR
  browse([Browse classes])
  pick[Pick a time]
  fill[Fill in details]
  submit[Submit booking]
  done([Get confirmation])
  %% @api browse GET /classes
  %% @api submit POST /bookings
  browse --> pick
  pick --> fill
  fill --> submit
  submit --> done
```

<!-- @id h-sys -->
## System behaviour

<!-- @id p-sys -->
Before submitting, the app checks how many seats are left, then calls the Booking API to create the booking, which is stored in the bookings table.

```sequence id=booking
sequenceDiagram
  %% @id user
  participant user as Customer
  %% @id app
  participant app as App
  %% @id api
  participant api as Booking API
  %% @id db
  participant db as DB
  %% @id m1
  user->>app: Pick a time, submit the form
  %% @id m2
  %% @api GET /classes/{id}/seats
  app->>api: GET /classes/{id}/seats
  %% @id m3
  api-->>app: 200 seats_left
  %% @id m4
  %% @api POST /bookings
  app->>api: POST /bookings
  %% @id m5
  api->>db: insert bookings
  %% @id m6
  db-->>api: ok
  %% @id m7
  api-->>app: 201 Created
  %% @id m8
  app->>user: Show the confirmation
```

<!-- @id h-data -->
## Data and interfaces

<!-- @id p-data -->
Each class has a title, a start time and a number of seats; each booking records its class, name, email and creation time.

```erd id=core
Table classes {
  id int [pk]
  title varchar
  starts_at timestamp
  seats int
}

Table bookings {
  id int [pk]
  class_id int
  name varchar
  email varchar
  created_at timestamp
}

Ref: bookings.class_id > classes.id
```

```openapi id=api
openapi: 3.1.0
info:
  title: Booking API
  version: 0.1.0
servers:
  - url: https://api.example.com
security:
  - ClientSignature: []
paths:
  /classes:
    get:
      operationId: getClasses
      summary: List upcoming classes
      x-table: [classes]
      parameters:
        - name: from
          in: query
          description: From this day on (inclusive); today if left out
          schema: { type: string, format: date }
          example: '2026-12-20'
        - name: level
          in: query
          description: Class level
          schema: { type: string, enum: [beginner, advanced] }
        - name: limit
          in: query
          description: How many at most
          schema: { type: integer, default: 20, maximum: 100 }
          example: 20
      responses:
        '200':
          description: The upcoming classes
          content:
            application/json:
              schema:
                type: array
                items: { $ref: '#/components/schemas/Class' }
  /bookings:
    post:
      operationId: postBookings
      summary: Create a booking
      x-table: [bookings, classes]
      parameters:
        - name: Idempotency-Key
          in: header
          description: Sent again with the same key within 24 hours, it returns the first result instead of booking twice
          schema: { type: string }
          example: b7e1c2d4-9f0a-4c1e-8a55-2f6d1e0b3c77
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              x-table: bookings
              required: [class_id, name, email]
              properties:
                class_id: { type: integer, example: 12 }
                name: { type: string, example: Alex Chen }
                email: { type: string, format: email, example: alex@example.com }
      responses:
        '201':
          description: Booking created
          headers:
            Location:
              description: URL of the new booking
              schema: { type: string }
              example: /bookings/101
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Booking' }
        '400':
          description: A field is missing or malformed
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Error' }
              example: { code: invalid_request, message: email is not valid }
components:
  securitySchemes:
    ClientSignature:
      type: apiKey
      in: header
      name: X-Signature
      description: Every request is signed
      x-signature:
        algorithm: HMAC-SHA256
        encoding: hex
        window-seconds: 300
        example-secret: demo-secret
        headers:
          - name: X-Client-Id
            description: The client id; each has its own client_secret
            schema: { type: string }
            example: web-app
          - name: X-Timestamp
            description: Unix seconds; refused when over 300 seconds off the server's clock
            schema: { type: integer }
            example: 1797408000
          - name: X-Nonce
            description: Different for every request; refused when repeated within 300 seconds
            schema: { type: string }
            example: 7f3c9a1e5b2d
          - name: X-Signature
            description: hex(HMAC-SHA256(client_secret, string to sign))
            schema: { type: string }
        string-to-sign: [method, path, query, X-Timestamp, X-Nonce, body-sha256]
        errors:
          signature_mismatch: The signature does not match
          timestamp_expired: Over 300 seconds off
          nonce_reused: The nonce was used before
  schemas:
    Class:
      type: object
      x-table: classes
      required: [id, title, starts_at, seats]
      properties:
        id: { type: integer, example: 12 }
        title: { type: string, example: Pour-over basics }
        starts_at: { type: string, format: date-time, example: '2026-12-20T14:00:00+08:00' }
        seats: { type: integer, example: 8 }
    Booking:
      type: object
      x-table: bookings
      required: [id, class_id, name, email, created_at]
      properties:
        id: { type: integer, example: 101 }
        class_id: { type: integer, example: 12 }
        name: { type: string, example: Alex Chen }
        email: { type: string, format: email, example: alex@example.com }
        created_at: { type: string, format: date-time, example: '2026-12-16T10:02:00+08:00' }
    Error:
      type: object
      required: [code, message]
      properties:
        code: { type: string, example: invalid_request }
        message: { type: string, example: What went wrong }
```

<!-- @id h-cache -->
## Cache

<!-- @id p-cache -->
Seats left are counted in Redis so a booking never reads the table under load; a short lock stops the same email booking one class twice, and every booking is put on a stream for the notifier.

```redis id=cache
actors:
  - name: syncUpcoming
    kind: job
    note: every 5 minutes
  - name: notify-service
    kind: service
    note: consumer group notify
keys:
  - key: "class:{class_id}:seats"
    type: hash
    ttl: class end + 1h
    fields:
      - { name: left, type: int, meaning: "seats left; below 0 rolls back", example: "7" }
      - { name: version, type: int, meaning: classes.updated_at, example: "1766390400" }
    source: classes.seats
    invalidate: DEL when the class changes, rebuilt on read
    writes:
      - { by: postBookings, cmd: "HINCRBY -1", field: left }
      - { by: syncUpcoming, cmd: HSET, field: version }
    reads:
      - { by: getClasses, cmd: HGET left, field: left }
  - key: "booking:lock:{class_id}:{email}"
    type: string
    ttl: 10s
    fields:
      - { name: value, type: str, meaning: the request id, example: req_9f2c }
    invalidate: "DEL after the booking; 409 when it is taken"
    writes:
      - { by: postBookings, cmd: SET NX EX 10, field: value }
    reads:
      - { by: retryBooking, cmd: GET, field: value }
  - key: classes:upcoming
    type: zset
    ttl: ""
    fields:
      - { name: member, type: str, meaning: class_id, example: "42" }
      - { name: score, type: float, meaning: start time in unix seconds, example: "1766563200" }
    source: classes.starts_at
    writes:
      - { by: syncUpcoming, cmd: ZADD / ZREM, field: member }
    reads:
      - { by: getClasses, cmd: ZRANGEBYSCORE, field: score }
  - key: booking:events
    type: stream
    ttl: MAXLEN ~100k
    fields:
      - { name: type, type: str, meaning: booked or cancelled, example: booked }
      - { name: booking_id, type: int, meaning: bookings.id, example: "1031" }
      - { name: at, type: str, meaning: ISO 8601, example: "2026-12-22T08:00Z" }
    source: bookings
    writes:
      - { by: postBookings, cmd: XADD }
    reads:
      - { by: notify-service, cmd: XREADGROUP }
```

<!-- @id h-out -->
## Out of scope

<!-- @id p-out -->
Payment, a waiting list and cancellations are not in this version.
