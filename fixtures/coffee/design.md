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
paths:
  /classes:
    get:
      operationId: getClasses
      summary: 列出近期課程
      x-table: [classes]
      responses:
        '200':
          description: 課程列表（id, title, starts_at, seats）
  /bookings:
    post:
      operationId: postBookings
      summary: 建立預約
      x-table: [bookings, classes]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [class_id, name, email]
              properties:
                class_id: { type: integer }
                name: { type: string }
                email: { type: string }
      responses:
        '201':
          description: 預約已建立
        '400':
          description: 欄位缺漏或格式錯誤
```

<!-- @id h-out -->
## 範圍外

<!-- @id p-out -->
付款、候補名單與取消預約不在這一版。
