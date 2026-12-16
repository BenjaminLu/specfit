# 咖啡手沖課程預約

<!-- @id h-goal -->
## 目標

<!-- @id p-goal -->
讓想學手沖咖啡的人，在 App 上看到近期課程、挑一個時段、留下聯絡資料就完成預約，不必再傳訊息來回確認。

<!-- @id h-flow -->
## 使用者流程

<!-- @id p-flow -->
使用者瀏覽課程列表，選一個時段，填寫姓名與 Email 後送出；送出成功後在畫面上看到預約確認。

```flow id=user-booking
flowchart LR
  browse([瀏覽課程])
  pick[選時段]
  fill[填資料]
  submit[送出預約]
  done([收到確認])
  %% @api browse GET /classes
  %% @api submit POST /bookings
  browse --> pick
  pick --> fill
  fill --> submit
  submit --> done
```

<!-- @id h-sys -->
## 系統行為

<!-- @id p-sys -->
App 送出前先查詢該時段的剩餘名額，再呼叫 Booking API 建立預約，資料寫入 bookings 表。

```sequence id=booking
sequenceDiagram
  %% @id user
  participant user as 使用者
  %% @id app
  participant app as App
  %% @id api
  participant api as Booking API
  %% @id db
  participant db as DB
  %% @id m1
  user->>app: 選好時段，送出表單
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
  app->>user: 顯示預約確認
```

<!-- @id h-data -->
## 資料與介面

<!-- @id p-data -->
每堂課記錄標題、開課時間與名額；每筆預約記錄對應的課程、姓名、Email 與建立時間。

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
      summary: 列出近期課程
      x-table: [classes]
      parameters:
        - name: from
          in: query
          description: 從這天開始（含）；不給就是今天
          schema: { type: string, format: date }
          example: '2026-12-20'
        - name: level
          in: query
          description: 課程難度
          schema: { type: string, enum: [beginner, advanced] }
        - name: limit
          in: query
          description: 最多幾筆
          schema: { type: integer, default: 20, maximum: 100 }
          example: 20
      responses:
        '200':
          description: 近期課程列表
          content:
            application/json:
              schema:
                type: array
                items: { $ref: '#/components/schemas/Class' }
  /bookings:
    post:
      operationId: postBookings
      summary: 建立預約
      x-table: [bookings, classes]
      parameters:
        - name: Idempotency-Key
          in: header
          description: 同一個 key 在 24 小時內重送，回第一次的結果，不會重複預約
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
                name: { type: string, example: 王小明 }
                email: { type: string, format: email, example: ming@example.com }
      responses:
        '201':
          description: 預約已建立
          headers:
            Location:
              description: 新預約的網址
              schema: { type: string }
              example: /bookings/101
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Booking' }
        '400':
          description: 欄位缺漏或格式錯誤
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Error' }
              example: { code: invalid_request, message: email 格式不正確 }
components:
  securitySchemes:
    ClientSignature:
      type: apiKey
      in: header
      name: X-Signature
      description: 每個請求都要簽章
      x-signature:
        algorithm: HMAC-SHA256
        encoding: hex
        window-seconds: 300
        example-secret: demo-secret
        headers:
          - name: X-Client-Id
            description: 用戶端 id，對應一把 client_secret
            schema: { type: string }
            example: web-app
          - name: X-Timestamp
            description: Unix 秒；和伺服器相差超過 300 秒就拒絕
            schema: { type: integer }
            example: 1797408000
          - name: X-Nonce
            description: 每次請求都不同；300 秒內重複就拒絕
            schema: { type: string }
            example: 7f3c9a1e5b2d
          - name: X-Signature
            description: hex(HMAC-SHA256(client_secret, 簽章字串))
            schema: { type: string }
        string-to-sign: [method, path, query, X-Timestamp, X-Nonce, body-sha256]
        errors:
          signature_mismatch: 簽章對不上
          timestamp_expired: 時間差超過 300 秒
          nonce_reused: nonce 重複
  schemas:
    Class:
      type: object
      x-table: classes
      required: [id, title, starts_at, seats]
      properties:
        id: { type: integer, example: 12 }
        title: { type: string, example: 手沖入門 }
        starts_at: { type: string, format: date-time, example: '2026-12-20T14:00:00+08:00' }
        seats: { type: integer, example: 8 }
    Booking:
      type: object
      x-table: bookings
      required: [id, class_id, name, email, created_at]
      properties:
        id: { type: integer, example: 101 }
        class_id: { type: integer, example: 12 }
        name: { type: string, example: 王小明 }
        email: { type: string, format: email, example: ming@example.com }
        created_at: { type: string, format: date-time, example: '2026-12-16T10:02:00+08:00' }
    Error:
      type: object
      required: [code, message]
      properties:
        code: { type: string, example: invalid_request }
        message: { type: string, example: 說明哪裡錯了 }
```

<!-- @id h-out -->
## 範圍外

<!-- @id p-out -->
付款、候補名單與取消預約不在這一版。
