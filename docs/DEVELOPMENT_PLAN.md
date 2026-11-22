# 远程桌面工具开发计划（TeamViewer 类）

> 目标：从零实现一个可学习、可验证、可逐步演进的远程桌面系统。
> 技术路线：**C++20 + Qt6（被控端 Agent） + Web 浏览器（主控端） + 自研 RFB/视频传输层**。
> 第一个里程碑：**兼容标准 VNC/RFB 协议的服务端**，用 noVNC / TigerVNC 直接连接验证。

---

## 1. 项目目标与边界

### 1.1 最终目标
- 被控端：Windows / Linux 桌面程序，支持屏幕采集、硬件编码、输入注入、剪贴板、文件传输、音频。
- 主控端：浏览器打开即用（Canvas + WebCodecs + WebSocket），后续可扩展原生客户端。
- 连接：ID + 一次性密码/配对码；优先 P2P 直连，失败自动走中继。
- 安全：传输加密、端到端加密、设备指纹、2FA、权限确认。

### 1.2 学习优先原则
每个里程碑必须满足：
1. 有**可运行的端到端 Demo**；
2. 有**可量化的验收指标**（延迟、带宽、CPU、帧率）；
3. 有**可对照的成熟实现**（RustDesk / TigerVNC / noVNC / Sunshine）；
4. 能用自己的话解释该阶段协议与算法。

---

## 2. 开源项目调研

| 项目 | 语言/技术 | 许可证 | 核心架构 | 学习点 |
|---|---|---|---|---|
| **RustDesk** | Rust + Flutter，protobuf over TCP/KCP/WebRTC | AGPL-3.0 | hbbs 信令、hbbr 中继、UDP/TCP 打洞、`scrap` 采集、`enigo` 注入、NaCl E2E | 整体架构、打洞与中继、多进程/IPC、安全握手 |
| **Apache Guacamole** | Java Web + C `guacd` | Apache-2.0 | 无客户端网关，guacd 将 RDP/VNC/SSH 转为 WebSocket 协议 | 浏览器网关、协议转接、连接池 |
| **MeshCentral** | Node.js Agent + Web | Apache-2.0 | 设备注册、Agent 管理、Intel AMT | 设备管理、运维面板、Agent 生命周期 |
| **Sunshine + Moonlight** | C++，GameStream 协议 | GPL-3.0 | NVENC/AMF/QSV/VAAPI 硬编，帧调度与抗抖动 | 低延迟编码、码率控制、帧 pacing |
| **Selkies** | Python/C + GStreamer | Apache-2.0 | Linux X11/Wayland → WebSocket/WebRTC，H.264/VP9 | Wayland 采集、GStreamer 管线、Web 传输 |
| **noVNC** | JavaScript，RFB over WebSocket | MPL-2.0 | 浏览器 VNC 客户端，Canvas 渲染 | RFB 协议、像素格式、浏览器解码 |
| **TigerVNC** | C++，RFB | GPL-2.0 | 成熟 VNC 服务端/客户端，ZRLE/Hextile | 编码算法、协议实现、跨平台采集 |
| **xrdp / FreeRDP** | C，RDP | Apache-2.0 | Linux RDP 服务端 / RDP 客户端库 | RDP 通道模型、位图编解码、虚拟通道 |

### 2.1 关键结论
1. **RustDesk 是最佳架构教材，但不是最佳 fork 对象**：代码量约 20 万行，直接改会被工程细节淹没；许可为 AGPL-3.0，商用需谨慎。
2. **RFB 是最适合入门的协议**：文本+二进制混合、消息类型少、有 RFC 6143、能被 noVNC/TigerVNC 立即验证。
3. **RDP 不适合作为第一个协议**：通道多、编解码复杂、与 Windows 会话管理强绑定。可在后期通过 FreeRDP 做“协议网关”。
4. **性能瓶颈通常不在协议，而在采集与编码**：先做脏矩形与增量更新，再上 H.264/硬编。
5. **NAT 穿透是产品分水岭**：直连失败必须有中继兜底，否则只能同局域网使用。

### 2.2 参考链接
- RustDesk：<https://github.com/rustdesk/rustdesk>
- RFB 协议：<https://datatracker.ietf.org/doc/rfc6143/>
- noVNC：<https://github.com/novnc/noVNC>
- TigerVNC：<https://github.com/TigerVNC/tigervnc>
- Sunshine：<https://github.com/LizardByte/Sunshine>
- Selkies：<https://github.com/selkies-project/selkies>
- Guacamole：<https://guacamole.apache.org/>
- xrdp：<https://github.com/neutrinolabs/xrdp>
- FreeRDP：<https://github.com/FreeRDP/FreeRDP>
- Windows 桌面复制 API：<https://learn.microsoft.com/windows/win32/direct3ddxgi/desktop-dup-api>
- XDG ScreenCast Portal：<https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html>

---

## 3. 总体架构

```
┌────────────────────────── 被控端 Agent (C++/Qt) ──────────────────────────┐
│                                                                          │
│  ScreenSource ──► DirtyTracker ──► Encoder ──► SessionSender ──┐          │
│   (QScreen/X11/     (分块哈希)      (Raw/JPEG/     (帧队列、     │          │
│    DXGI/PipeWire)                   H.264)         拥塞控制)     │          │
│                                                                 │          │
│  InputInjector ◄── SessionReceiver ◄── Transport ◄──────────────┘          │
│  (XTest/SendInput)   (Key/Pointer/     (TCP/WebSocket/UDP)                │
│                       Clipboard)                                          │
└──────────────────────────────────────────────────────────────────────────┘
                                   │
                      ┌────────────┴────────────┐
                      │  信令 / 中继服务器        │
                      │  rendezvous + relay      │
                      │  (后续里程碑)             │
                      └────────────┬────────────┘
                                   │
┌────────────────────────── 主控端 (浏览器) ────────────────────────────────┐
│  WebSocket/WebRTC ──► RFB/Video Parser ──► Canvas / VideoDecoder          │
│  Input Capture ──► Pointer/Key/Clipboard 编码 ──► 发送                     │
└──────────────────────────────────────────────────────────────────────────┘
```

### 3.1 模块划分（计划）
| 模块 | 职责 | 首期实现 |
|---|---|---|
| `capture` | 获取屏幕像素 | Qt `QScreen::grabWindow` + 合成测试源 |
| `dirty` | 找出变化区域 | 16×16/64×64 分块哈希 |
| `codec` | 像素压缩 | Raw；后续 JPEG/ZRLE/H.264 |
| `rfb` | RFB 3.8 协议编解码 | 握手、Raw 矩形、输入事件 |
| `transport` | 字节流 | QTcpSocket + QWebSocket |
| `input` | 注入键鼠 | 日志注入器 + XTest |
| `agent` | 生命周期/配置/日志 | CLI 参数 |
| `web` | 主控端 UI | Canvas + WebSocket RFB 客户端 |
| `relay` | 信令与中继 | 后续里程碑 |

---

## 4. 技术选型

| 领域 | 选择 | 理由 |
|---|---|---|
| 语言 | C++20 | 贴近系统 API，便于学习采集/编码；Qt 生态成熟 |
| 框架 | Qt6 Core/Network/WebSockets/Gui | 跨平台、事件循环、Socket、图像、窗口 |
| 构建 | CMake + Ninja | 标准、跨平台 |
| 协议（首期） | RFB 3.8 | 简单、可被现成客户端验证 |
| 协议（后期） | 自研消息 + H.264/VP9 | 低带宽、低延迟 |
| 浏览器解码 | Canvas 2D → WebCodecs | 先简单后高性能 |
| 传输 | TCP → WebSocket → UDP/QUIC | 逐步引入抗丢包与低延迟 |
| 加密 | TLS 1.3 → Noise/E2E | 先链路加密，再端到端 |
| 测试 | Python/Node 协议脚本 + noVNC + Xvfb | 无需真实显示器即可 CI |

---

## 5. 分阶段开发计划

### M0：环境与骨架（当前）
**学习目标**：CMake 工程组织、Qt 事件循环、TCP 字节流与协议分帧。
**交付物**：
- 可编译的 CMake 工程；
- `--synthetic` 合成画面源；
- 能监听端口的空服务。

**验收**：`cmake --build build` 成功；`./rda --help` 正常输出。

---

### M1：RFB 3.8 兼容服务端（Raw 编码）
**学习目标**：
- RFB 握手：版本协商 → 安全类型 → ClientInit → ServerInit；
- PixelFormat 的位深、字节序、通道移位；
- 客户端消息：SetPixelFormat / SetEncodings / FramebufferUpdateRequest / KeyEvent / PointerEvent / ClientCutText；
- Raw 编码与客户端裁剪（requested region）。

**交付物**：
- TCP 5900 上可被 TigerVNC / noVNC 连接；
- 全屏 Raw 帧推送；
- 键鼠事件解析并记录，Linux 下可选 XTest 注入；
- 浏览器端最小 RFB 客户端（WebSocket 直连）。

**验收标准**：
1. TigerVNC 或 noVNC 能看到画面；
2. 画面尺寸/颜色正确；
3. 鼠标移动/点击/键盘事件在日志中正确解析；
4. 连续运行 10 分钟无崩溃、无内存增长异常。

**关键知识点**：
- RFB 是大端字节序；像素数据按客户端 PixelFormat 输出；
- 3.8 与 3.3 的握手差异；
- 一个 FramebufferUpdate 可包含多个矩形；
- 请求区域可能小于全屏，需要裁剪。

---

### M2：增量更新与压缩
**学习目标**：脏矩形、CopyRect、RLE/ZRLE、JPEG 分块、带宽自适应。
**交付物**：
- [x] 分块脏检测（32×32 tile，逐行 memcmp），只发送变化块；
- [x] JPEG（Tight 编码的 JPEG filter，质量可调）；
- [x] 一个 FramebufferUpdate 携带多个矩形（含 0 矩形心跳）；
- [x] 客户端带宽统计与帧率显示；
- [ ] CopyRect 处理窗口拖动/滚动（下一步）。

**验收**：静态桌面带宽下降 >90%；滚动网页时 CPU 与带宽可观测；延迟 <100ms（局域网）。
**M2 实测**：合成源静止背景 + 移动圆点，增量平均 8.7 KB/帧，全帧 3.69 MB，降至 **0.24%**。

---

### M3：视频编码与 WebCodecs
**学习目标**：I/P 帧、GOP、码率控制、关键帧请求、WebCodecs 解码。
**交付物**：
- H.264（openh264 软编，后续 NVENC/VAAPI/QSV 硬编）；
- 浏览器 `VideoDecoder` + Canvas 渲染；
- 丢帧/关键帧恢复策略。

**验收**：1080p@30fps 局域网端到端延迟 <80ms；带宽 <8Mbps；CPU 占用可接受。

---

### M4：输入、剪贴板、多显示器
**学习目标**：输入坐标系映射、修饰键状态、剪贴板方向与格式、显示器枚举。
**交付物**：
- Windows `SendInput` / Linux XTest / uinput；
- 双向剪贴板（文本，后续图片/文件）；
- 多显示器选择与虚拟桌面拼接；
- 远程光标形状（可选）。

**验收**：在 Xvfb 与真实桌面均可完成点击、拖拽、快捷键；剪贴板双向同步。

---

### M5：传输层与弱网优化
**学习目标**：TCP 队头阻塞、UDP、KCP/QUIC、拥塞控制、抖动缓冲。
**交付物**：
- TCP + WebSocket 双栈；
- UDP 媒体通道（视频/音频）与可靠控制通道；
- 简易拥塞控制（丢包/延迟反馈调节码率）。

**验收**：5% 丢包下画面可恢复；延迟与带宽曲线可观测。

---

### M6：NAT 穿透与中继
**学习目标**：STUN/TURN/ICE、NAT 类型、UDP 打洞、中继回退。
**交付物**：
- 信令服务器（设备注册、ID、在线状态）；
- STUN 客户端获取公网映射；
- 双方打洞；失败自动中继；
- 连接诊断（直连/中继、RTT、丢包）。

**验收**：跨 NAT 两台机器可连接；关闭打洞后自动走中继。

---

### M7：安全与权限
**学习目标**：VncAuth(DES) 的教训、TLS 1.3、端到端加密、配对码、2FA。
**交付物**：
- 临时密码 + 永久密码；
- TLS 证书指纹校验；
- 会话级 E2E 加密（X25519 + AEAD）；
- 被控端确认弹窗、黑名单、权限开关。

**验收**：错误密码限速；中间人无法解密；未授权无法注入输入。

---

### M8：产品化
**交付物**：系统服务/托盘、开机自启、文件传输、音频、会话录制、日志与崩溃上报、安装包、自动更新。
**验收**：安装即用；断线重连；升级不丢配置。

---

## 6. RFB 3.8 协议速查（M1 实现依据）

### 6.1 握手
```
S→C: "RFB 003.008\n"                 12 bytes
C→S: "RFB 003.008\n"                 12 bytes
S→C: [1] [1]                         安全类型数量=1, 类型=None(1)
C→S: [1]                             选择 None
S→C: [0,0,0,0]                       SecurityResult OK
C→S: [0]                             ClientInit shared-flag
S→C: width(2) height(2) pixel-format(16) name-len(4) name
```

PixelFormat（16 字节）：
| 字段 | 大小 | 典型值（32bpp true color） |
|---|---|---|
| bits-per-pixel | 1 | 32 |
| depth | 1 | 24 |
| big-endian-flag | 1 | 0 |
| true-color-flag | 1 | 1 |
| red-max | 2 | 255 |
| green-max | 2 | 255 |
| blue-max | 2 | 255 |
| red-shift | 1 | 16 |
| green-shift | 1 | 8 |
| blue-shift | 1 | 0 |
| padding | 3 | 0 |

### 6.2 客户端 → 服务端
| 类型 | 名称 | 负载 |
|---|---|---|
| 0 | SetPixelFormat | 3 padding + 16 bytes |
| 2 | SetEncodings | 1 padding + count(2) + encodings(4×N) |
| 3 | FramebufferUpdateRequest | incremental(1) + x,y,w,h(2×4) |
| 4 | KeyEvent | down(1) + 2 padding + key(4) |
| 5 | PointerEvent | button-mask(1) + x,y(2×2) |
| 6 | ClientCutText | 3 padding + len(4) + text |

### 6.3 服务端 → 客户端
| 类型 | 名称 | 负载 |
|---|---|---|
| 0 | FramebufferUpdate | 1 padding + rect-count(2) + rects |
| 2 | Bell | 无 |
| 3 | ServerCutText | 3 padding + len(4) + text |

矩形：`x(2) y(2) w(2) h(2) encoding(4) data`；Raw encoding = 0。

### 6.4 首期简化
- 只接受 32bpp true color；其他格式拒绝或转换。
- 只实现 Raw；忽略 SetEncodings 中的其他编码。
- 非增量请求返回全屏；增量请求也先返回全屏（M2 再优化）。
- 安全类型只提供 None（M7 再加强），仅用于本机/局域网学习。

---

## 7. 深入知识点清单（边做边学）

### 7.1 屏幕采集
- **Windows**：DXGI Desktop Duplication（Win8+，GPU 纹理，支持脏矩形）→ Windows Graphics Capture（Win10 1903+，窗口/显示器，权限模型更现代）。
- **Linux X11**：XShmGetImage（共享内存，避免拷贝）、XDamage 扩展（变化通知）、Composite。
- **Linux Wayland**：`xdg-desktop-portal` ScreenCast + PipeWire（零拷贝 DMA-BUF），需要用户授权。
- **macOS**：ScreenCaptureKit（macOS 12.3+）、CGDisplayStream（旧）。
- **Qt 抽象**：`QScreen::grabWindow` 简单但慢，适合 M1；后续替换为平台实现。

### 7.2 像素与颜色
- RGB/BGR 通道顺序、stride/pitch、像素对齐；
- 颜色空间：sRGB、YUV420、BT.601/709；
- 缩放算法：最近邻、双线性、Lanczos；
- 高分屏 DPI 与逻辑/物理坐标。

### 7.3 压缩与编码
- 无损：RLE、ZRLE、Hextile、CopyRect；
- 有损：JPEG 分块、WebP；
- 视频：H.264（低延迟、硬解普及）、VP8/VP9（WebRTC）、AV1（更高压缩、编码成本高）；
- 关键概念：GOP、I/P/B 帧、码率控制（CBR/VBR）、关键帧请求、参考帧丢失恢复；
- 硬件编码：NVENC、AMD AMF、Intel QSV、VAAPI、VideoToolbox。

### 7.4 传输
- TCP：可靠但有队头阻塞；适合控制与文件。
- UDP：低延迟但需自建可靠性；适合视频/音频。
- KCP：以带宽换延迟的可靠 UDP；QUIC：多路复用 + 加密 + 拥塞控制。
- WebSocket：浏览器友好，本质是 TCP。
- WebRTC：ICE/DTLS/SRTP/RTP/RTCP，浏览器原生，适合最终形态。

### 7.5 NAT 穿透
- NAT 类型：Full Cone / Restricted / Port Restricted / Symmetric；
- STUN（RFC 5389）获取映射；TURN（RFC 5766）中继；ICE（RFC 8445）候选收集与连通性检查；
- UDP 打洞成功率受 NAT 类型影响，Symmetric NAT 基本必须中继；
- 中继成本与扩容：带宽是主要成本。

### 7.6 输入与系统集成
- 输入注入：Windows `SendInput`、Linux XTest/uinput、macOS CGEvent；
- 键码映射：浏览器 `KeyboardEvent.code` → USB HID/虚拟键码；
- 权限：UAC/安全桌面、Wayland 输入限制、macOS 辅助功能授权；
- 剪贴板：格式协商、方向控制、大小限制；
- 文件传输：分块、断点续传、校验、并发通道。

### 7.7 安全
- 认证：临时密码、永久密码、配对码、2FA；
- 传输：TLS 1.3、证书指纹；
- 端到端：X25519 密钥交换 + ChaCha20-Poly1305/AES-GCM；
- 防重放：nonce/序号；防中间人：指纹校验/短认证字符串；
- 最小权限：只读、仅查看、禁用剪贴板/文件。

---

## 8. 测试策略

| 层级 | 方法 | 工具 |
|---|---|---|
| 单元测试 | 协议字段编解码、像素格式转换、脏块计算 | CTest + 自写断言 |
| 协议一致性 | RFB 握手/消息序列 | Python 脚本、noVNC |
| 端到端 | 浏览器看画面、输入回传 | Xvfb + Playwright/人工 |
| 性能 | 帧率、延迟、带宽、CPU | 内置统计 + `ffmpeg`/`perf` |
| 弱网 | 丢包/延迟/带宽限制 | `tc netem` |
| 安全 | 错误密码、重放、未授权输入 | 自写攻击脚本 |

**延迟测量方法**：被控端画面叠加递增帧号/时间戳 → 主控端识别并回传接收时间 → 计算单向延迟。

---

## 9. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| Wayland 采集权限复杂 | Linux 支持受阻 | 先 X11，Wayland 走 Portal + PipeWire |
| 硬件编码碎片化 | 兼容性差 | 软编兜底，按 GPU 动态选择 |
| NAT 类型复杂 | 直连失败 | 必须有中继；先做可用再优化 |
| 浏览器解码兼容性 | Web 端黑屏 | 优先 H.264 Baseline + WebCodecs，回退 Canvas Raw |
| AGPL 许可证 | 商用限制 | 自研代码保持独立；参考不等于复制 |
| 安全漏洞 | 远程控制风险 | 默认拒绝、显式授权、最小权限、及时更新 |

---

## 10. 目录结构（当前落地）

```
/workspace
├── CMakeLists.txt
├── README.md
├── docs/
│   └── DEVELOPMENT_PLAN.md
├── include/rda/
│   ├── capture/ScreenSource.h
│   ├── input/InputInjector.h
│   ├── rfb/DirtyTracker.h
│   ├── rfb/RfbServer.h
│   ├── rfb/RfbSession.h
│   └── rfb/RfbTypes.h
├── src/
│   ├── main.cpp
│   ├── capture/QtScreenSource.cpp
│   ├── capture/SyntheticScreenSource.cpp
│   ├── input/LoggingInputInjector.cpp
│   ├── input/X11InputInjector.cpp
│   ├── rfb/DirtyTracker.cpp
│   ├── rfb/RfbServer.cpp
│   └── rfb/RfbSession.cpp
├── client-web/
│   ├── index.html
│   └── src/main.js
├── tools/
│   ├── rfb_smoke_test.py
│   ├── ws_smoke_test.mjs
│   ├── dirty_smoke_test.py
│   ├── input_probe.py
│   └── web_client_smoke.mjs
└── tests/
```

---

## 11. 学习检查点（每阶段自测）

- M1：为什么 RFB 用大端？PixelFormat 的 shift 如何影响颜色？incremental 请求的语义是什么？
- M2：脏块粒度如何影响带宽与 CPU？CopyRect 在什么场景最有效？
- M3：为什么视频编码需要关键帧？丢包后如何恢复？码率控制如何影响延迟？
- M4：浏览器键码与系统虚拟键码如何映射？多显示器坐标如何拼接？
- M5：TCP 队头阻塞为什么会影响实时视频？UDP 上如何实现可靠控制消息？
- M6：Symmetric NAT 为什么难以打洞？中继的带宽成本如何估算？
- M7：VncAuth 的 DES 方案为什么不被推荐？E2E 加密如何防止服务器偷看？
- M8：如何做到断线重连不丢会话？自动更新如何保证回滚？

---

## 12. 当前迭代（M1）任务拆分

1. CMake 工程与目录骨架。
2. `ScreenSource` 抽象：合成动画源 + Qt 抓屏源。
3. `RfbServer`：TCP 监听、RFB 3.8 握手、ClientInit/ServerInit。
4. `RfbSession`：客户端消息循环、SetPixelFormat、FramebufferUpdateRequest、Raw 矩形、Key/Pointer 事件。
5. WebSocket 双栈（可选，便于浏览器直连）。
6. 输入注入抽象：日志 + X11 XTest。
7. 浏览器最小 RFB 客户端（Canvas 渲染）。
8. 协议冒烟测试脚本 + Xvfb 端到端验证。
9. README：构建、运行、连接、故障排查。

---

## 13. M1 落地记录（已完成）

### 13.1 代码位置
- 协议状态机：[RfbSession.cpp](file:///workspace/src/rfb/RfbSession.cpp)
- 监听与采集调度：[RfbServer.cpp](file:///workspace/src/rfb/RfbServer.cpp)
- RFB 类型与像素格式：[RfbTypes.h](file:///workspace/include/rda/rfb/RfbTypes.h)
- 采集抽象：[ScreenSource.h](file:///workspace/include/rda/capture/ScreenSource.h)
- X11 注入：[X11InputInjector.cpp](file:///workspace/src/input/X11InputInjector.cpp)
- Web 客户端：[main.js](file:///workspace/client-web/src/main.js)

### 13.2 验收结果
| 测试 | 方法 | 结果 |
|---|---|---|
| TCP 握手 + Raw 帧 | `tools/rfb_smoke_test.py` | 通过，1280×720，1 个 Raw 矩形 |
| WebSocket 握手 + Raw 帧 | `tools/ws_smoke_test.mjs` | 通过，数据一致 |
| Web 客户端解码/输入 | `tools/web_client_smoke.mjs`（DOM 桩） | 通过，41 帧解码，Pointer/Key 编码正确 |
| X11 抓屏 | Xvfb + 纯色窗口 | 通过，中心像素 `#3366cc` 一致 |
| XTest 注入 | `xdotool getmouselocation` | 通过，指针移动到 `400,300` |
| 构建 | CMake + Ninja + Qt 6.4.2 | 通过，无链接错误 |

### 13.3 踩坑记录（值得回看）
1. `FramebufferUpdate` 头部是 `type(1) + padding(1) + rect-count(2)`，漏掉 padding 会导致客户端把矩形数量解析成 256。
2. `QTcpServer/QTimer` 的前向声明必须放在 `namespace rda` 外，否则会被当成 `rda::QTcpServer`。
3. Qt 的 `Q_OBJECT` 头文件需要加入 `add_executable` 源列表，AUTOMOC 才会生成 vtable。
4. `-v` 与 `QCommandLineParser::addVersionOption()` 冲突，verbose 改为长选项。
5. 沙箱自带 VNC 占用 5900，测试必须显式换端口。
6. WebSocket 是消息边界协议，但 RFB 需要字节流语义；服务端对每条二进制消息调用 `feed()`，内部按字节累积解析。

### 13.4 下一步（M2）
- 分块哈希脏检测，只发送变化区域。
- 实现 `CopyRect`，优化窗口拖动/滚动。
- 引入 JPEG 分块或 ZRLE，加入质量/带宽统计。
- 在 Web 客户端显示实际带宽与帧率（当前已有基础统计）。

---

## 14. M2 落地记录（增量更新与 Tight/JPEG 已完成，CopyRect 待做）

### 14.1 代码位置
- 脏块检测：[DirtyTracker.h](file:///workspace/include/rda/rfb/DirtyTracker.h) / [DirtyTracker.cpp](file:///workspace/src/rfb/DirtyTracker.cpp)
- 多矩形发送与 Tight 封装：[RfbSession.cpp](file:///workspace/src/rfb/RfbSession.cpp#L342-L425)
- 编码协商与 JPEG 质量：[RfbSession.cpp](file:///workspace/src/rfb/RfbSession.cpp#L204-L227)
- 服务端装配：[RfbServer.cpp](file:///workspace/src/rfb/RfbServer.cpp)
- Web 端 Tight/JPEG 解码：[main.js](file:///workspace/client-web/src/main.js#L330-L386)
- 带宽测试：[dirty_smoke_test.py](file:///workspace/tools/dirty_smoke_test.py)

### 14.2 脏矩形算法（本阶段实现）
1. 把请求区域切成 32×32 的 tile，逐行 `memcmp` 与上一帧比较；任何字节不同即视为脏块。
2. 脏块数超过总块数 50% 时直接发送整块区域，避免“几百个小矩形”的头部开销。
3. 否则贪心合并：先向右扩展连续脏块，再向下扩展“整行都脏”的块，得到一个尽可能大的矩形。
4. 没有脏块时发送 `rect-count = 0` 的 FramebufferUpdate。这是合法消息，客户端仍需继续请求下一帧。
5. `previous_ = frame` 利用 `QImage` 的隐式共享：只要不修改旧帧，就不会复制 3.6 MB 像素。

### 14.3 编码策略
| 场景 | 编码 | 原因 |
|---|---|---|
| 首帧 / `incremental=0` | Raw | 给客户端一个无损基准，便于校验颜色 |
| 增量矩形 ≥ 32×32 且客户端声明 Tight + JPEG 质量 | Tight + JPEG | 有损但带宽极低，适合照片/渐变/滚动内容 |
| 增量小矩形或客户端只声明 Raw | Raw | JPEG 对小图头部开销大，且文字容易振铃 |

- 客户端通过 `SetEncodings` 声明 `7`（Tight）启用 JPEG；`-32..-23` 是 Tight 的 JPEG 质量伪编码，服务端映射为 20..95。
- 服务端也支持 `--jpeg-quality 10..95` 指定默认质量。

### 14.4 Tight/JPEG 的字节布局（容易写错）
一条 Tight JPEG 矩形在 12 字节矩形头之后是：
```
control(1) = 0x90        // 高半字节 9 = JPEG filter，低半字节 0 = 不复位 zlib 流
length(1..3)             // 7 位一组、低字节在前，最高位=1 表示还有下一字节
jpeg-data(length)
```
noVNC 的解码方式是 `control >> 4` 后与 `0x09` 比较，因此服务端应发 `0x90`（低半字节是流复位标志）。长度不是固定 3 字节大端，而是 1–3 字节的 compact length。

### 14.5 验收结果
| 测试 | 结果 |
|---|---|
| `python3 tools/dirty_smoke_test.py 15910 40` | 通过；全帧 3,686,416 B，增量平均 8,711 B，最大 11 个矩形，**0.24%** |
| Tight JPEG 真实性 | Python Pillow 解码每块 JPEG，尺寸与矩形一致 |
| `node tools/web_client_smoke.mjs` | 通过；1 个 Raw 首帧 + 348 个 JPEG 增量，Pointer/Key 正常 |
| `rfb_smoke_test.py` / `ws_smoke_test.mjs` | 仍通过（Raw-only 客户端不受影响） |

### 14.6 本阶段踩坑
1. 最初的合成源每帧改变整个渐变背景 → 所有 tile 都脏 → 自动退化为整屏 JPEG。把背景改为静态后，才真正验证到“多矩形 + 小增量”。
2. JPEG 首帧不适合做基准：文字边缘会振铃，且客户端无法无损校验像素。因此首帧强制 Raw。
3. `QImage::save(..., "JPEG")` 依赖 Qt 的 `libqjpeg` 插件；沙箱里已存在，如果精简系统缺少插件，`save()` 会返回 false，代码会自动回退 Raw。
4. 0 矩形更新不是错误；如果客户端把它当成“没收到帧”而不继续请求，画面就会停住。
5. Tight 的 JPEG 路径不使用 zlib，所以客户端只需实现 JPEG filter；但 control 字节的低 4 位仍要按规范解析/忽略。

### 14.7 下一步
- `CopyRect`：对相邻两帧做行哈希，寻找 ±N 像素的垂直位移；只对“逐行完全一致”的最长连续区间发 CopyRect，其余条带仍发脏矩形，保证不丢像素。
- `ZRLE`：64×64 tile + zlib，适合文字/线框桌面；需要客户端流式 inflate。
- 自适应质量：根据客户端上报的带宽/队列长度动态调整 JPEG 质量与帧率。
