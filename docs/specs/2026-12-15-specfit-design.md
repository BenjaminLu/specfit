# Specfit：边圈边讲改设计，改到对

> 状态：captain 2026-12-16 批准（prototype 见 prototype/design-loop.html）。名称 Specfit（captain 2026-12-16 定）。

## 1. 意图与为什么

写 code 之前，人应该把更多时间花在设计上：把一份设计（design.md，或公司常用的 Confluence PRD）翻译成工程师熟悉的技术文件——
agentic sequence diagram、数据库 ER diagram、用户操作流程图、API 文档（Swagger/OpenAPI）——然后像 open-slide 改投影片那样，
**在图上边圈边讲、边看边改**，直到设计是对的。本工具只做这一段（内圈）；设计确定后的实作与 review（外圈）是 Crew Studio 的工作。

open-slide（github.com/open-slide/open-slide）证明了这种体验：按 `C` 圈一个元素或拖一块区域、留一句话，评论存成源文件里的标记，
一键「Apply comments」让 agent 一次改完，马上重新渲染。人愿意一直改到对，靠的是两件事：**反馈够快、画面够简单易懂**。
这两条是本工具成败的唯一标准。

术语：
- **内圈（设计）**：圈 → 讲 → 套用 → 重画，秒级，不碰 code。
- **外圈（实作）**：设计确定后写 code、review、修到对。**不在本工具范围**，由 Crew Studio 负责；本工具交出的是设计稿与导出产出。

## 2. 目标、非目标、反目标

**目标**
- G1 任何格式的设计输入（design.md、Confluence 粘贴或导出的 HTML、Word/Google Docs 导出）都能导入成同一份设计稿。
- G2 设计稿渲染成五个视图：原文、sequence、ER、用户操作流程、API 文档；文件一改，视图一秒内重画，不经过 LLM。
- G3 在任何视图上圈选（点元素或拖区域）留评论，打字或口述；评论存进设计稿；一键套用，agent 只改被圈到的部分。
- G4 每次套用后，新旧版本差异在图上高亮（新增 / 修改 / 删除的节点），可撤销到任一版本。
- G5 视图之间互相对得上，由确定性检查保证（见 5.5），不一致处直接标在图上。
- G7 全部本地处理；最后可以导出产出（见 5.8）。
- G9 能用情境走查验证设计走得通（5.12）。
- G8 通用：任何 repo、任何 coding agent CLI（Claude Code、Codex 等）都能用，像 open-slide 一样以 npm 包 + agent skills 发布。

**非目标**
- 不做多人协作、权限、审批流（不管谁是 PRD owner；不做 PM 同意流程）。
- 不直接读写 Confluence 或任何需要登录的服务；Confluence 内容由 captain 粘贴或导出文件后丢进来，导出结果由 captain 自己贴回。
- 不写 code、不做 code review、不碰 PR、不包含 baton：外圈（实作、AI review、baton 问到懂）都是 Crew Studio 的工作。本工具的 agent 只能改 `design/` 里的文件。
- v1 不做设计稿的实时多人编辑、不做云端托管。
- PR 对照设计、Mission（目标 + 多个 PR）留给 Crew Studio（captain 2026-12-16：「PR 对照留给 crew studio 就好了」）。Studio 之后可以读 Specfit 的设计稿与元素 id，自己做对照。
- 不由 agent 主动提出失败情境（逾时、重复送出等）：留到写完 code 之后的 code review 阶段处理（captain 2026-12-16）。

**反目标**（技术上能用但算失败）
- 每改一次就要等 LLM 重画整套图（反馈变慢，人就不改了）。
- 画面信息密度过高、需要读说明才看得懂。
- 导入后原文被悄悄改写、丢段落，或四种图之间互相矛盾却不提示。

## 3. 约束

- C1 本地运行：一个本地 server + 浏览器页面；文件都在使用者的 repo（或任意文件夹）里的 `design/`。
- C2 不处理凭证：工具不存任何 API key；agent 调用走使用者自己已登录的 CLI。
- C3 渲染确定性：同一份设计稿永远画出同一组图；LLM 只负责改文字和结构化区块。
- C4 视觉：沿用 open-slide 的克制风格——一次一个焦点、颜色只用来表示状态（新增 / 修改 / 不一致 / 有评论），light/dark 都要。
- C5 语言：介面有 English、繁體中文、简体中文（简中由 OpenCC 转换）。顶栏有语言选单，选过就记住；没选过跟随浏览器语言，其他语言一律用 English。设计稿内容是什么语言就保留什么语言。README 与 README 的图一律用英文，图用英文范例。

## 4. 方案（captain 已选 A）

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A 独立通用工具（选定）** | 像 open-slide：npm 包，`npx specfit` 起本地页面；附带 agent skills（导入、套用评论） | 任何 repo / agent 都能用，内圈最短；Studio 之后另外接 |
| B 做进 Crew Studio 审查室（「设计室」） | 沿用 Studio 的 agent、Mission、问到懂 | 只有 Studio 用户能用；每次套用要走 Studio 的执行确认，内圈变慢 |
| C 扩充 baton packet 本身 | packet 加圈选与套用 | baton 是事后总结，塞不进从零设计与「定了才做」的流程 |

captain 的话：「跟 open slide 一样是通用工具」「都是本地处理 最终可以汇出产出」「Code 等我们设计全部确定再下令跑」「不用管外圈的事 那是 crew studio 的工作」。

## 5. 设计

### 5.1 设计稿：`design/design.md`

一份 Markdown，是唯一事实来源。正文是人写的说明；技术结构放在带 id 的围栏区块里：

````markdown
## 下单流程
用户提交订单后……

```sequence id=checkout
%% Mermaid sequenceDiagram
```

```flow id=user-checkout
%% Mermaid flowchart：用户操作
```

```erd id=core
// DBML
```

```openapi id=api
# OpenAPI 3.1 YAML（可只写这份设计涉及的 path）
```
````

- 一份设计稿可以有多个同类区块（例如两个 sequence），各有 id。
- 评论以标记形式存在被评论区块的旁边（类似 open-slide 的 `@slide-comment`），格式：
  `<!-- @sf-comment id=c7 target="sequence:checkout#msg-3" at=2026-12-15T10:02 status=open -->这一步应该先验证库存<!-- /@sf-comment -->`
  `target` 指向区块 id 加元素（消息、参与者、表、字段、关系、path、operation、流程节点、正文段落）。
- 历史：每次套用前把整份设计稿快照到 `design/.history/<n>.md`；撤销 = 恢复某个快照。

### 5.2 导入（一次性，可以慢）

- `specfit import <file>` 或把文件拖进页面：支持 `.md`、Confluence 导出的 `.html` / `.doc`、粘贴的富文本、`.docx`。
- 先确定性地转成 Markdown（保留标题、表格、图片引用），原文另存 `design/source/`，永不改写。
- 再由 agent（skill `/design-import`）读 Markdown，补出四类结构化区块；它推不出来的地方写成「待确认」评论挂在对应位置，而不是猜。
- 已有 code 的 repo：导入时 agent 可以读 repo（schema、migration、路由、现有 OpenAPI）来反推 ER 与 API，反推得到的元素标注来源（`from: db/schema.sql`），和设计新增的元素在图上区分颜色。

### 5.3 五个视图

页面左侧一列视图切换：原文 · 流程 · Sequence · ER · API。每个视图：
- **原文**：渲染后的 Markdown，评论以气泡显示在段落旁。
- **流程**（用户操作）、**Sequence**：Mermaid 渲染成 SVG；每个节点 / 消息可点。
- **ER**：DBML 渲染成 SVG（表、字段、关系），可拖动布局（布局只存在 `design/.layout.json`，不进设计稿）。
- **API**：OpenAPI 渲染成精简的文档视图（path 列表 → 展开看 request / response / 例子），不是完整的 Swagger UI。
  - request body 和每个有 body 的 response 都显示**真正的 JSON 范例**（key 加值，可一键复制，复制出来是合法 JSON），每个 key 旁边一栏标型别、必填、enum、外键（`→ classes.id`）；这一栏不在 JSON 里。captain 2026-12-16：「json response 没有写出真的 json key value 格式」。
  - 范例值确定性地产生：schema 写了 `example` 就用它，否则按型别 / format / enum 产生（integer → 1、email → `user@example.com`、date-time → 固定时间、enum → 第一个值）。response 层的 `example` 覆盖字段值（例如错误码 `{ "code": "class_full", "message": … }`）。
  - schema 放 `components/schemas`，response 以 `$ref` 引用；数组显示成 `[ {…} ]`。只有描述、没有 schema 的 2xx response（204 除外）算不一致。
  - **请求要写全**（captain 2026-12-16：「GET 请求如果有 query string 也要把参数写出来」「还有 http header、签章算法等等」）：
    - 每个 operation 先显示一行范例请求（`GET /classes?from=2026-12-20&level=beginner&limit=20`，path 参数代入范例值，query 依 key 排序），再分组列出 Path / Query / Header 参数：名称、型别（含 format、enum、默认值、上限）、必填与否、说明、范例。
    - response 的 header 也列出（例如 201 的 `Location`、429 的 `Retry-After`）。
    - **认证与签章**放在 API 视图最上面一张卡：要带的 header（例如 `X-Client-Id`、`X-Timestamp`、`X-Nonce`、`X-Signature`）、签章字串的组成顺序、算法与编码（例如 hex(HMAC-SHA256(client_secret, 签章字串))）、时间窗、失败时的错误码。卡里用范例 secret 算出**真的签章值**（浏览器 WebCrypto），实作的人可以拿来对自己的程序。
    - 每个 operation 有「复制 curl」：带好签章 header 和 body 的完整请求。
    - 写法：OpenAPI 的 `parameters`（in: path/query/header）、response `headers`、`components/securitySchemes`，签章细节放在扩充字段 `x-signature`（`algorithm`、`encoding`、`window-seconds`、`headers`、`string-to-sign` 列表、`errors`）。
    - path 里的 `{id}` 必须有对应的 path 参数，否则算不一致。
- **跨视图联动**：hover 一个 API operation，sequence 里调用它的消息、ER 里它读写的表一起高亮（关联靠 5.5 的检查结果）。
- 文件监听：`design.md` 一存档，当前视图一秒内重画，滚动位置与选中元素保留。

### 5.4 圈选、评论、套用（内圈）

- 按 `C` 进入评论模式：点一个元素，或拖出一块区域（区域内的元素都算 target）；输入框可打字，也可以用系统听写或 Here 口述。
- 评论列在右侧面板，可编辑、删除；也能在原文视图直接改字（小改不必叫 agent）。
- 「套用评论」一键（`⇧A`）：把未处理的评论交给使用者设定的 agent CLI（例如 `claude -p`、`codex exec`），用 skill `/design-apply`：
  - 只改评论 target 所在的区块和相关正文；为了保持一致而连带修改的其他区块，必须在回覆里列出。
  - 做不到或有疑问的评论不改，回写成一条「agent 的问题」挂在原处。
- 套用中页面显示进度；完成后自动重画，**差异高亮**：新增绿、修改黄、删除以虚线残影显示几秒再淡出；右侧列出本轮改了什么，可逐条撤销或整轮撤销。
- 目标速度：渲染 < 1 秒；一轮套用（几条评论）以 agent 速度为准，目标 < 30 秒，期间可以继续看、继续圈（新评论排进下一轮）。

### 5.5 一致性检查（确定性，不用 LLM）

每次重画都跑，结果直接标在图上（红点 + 一句话）：
- sequence 里调用的 API（`POST /orders`）必须在 OpenAPI 里存在，method 与 path 一致。
- OpenAPI 里引用的资料实体，若写了 `x-table`，对应的表必须在 ER 里存在。
- 用户操作流程里引用的画面动作若写了 `api:` 标注，对应 operation 必须存在。
- ER 的关系两端字段都存在、型别一致。
- OpenAPI schema 写了 `x-table` 时，它的每个字段都要在那张表里存在（例如 `Booking.email` ↔ `bookings.email`）；不一致标在引用这个 schema 的 response 上。
- 解析失败（Mermaid / DBML / YAML 写坏）时：保留上一版渲染、标出错误行，不白屏。

### 5.6 对话（Agent 面板，像 open-slide）

captain 2026-12-16：「要像 open slide 一样有对话框」。open-slide 的 Agent 面板：按 `A` 打开，在浏览器里驱动本机的 Claude Code / Codex，当前页和选中的元素会跟着每则消息送出。Specfit 照做：

- 按 `A` 或顶栏「Agent」打开右侧「对话」分页（和「评论」「本轮改动」并列，默认打开）。`⇧A` 改为套用评论。
- **选中即上下文**：不在评论模式时，点一下图上的元素就选中它（虚线框），输入框上方显示成可移除的 chip；当前视图也一起送出。所以「这里加逾时重试」就够了。
- **一则消息，一轮**：和套用评论走同一条路（§5.4、§5.9）——agent 只改工作副本，Specfit 验证后写回、存快照、版本 +1，图立刻重画并标差异。
  - agent 没改工作副本：就是回答，不产生新版本（问「这支 API 牵动哪些地方？」「摘要一下」）。
  - agent 改了：回复列出改了什么（含为保持一致而连带的）、新版本号和「撤销」；点任一项跳到那个视图并闪一下。
  - 不知道要改哪里：agent 反问，不猜，不改。
  - 回复里提到的元素 id 能对应到设计稿时，变成可点的链接。
- **进行中**：画布上方显示「Claude Code 正在修改 · design.md」并加外框，对话里逐行显示 agent 的步骤；同一时间只跑一轮（对话或套用评论二选一），其间仍可看图、圈评论（排进下一轮）。
- **对话就是操作纪录**：每轮套用评论也记进对话（「套用 3 则评论」→ 结果）。纪录存 `design/<name>/.chat/<id>.jsonl`，只在本机，不进 `design.md`、导出或 handoff。「新对话」开新纪录，设计不变。
- **可以选模型**（captain 2026-12-16：「可以选模型」）：对话面板顶上的「✳ Claude Code · Opus ▾」打开选单（captain 2026-12-16：「现在都用 opus 但要可以选模型」——默认 Opus，可改），列出 agent 和它的模型（Claude Code：Opus / Sonnet / Haiku；Codex：它自己的默认）。选择存进 `design/<name>/specfit.json`，对话和套用评论都用它；每轮回复标出用的是哪个模型。只写模型名和用途（「最快，适合小改和问答」），不写价格或 token。
- **多轮**：每则消息的 prompt 带上同一段对话最近 6 轮，不依赖某个 CLI 的 resume 功能，换 agent 也能用。
- 速度：一轮改动和套用评论一样（实测中位数约 30 秒，见 `docs/measurements/2026-12-16-apply-speed.md`）；问答只读，目标 < 15 秒。

### 5.7 视觉

- 一次一个焦点：中间是当前视图，右侧是对话 / 评论 / 本轮改动，顶部一行状态（版本、未处理评论、不一致数）。
- 颜色只表达状态：有评论（蓝点）、新增（绿）、修改（黄）、不一致（红）、来自现有 code（灰底）。
- 动画只用于差异出现（淡入、残影淡出），不做无限循环。

### 5.8 导出

`specfit export` 或页面按钮，输出到 `design/export/`：
- `design.md`（含结构化区块、去掉评论标记的干净版，另可选保留评论版）
- `openapi.yaml`、`schema.dbml`、每张图的 `.svg` / `.png`
- 一份自包含的互动 HTML（五个视图都在，离线可开）
- 一份适合贴进 Confluence 的 HTML（inline style、图片内嵌为 PNG），以及给只想看差异的人的「本次改动摘要」Markdown
- **派工 prompt（`handoff.md`）**：设计确定后交给其他 agent（Claude Code、Codex……）或 Crew Studio 派工的一份自包含 prompt，页面上一键复制。内容：
  - 要做什么、为什么（取自设计稿开头）与范围外的事；
  - 设计本体：干净版正文，加上 OpenAPI、DBML、sequence、用户流程区块原文（agent 照这些实作，不必看图）；
  - 验收条件：由设计稿确定性地列出——每个 API operation 要存在且 request/response 合乎 schema、每张表与关系要有对应 migration、每条 sequence 的步骤要有对应实作、每个用户流程节点要能走通；
  - 已知限制与仍未解决的评论（若还有，标明「设计未完全确定」）；
  - 设计稿路径（`design/<name>/`）与版本号，agent 在同一个 repo 里可以直接读原文；
  - **增量模式**：之前导出过 handoff 时，可选只导出「自上次 handoff 以来的改动」，prompt 只描述差异与受影响的验收条件，供已经开工的实作跟上；
  - 不含任何工具专属指令：同一份 prompt 贴进任何 agent 或 Studio 的派工框都能用；Studio 之后可以直接读 `handoff.md` 当作派工内容。

### 5.9 Agent 与 skills

- 设定档 `design/specfit.json`：agent 指令（`claude -p` / `codex exec` / 自订）、模型（`model`，加在指令上，例如 Claude 的 `--model sonnet`、Codex 的 `-m <model>`；可选模型列表 `models` 可自订）、语言。agent 以只能写 `design/` 的权限调用（例如 Claude 的 acceptEdits 加限定目录、Codex 的 workspace-write 指向 `design/`），不跑 shell。
- 随包附带 skills：`/design-import`、`/design-apply`。可安装到 Claude Code / Codex 的 skills 目录，也可以直接在 agent 里手动调用（和 open-slide 一样，页面只是其中一个入口）。
- 工具从不保存凭证；agent 没登录时显示该 CLI 的登录指令，由 captain 自己执行。

### 5.12 情境走查

captain 2026-12-16：「1，2 可以」。挑一个情境按播放，看设计在真实资料下走不走得通，边看边圈。

- 情境写在设计稿里，一个新的区块种类 ```` ```scenario id=last-seat ````（YAML）：名称、初始资料（各表的几笔 row）、步骤。每一步指向 sequence 里的一则讯息（`step: m4`），可带 request / response 范例与资料变化（insert / update / delete 哪张表哪一笔），遇到 `alt` 时写明走哪个分支。
- 播放：sequence 视图一步一步亮起（目前这步高亮，走过的变淡，没走到的分支变灰）；旁边面板同步显示这一步的 request、response，以及资料表在这一步之后的样子（变动的格子标出来）。可以上一步 / 下一步 / 自动播放。
- 确定性检查（不用 LLM）：request / response 对照 OpenAPI 的 schema，资料变化对照 DBML 的栏位、型别与 enum；对不上的标红「!」，跟一致性检查同一套呈现。情境指向不存在的讯息、或没写走哪个分支，也标红。
- 圈评论照常：情境的每一步、资料表的每一格都可以按 `C` 圈起来留评论；agent 套用时可以改情境本身，也可以改它暴露出问题的设计区块。
- 情境的来源：captain 手写，或留一则评论请 agent 起草（例如「加一个两个人同时抢最后一个名额的情境」），agent 照套用流程把 scenario 区块写进设计稿。
- v1 只做依序执行的步骤；「两个人同时」用步骤上的 `actor: A / B` 标示交错顺序，不做真的并行模拟。
- handoff：每个情境变成一条验收条件（「情境『最后一个名额』走得通：…」），附上它的步骤与资料，可以直接当测试案例。

### 5.10 与 Crew Studio 的关系（之后，不在 v1）

- Crew Studio：Mission 的素材可以是一个 `design/` 文件夹，点开就是 Specfit 页面；设计确定后，由 Studio 派工写 code、跑 AI review 与 baton（问到懂），review 中发现的设计问题再回到 Specfit 以评论形式处理。Specfit 本身不知道 Studio 或 baton。

## 6. 第一个测试案例（我的提议）

用 Crew Studio 自己的下一阶段设计（例如「每个 Mission 有自己的 Firstmate」）跑一遍：导入 → 圈改到对 → 导出；之后交给 Studio 做外圈。
理由：新功能盖在已有 code 上，导入时「从 code 反推」与「新设计」两种元素都测得到；captain 最熟；不碰公司内容。公司 Confluence PRD 由 captain 私下在本机试，不进任何 repo。

## 6.5 设计者的决定（builder check 后补上，captain 可推翻）

- **多份设计稿**：一个 repo 可以有多份，`design/<name>/design.md`（每个 feature 一份，各自的 `.history/`、`export/`、`specfit.json` 继承上层设定）。设计稿留作 living doc，不归档。CLI 用 `specfit <name>`。
- **稳定元素 ID**：评论与差异都靠显式 ID。Mermaid 用 `%% @id verify-stock` 行注解、DBML 用表名/字段名（本身就稳定）、OpenAPI 用 `operationId`（缺了由工具补）、正文段落用标题路径加 `<!-- @id … -->`。agent 新增元素必须给 ID、不得改动既有 ID。导出的干净版（5.8）去掉所有 `@id` 注解，所以贴回 Confluence 没有杂讯。
- **撤销**：v1 只做整轮撤销（恢复快照）与「撤销到任一版本」；右侧仍按评论列出本轮改动，方便判断要不要整轮撤。逐条撤销留到之后。
- **外部反馈进来的入口**：任何文字反馈（例如 Studio 外圈的 review 结果）可以贴进页面或用 `specfit comment --from <file>` 导入，逐条变成未挂载的评论，captain 再拖到对应元素上。

## 7. 留给 builder 决定

技术栈（我的建议：Bun + TypeScript 本地 server，页面用轻量 React；Mermaid、DBML 渲染器、YAML parser 锁定版本）、
DBML → SVG 与 OpenAPI 精简视图的具体库或自写、差异高亮的实现、文件监听方式、快照保留数量、包名与 CLI 名称。

## 8. 待定

- ~~工具正式名称~~：已定 Specfit；npm 包名与域名待 captain 自行注册。
- 是否开源、放哪个 GitHub 帐号下。
