# M2 增量更新与压缩：实现详解

> 对应里程碑：**M2 — 脏矩形 + 多矩形 + Tight/JPEG**。
> 本文按“功能 → 函数 → 关键语句 → 机制”的密度讲解，并给出完整交互图，便于对照源码学习。

---

## 0. 在项目中的位置

M1 已经能在每次请求时发送一整张 Raw 帧（3.69 MB / 1280×720）。M2 的目标是：**只发送变化的部分，并对变化部分用 JPEG 压缩**。它不改 M1 的握手、采集、输入注入，只在“抓帧 → 编码 → 发送”这一段插入两层优化：

1. **脏矩形**：和上一帧比，哪些 32×32 tile 变了；
2. **Tight/JPEG**：对足够大的脏矩形用 JPEG 编码，而不是原始像素。

涉及的源码：

| 角色 | 文件 | 关键函数 |
|---|---|---|
| 脏检测 | [DirtyTracker.cpp](file:///workspace/src/rfb/DirtyTracker.cpp) | `changedRects` / `tileChanged` |
| 协议会话 | [RfbSession.cpp](file:///workspace/src/rfb/RfbSession.cpp) | `feed` → `process` → `processRunning`、`offerFrame`、`sendFrame`、`encodeTightJpeg` |
| 抓帧调度 | [RfbServer.cpp](file:///workspace/src/rfb/RfbServer.cpp) | `tick` |
| Web 解码 | [main.js](file:///workspace/client-web/src/main.js) | `runLoop`、`drawRaw`、`drawTightJpeg`、`requestFrame` |

---

## 1. 功能详细介绍

### 1.1 一帧数据的完整生命周期（端到端调用链）

这是理解 M2 的核心调用链。每一步都标明输入 / 输出 / 副作用。

**① 客户端声明能力**
- 入口：[main.js `connect()`](file:///workspace/client-web/src/main.js#L298-L320)
- 动作：`SetPixelFormat`（请求 32bpp 小端）+ `SetEncodings` 发送 `[0, 7, -27]`
  - `0` = Raw，`7` = Tight，`-27` = JPEG 质量等级 5（Tight 约定 `-32..-23` 为质量伪编码）
- 副作用：无，纯声明。

**② 服务端记录编码能力**
- 入口：[RfbSession::processRunning() case 2](file:///workspace/src/rfb/RfbSession.cpp#L207-L231)
- 输入：`SetEncodings` 报文中的 `count` 个 4 字节编码
- 处理：遍历编码列表
  - 遇到 `7` → `tightEnabled_ = true`
  - 遇到 `-32..-23` → `jpegEnabled_ = true`，并把 `jpegQuality_` 映射到 `20..95`
- 副作用：写入会话成员 `tightEnabled_`、`jpegEnabled_`、`jpegQuality_`，影响后续每帧的编码选择。

**③ 客户端请求一帧**
- 入口：[main.js `requestFrame(incremental)`](file:///workspace/client-web/src/main.js) 发出 10 字节 `FramebufferUpdateRequest`
- 服务端入口：[RfbSession::processRunning() case 3](file:///workspace/src/rfb/RfbSession.cpp#L233-L247)
- 输入：`incremental`、`x/y/w/h`
- 输出 / 副作用：
  - `requestRect_ = 请求区域 ∩ 屏幕大小`
  - `requestIncremental_ = (incremental != 0)`
  - `pending_ = true`（标记“有一个待发送请求”，否则定时器不会抓帧）

**④ 定时器抓帧（按需，省 CPU）**
- 入口：[RfbServer::tick()](file:///workspace/src/rfb/RfbServer.cpp#L66-L82)，由 `QTimer` 按 `1000/fps` ms 触发
- 动作：
  1. `findChildren<RfbSession*>()` 拿到所有会话；
  2. `std::any_of(... hasPendingRequest())` —— **没有任何会话在等帧就直接 return**，不抓屏；
  3. `source_->grab()` 抓一帧（只抓一次，所有会话共享）；
  4. 对每个 `pending_` 的会话调用 `session->offerFrame(frame)`。
- 关键点：`pending_` 把“抓屏”变成按需的——客户端不请求时服务端空转不消耗 CPU。

**⑤ 会话编码并发送**
- 入口：[RfbSession::offerFrame()](file:///workspace/src/rfb/RfbSession.cpp#L338-L344) → 清 `pending_` → 调 `sendFrame()`
- `sendFrame()` 主体在 [RfbSession.cpp#L374-L430](file:///workspace/src/rfb/RfbSession.cpp#L374-L430)，见 1.2–1.4。

**⑥ 客户端解码渲染并请求下一帧**
- 入口：[main.js `runLoop()`](file:///workspace/client-web/src/main.js#L360-L386)
- 读到 `FramebufferUpdate` → 按矩形数循环 → 每个矩形按 `encoding` 分支（0 走 `drawRaw`，7 走 `drawTightJpeg`）→ `frameCounter++` → 立即 `requestFrame(true)`（增量）形成闭环。

### 1.2 脏矩形检测（DirtyTracker）

核心函数：[DirtyTracker::changedRects()](file:///workspace/src/rfb/DirtyTracker.cpp#L32-L123)

输入：`frame`（当前帧）、`region`（客户端请求的区域）、`forceFull`（是否强制全量）。
输出：`QVector<QRect>`，需要重传的矩形列表（可能为空）。
副作用：把 `frame` 存进成员 `previous_`，供下一帧比较。

分四步：

**(1) 边界与强制全量判断**
```cpp
const QRect area = region.intersected(frame.rect());
const bool sizeChanged = previous_.size() != frame.size() || previous_.format() != frame.format();
if (forceFull || previous_.isNull() || sizeChanged) {
    previous_ = frame;
    return {area};
}
```
- `forceFull`：非增量请求或首帧 → 直接返回整个区域，跳过比较；
- 尺寸 / 格式变化 → 旧缓存失效，必须全量。

**(2) 逐 tile 比较（精确到像素）**
```cpp
for (每个 tile) {
    const QRect tile(x0, y0, width, height);
    if (tileChanged(frame, tile)) changed[...] = 1;
}
```
- `tileChanged` 在 [L20-L30](file:///workspace/src/rfb/DirtyTracker.cpp#L20-L30)：对 tile 的每一行取 `current.constScanLine(y) + x*4` 和 `previous_` 同行做 `memcmp`，任一行不同即脏。
- 为什么逐行而不是整块 `memcmp`？`QImage` 行之间可能有填充字节（`bytesPerLine() != width*4`），逐行比较才正确。

**(3) 退化与空更新**
```cpp
if (changedCount == 0) return {};                 // 没变化 → 0 矩形更新
if (changedCount * 2 >= columns * rows) return {area};  // ≥50% 变 → 退化为整块
```
- 0 矩形是合法的 `FramebufferUpdate`，客户端收到后仍会继续请求下一帧（这是协议心跳）；
- 变化面积太大时，几百个小矩形的 12 字节头部开销反而不划算，直接发整块。

**(4) 贪心合并相邻脏块**
- 找到第一个未访问的脏 tile；
- 向右扩展到连续脏块的尽头（`right`）；
- 向下扩展：只有下一行在 `[tx, right]` 区间**整行都脏**才合并（`bottom`）；
- 把覆盖的 tile 标记已访问，生成一个 `QRect`。
- 这种“先横后纵”的合并对 UI 变化（一块高亮、一段文字）能得到稳定的大矩形。

**关键机制：零拷贝缓存。** `previous_ = frame` 是 `QImage` 的隐式共享（Copy-On-Write）。只要不写入 `frame`，就不会真的复制 3.6 MB 像素——`previous_` 和 `frame` 共享同一块像素数据。这让“保存上一帧”几乎免费。

### 1.3 多矩形 FramebufferUpdate 装配

在 [RfbSession::sendFrame()](file:///workspace/src/rfb/RfbSession.cpp#L398-L421)：

```cpp
QByteArray msg;
msg.append('\0');      // type = 0 (FramebufferUpdate)
msg.append('\0');      // padding
appendU16(msg, rects.size());   // 矩形个数

for (const QRect& rect : rects) {
    // 选编码 → 得到 payload + encoding
    appendU16(msg, rect.x/y/w/h);   // 8 字节位置尺寸
    appendU32(msg, encoding);       // 4 字节编码号
    msg.append(payload);            // 编码数据
}
writer_(msg);
```

RFB 协议允许一个 update 携带 0..N 个矩形，每个矩形独立编码。这正是脏矩形能落地的协议基础——一次抓帧可以发出“左上一小块 Raw + 中间一段 JPEG + 右下角 JPEG”。

### 1.4 Tight/JPEG 编码协商与封装

**为什么首帧不用 JPEG？** 见 [L392-L396](file:///workspace/src/rfb/RfbSession.cpp#L390-L396)：
```cpp
const bool forceFull = !requestIncremental_ || !dirty_.hasPrevious();
const bool allowJpeg = tightEnabled_ && jpegEnabled_ && !forceFull;
```
首帧 / 非增量请求强制走 Raw，给客户端一个**无损基准**：文字边缘不振铃，客户端也能校验像素。之后的增量变化才允许 JPEG。

**选编码决策**（[L404-L413](file:///workspace/src/rfb/RfbSession.cpp#L404-L413)）：
```cpp
if (allowJpeg && rect.width() * rect.height() >= 32 * 32) {
    payload = encodeTightJpeg(image, rect);
    if (!payload.isEmpty()) encoding = 7;   // Tight
}
if (encoding == 0)
    payload = encodePixels(image, rect, pixelFormat_);  // Raw 兜底
```
- 小矩形（< 32×32）JPEG 头部开销占比大且文字易糊，用 Raw；
- `encodeTightJpeg` 失败（如缺少 Qt JPEG 插件）自动回退 Raw，保证连通性。

**Tight JPEG 的字节布局**（[encodeTightJpeg](file:///workspace/src/rfb/RfbSession.cpp#L346-L372)）：
```cpp
out.append(char(0x90));          // control: 高半字节 9 = JPEG filter, 低半字节 0 = 不复位 zlib
do {                              // compact length: 7 位/字节，低字节在前，最高位=1 表示续接
    quint8 byte = remaining & 0x7f;
    remaining >>= 7;
    if (remaining) byte |= 0x80;
    out.append(char(byte));
} while (remaining);
out.append(jpeg);
```
- `QImage::copy(rect)` 裁出子图 → `QBuffer` → `sub.save(&buffer, "JPEG", quality)` 得到 JPEG 字节；
- `0x90` 是 Tight 规范里“JPEG 过滤器”的控制字节（参考 noVNC 解码：`control >> 4 == 0x09`）；
- 长度不是固定 3 字节大端，而是 1–3 字节的变长编码，这点很容易写错。

### 1.5 Web 客户端解码与渲染

- **Raw**：[`drawRaw`](file:///workspace/client-web/src/main.js) 把 `0x00RRGGBB` 转成 `ImageData` 的 `0xAABBGGRR`，`putImageData` 画到 canvas。
- **Tight/JPEG**：[`drawTightJpeg`](file:///workspace/client-web/src/main.js#L330-L358)
  - 读 control 字节，`filterId = control >> 4`；
  - `filterId == 8` → 纯色填充（fill）；`== 9` → JPEG；
  - 读 compact length → 读 JPEG 数据 → `createImageBitmap(blob)` → `ctx.drawImage(bitmap, x, y, w, h)`（浏览器硬件解码 + 自动缩放）。
- **闭环**：`runLoop` 处理完一个 update 后 `requestFrame(true)`，形成“请求 → 渲染 → 请求”的流式拉取。

### 1.6 编码选择策略汇总

| 场景 | forceFull | allowJpeg | 实际编码 | 原因 |
|---|---|---|---|---|
| 首帧 / `incremental=0` | true | false | Raw | 无损基准 |
| 增量、矩形 ≥32×32、客户端支持 | false | true | Tight/JPEG | 带宽极低 |
| 增量、小矩形 | false | true | Raw | JPEG 头部开销大 |
| 客户端只声明 Raw | — | false | Raw | 回退保证兼容 |
| 全区域 ≥50% 变化 | false | true（但只 1 个大矩形） | Tight/JPEG 整块 | 避免矩形头部风暴 |
| 无变化 | false | — | 0 矩形 update | 心跳 |

---

## 2. 需要掌握的知识

### 2.1 RFB 协议帧格式
- 客户端消息类型：`0` SetPixelFormat、`2` SetEncodings、`3` FramebufferUpdateRequest、`4` KeyEvent、`5` PointerEvent、`6` ClientCutText。
- 服务端消息：`0` FramebufferUpdate、`2` Bell、`3` ServerCutText。
- `FramebufferUpdate` = `type(1) + padding(1) + rectCount(2)` + N 个矩形；每个矩形 = `x/y/w/h(各2B) + encoding(4B) + 编码数据`。
- 编码号：`0` Raw、`1` CopyRect、`7` Tight、`16` ZRLE；负数是伪编码（如 `-32..-23` 表示 JPEG 质量等级，`-223` DesktopSize）。

### 2.2 QImage 内存模型
- `Format_RGB32` 每像素 4 字节（`0xAARRGGBB` in host order，小端机器上字节序为 `BB GG RR AA`）。
- `constScanLine(y)` 返回第 y 行首指针；行间距由 `bytesPerLine()` 决定，**可能大于 `width*4`**，所以行级操作必须逐行取指针，不能假设连续。
- **隐式共享（COW）**：`QImage` 赋值 / 拷贝只复制元数据，像素数据共享引用计数；写操作触发 detach。`previous_ = frame` 零拷贝正是利用了这点。

### 2.3 像素比较与脏检测
- `memcmp(a, b, n)` 逐字节比较，返回 0 表示相等。逐行 `memcmp` 是最朴素也最可靠的脏块判定。
- 分块（tiling）的意义：把整帧差异**定位**到若干矩形，而不是重传全帧；tile 越小定位越准，但矩形数量和比较开销越高。32×32 是当前折中。
- 退化阈值：当变化面积 ≥50% 时，“小矩形集合”的协议开销反而超过“一个大矩形”，所以退化为整块。

### 2.4 贪心矩形合并
- 连通域合并的简化版：先横向扩展连续脏块，再纵向要求“整行都脏”。
- 不需要最优，只要矩形数量少、覆盖无遗漏即可。
- 复杂度 O(tile 数)，每帧一次，可接受。

### 2.5 Tight/JPEG 字节封装
- Tight 编码每个矩形先有 1 字节 control：低 4 位是 zlib 流复位标志，高 4 位是过滤器类型（`8` fill / `9` JPEG / 其他走 zlib）。
- JPEG 数据长度用 **compact length**（1–3 字节，每字节 7 位有效位，最低位组在前，字节最高位 = 1 表示还有后续字节）。
- 这与 ZRLE / Hextile 的长度编码都不同，是 M2 最容易写错的协议细节。

### 2.6 Web 端图像解码
- `createImageBitmap(blob, {type:'image/jpeg'})`：浏览器异步硬件解码 JPEG，返回 `ImageBitmap`。
- `ctx.drawImage(bitmap, x, y, w, h)`：解码结果直接绘制并按目标矩形缩放。
- 对比 Raw 的 `putImageData`（逐像素 CPU 拷贝）：JPEG 路径把解码卸载给浏览器，CPU 更省。
- 像素字节序：服务端 Raw 发 `0x00RRGGBB` 小端，`ImageData` 需要 `0xAABBGGRR`，所以 `drawRaw` 里要做通道交换。

### 2.7 像素格式转换
- [encodePixels](file:///workspace/src/rfb/RfbSession.cpp#L15-L85) 支持 32bpp/24bpp/16bpp、大小端、任意 RGB max/shift。
- 当客户端请求的格式恰好是 32bpp 小端 shifts 16/8/0 时走 `fast32` 分支，直接 `memcpy`，是热路径优化。

---

## 3. 实现过程交互图

### 图 1：端到端时序（首帧全量 + 后续增量）

```mermaid
sequenceDiagram
    autonumber
    participant C as Web 客户端<br/>(main.js)
    participant T as TCP / WebSocket
    participant S as RfbSession
    participant D as DirtyTracker
    participant SR as ScreenSource
    participant SV as RfbServer::tick

    C->>T: SetEncodings [0, 7, -27]
    T->>S: feed() → processRunning case 2
    S->>S: tightEnabled_=true, jpegEnabled_=true
    C->>T: FramebufferUpdateRequest(incremental=0)
    T->>S: feed() → processRunning case 3
    S->>S: pending_=true, requestIncremental_=false

    loop 每 1000/fps ms
        SV->>S: hasPendingRequest()?
        S-->>SV: true
        SV->>SR: grab()
        SR-->>SV: QImage frame
        SV->>S: offerFrame(frame)
        S->>S: pending_=false
        S->>D: changedRects(frame, region, forceFull=true)
        D-->>S: [整个 region]
        S->>S: encodePixels → Raw (allowJpeg=false)
        S->>T: writer_(FramebufferUpdate: 1 rect Raw)
        T-->>C: 首帧数据
        C->>C: drawRaw → 渲染
        C->>T: FramebufferUpdateRequest(incremental=1)
        T->>S: pending_=true, requestIncremental_=true
    end

    Note over SV,D: 下一帧 tick（增量）
    SV->>D: changedRects(frame, region, forceFull=false)
    D->>D: 32×32 tile memcmp + 贪心合并
    D-->>S: [r1, r2, ...] 或 []
    S->>S: allowJpeg=true → encodeTightJpeg (大矩形) / Raw (小矩形)
    S->>T: writer_(FramebufferUpdate: 多矩形)
    T-->>C: 增量数据
    C->>C: drawTightJpeg → createImageBitmap → drawImage
```

### 图 2：服务端单帧处理流程（sendFrame）

```mermaid
flowchart TD
    A["tick(): 有会话 pending?"] -->|否| X["return（不抓屏）"]
    A -->|是| B["source_->grab() 抓一帧"]
    B --> C["session->offerFrame(frame)"]
    C --> D["sendFrame: 归一化到 RGB32 + 缩放"]
    D --> E["确定 region = requestRect_ ∩ 全屏"]
    E --> F{"forceFull?<br/>非增量 或 无上一帧"}
    F -->|是| G["changedRects 返回整个 region"]
    F -->|否| H["changedRects: tile memcmp + 合并"]
    G --> I["allowJpeg = false"]
    H --> J["allowJpeg = tight & jpeg & !forceFull"]
    I --> K["装配 msg: type+padding+rectCount"]
    J --> K
    K --> L{"遍历每个 rect"}
    L --> M{"allowJpeg 且 面积 ≥ 32×32?"}
    M -->|是| N["encodeTightJpeg"]
    M -->|否| O["encodePixels → Raw"]
    N --> P{"JPEG 编码成功?"}
    P -->|否| O
    P -->|是| Q["encoding = 7"]
    O --> R["encoding = 0"]
    Q --> S["追加 rect header(12B) + payload"]
    R --> S
    S --> L
    L -->|完成| T["writer_ 发送整包"]
    T --> U["framesSent_++ / 统计"]
```

### 图 3：DirtyTracker 算法流程

```mermaid
flowchart TD
    A["changedRects(frame, region, forceFull)"] --> B["area = region ∩ frame.rect()"]
    B --> C{"area 为空?"}
    C -->|是| Z["返回 []"]
    C -->|否| D{"forceFull 或 previous 为空<br/>或 size/format 变化?"}
    D -->|是| E["previous_ = frame<br/>返回 [area]"]
    D -->|否| F["按 32×32 划分 tile 网格"]
    F --> G["逐 tile 调 tileChanged<br/>（每行 memcmp）"]
    G --> H{"changedCount == 0?"}
    H -->|是| I["previous_ = frame<br/>返回 []（0 矩形心跳）"]
    H -->|否| J{"changedCount ≥ 50% 总 tile?"}
    J -->|是| E
    J -->|否| K["贪心合并：<br/>先向右扩展连续脏块，<br/>再向下要求整行都脏"]
    K --> L["previous_ = frame<br/>返回合并后的 rects"]
```

### 图 4：编码选择决策

```mermaid
flowchart LR
    R[一个脏矩形] --> Q1{forceFull?}
    Q1 -->|是| Raw1[Raw 全量]
    Q1 -->|否| Q2{客户端声明<br/>Tight + JPEG 质量?}
    Q2 -->|否| Raw2[Raw]
    Q2 -->|是| Q3{矩形面积 ≥ 32×32?}
    Q3 -->|否| Raw3[Raw]
    Q3 -->|是| Q4{JPEG 编码成功?}
    Q4 -->|否| Raw4[Raw 兜底]
    Q4 -->|是| JPEG[Tight/JPEG]
```

### 图 5：字节布局对照

```
服务端 → 客户端: FramebufferUpdate
┌─────────┬──────────┬──────────────────┐
│ type=0  │ padding  │ rectangleCount    │  共 4 字节
│  (1B)   │   (1B)   │    (2B 大端)      │
└─────────┴──────────┴──────────────────┘
        ┌──────────────────────────────────────────┐
        │ 矩形 1: x(2) y(2) w(2) h(2) encoding(4)  │
        ├──────────────────────────────────────────┤
        │   encoding=0 (Raw): w*h*4 原始像素       │
        │   encoding=7 (Tight/JPEG):               │
        │   ┌────────┬───────────────┬──────────┐  │
        │   │ 0x90   │ compact len   │ JPEG 数据│  │
        │   │ (1B)   │ 1-3B          │ (len B)  │  │
        │   └────────┴───────────────┴──────────┘  │
        └──────────────────────────────────────────┘
        矩形 2 ... （可含 0 个矩形 = 无变化心跳）
```

---

## 4. 关键调用链速查表

| 入口函数 | 文件:行 | 输入 | 输出 / 副作用 |
|---|---|---|---|
| `connect()` | main.js | URL | 发送 SetPixelFormat + SetEncodings，启动 runLoop |
| `requestFrame(incremental)` | main.js | bool | 发出 10B FramebufferUpdateRequest |
| `feed(data)` | RfbSession.cpp#L104 | 原始字节 | 追加到 buffer_，触发 process() |
| `processRunning() case 2` | RfbSession.cpp#L207 | SetEncodings | 设 tightEnabled_/jpegEnabled_/jpegQuality_ |
| `processRunning() case 3` | RfbSession.cpp#L233 | UpdateRequest | 设 requestRect_/requestIncremental_/pending_=true |
| `tick()` | RfbServer.cpp#L66 | — | 有 pending 才 grab()，调 offerFrame |
| `offerFrame(frame)` | RfbSession.cpp#L338 | QImage | 清 pending_，调 sendFrame |
| `sendFrame(frame)` | RfbSession.cpp#L374 | QImage | 归一化 → changedRects → 选编码 → 装配 → writer_ |
| `changedRects(...)` | DirtyTracker.cpp#L32 | frame, region, forceFull | 返回脏矩形列表，存 previous_ |
| `tileChanged(...)` | DirtyTracker.cpp#L20 | frame, tile | 逐行 memcmp 判断是否变化 |
| `encodeTightJpeg(...)` | RfbSession.cpp#L346 | image, rect | 返回 0x90 + compact len + JPEG |
| `encodePixels(...)` | RfbSession.cpp#L15 | image, rect, pf | 返回按客户端像素格式编码的 Raw 字节 |
| `runLoop()` | main.js#L360 | — | 解码 update → 渲染 → requestFrame(true) |
| `drawTightJpeg(...)` | main.js#L330 | x,y,w,h | 解 JPEG → createImageBitmap → drawImage |

---

## 5. 本阶段验收数据（来自回归测试）

| 指标 | 数值 | 来源 |
|---|---|---|
| 全帧 Raw 大小 | 3,686,416 B | `dirty_smoke_test.py` |
| 40 次增量平均 | 8,473 B/帧 | `dirty_smoke_test.py` |
| 相对全帧 | **0.23%** | 同上 |
| 单帧最多矩形数 | 11 | 同上 |
| JPEG 块可解码 | 356 块全部通过 Pillow | 同上 |
| Web 客户端 | 1 Raw 首帧 + 345 JPEG 增量，Pointer/Key 正常 | `web_client_smoke.mjs` |
