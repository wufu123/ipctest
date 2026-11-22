# rda — 从零学习远程桌面开发

一个用于**学习远程桌面原理**的逐步实现项目。不是 RustDesk 的 fork，而是从协议、采集、编码、传输、输入注入一层层自己写。

当前进度：**M2 — 增量更新（脏矩形 + 多矩形 + Tight/JPEG）**。

## 已实现（M1 + M2）

- RFB 3.8 握手（兼容 3.7；3.3 做了最小兼容）
- 安全类型 `None`（仅用于本机/局域网学习，**不要暴露到公网**）
- `Raw` 编码，32bpp / 16bpp 真彩色
- `Tight` 编码的 JPEG filter（客户端声明编码 7 时启用，质量可用 `--jpeg-quality` 调整）
- 32×32 分块脏检测、多矩形 `FramebufferUpdate`、0 矩形空更新
- 首帧与非增量请求使用无损 Raw，增量变化使用 JPEG
- 屏幕采集：
  - `synthetic`：无需显示器，生成动画测试画面
  - `screen`：Qt `QScreen::grabWindow`（X11 / Xvfb）
- 输入事件解析：Pointer / Key / ClientCutText
- 输入注入：
  - `x11`：XTest（真实注入到 X11 桌面）
  - `log`：只记录，适合无头测试
- 双传输：原生 TCP（5900）+ WebSocket（6080），可被标准 VNC 客户端或自研 Web 客户端连接
- Web 客户端：Canvas + 原生 WebSocket + 手写 RFB 协议解析

## 目录结构

```
CMakeLists.txt                  构建入口
docs/DEVELOPMENT_PLAN.md        详细开发计划（调研、架构、M0-M8、学习点）
include/rda/                    公共头文件
  capture/ScreenSource.h        采集抽象
  input/InputInjector.h         注入抽象
  rfb/RfbTypes.h                RFB 基础类型与像素格式
  rfb/DirtyTracker.h            分块脏检测与矩形合并
  rfb/RfbServer.h               监听器与采集定时器
  rfb/RfbSession.h              单连接协议状态机
src/
  main.cpp                      CLI 与装配
  capture/                      合成源 / Qt 抓屏源
  input/                        日志注入 / X11 XTest 注入
  rfb/                          RFB 服务端实现（含脏检测）
client-web/                     浏览器主控端（无构建步骤）
tools/                          协议与输入冒烟测试
build/                          构建产物（已 gitignore）
```

## 依赖（Ubuntu / Debian）

```bash
sudo apt-get update
sudo apt-get install -y cmake ninja-build g++ \
  qt6-base-dev qt6-base-dev-tools libqt6websockets6-dev \
  libxtst-dev
# 可选：无头验证
sudo apt-get install -y xvfb x11-utils xdotool
```

## 构建

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build
```

## 运行

### 1. 合成画面（无需显示器，推荐先跑这个）

```bash
./build/rda --source synthetic --size 1280x720 --port 5900 --ws-port 6080 --jpeg-quality 75
```

### 2. 真实屏幕（X11）

```bash
./build/rda --source screen --port 5900 --ws-port 6080 --inject x11
```

无头验证可以用 Xvfb：

```bash
Xvfb :98 -screen 0 800x600x24 &
DISPLAY=:98 ./build/rda --source screen --port 5900 --ws-port 6080 --inject x11
```

> Wayland 需要使用 `xdg-desktop-portal` + PipeWire，当前 M1 未实现，见计划 M2/M3。

### 3. 连接

**浏览器（推荐）**

```bash
python3 -m http.server 8000 -d client-web
# 打开 http://127.0.0.1:8000，点击“连接”
```

**标准 VNC 客户端**

```bash
vncviewer 127.0.0.1:5900
```

也可以接 noVNC（需要 websockify 把 5900 转成 WebSocket）。

> 部分 Linux 环境自带的 VNC 服务已占用 5900；端口冲突时用 `--port 15900 --ws-port 16080`。

## 自测

```bash
# TCP：握手 + 一帧 Raw
python3 tools/rfb_smoke_test.py 5900

# WebSocket：同样的协议走 WS
node tools/ws_smoke_test.mjs ws://127.0.0.1:6080

# 增量带宽：完整一帧 vs 40 次增量更新（含 Tight/JPEG 校验）
python3 tools/dirty_smoke_test.py 5900 40

# 输入注入：发送指针/按键，并检查一帧像素
python3 tools/input_probe.py 5900 400 300

# 验证 X11 注入是否真的移动了鼠标
DISPLAY=:98 xdotool getmouselocation
```

## 已验收

| 项目 | 结果 |
|---|---|
| CMake 构建 | 通过（Qt 6.4.2 / GCC 13） |
| RFB 3.8 握手 | 通过（TCP + WebSocket） |
| ServerInit / PixelFormat | 1280×720、32bpp、shifts 16/8/0 |
| Raw 帧传输 | 通过，单矩形 1280×720 |
| 增量更新（M2） | 40 次请求平均 **8.7 KB/帧**，全帧 3.69 MB，降至 **0.24%** |
| Tight/JPEG | 通过；Pillow 解码每块 JPEG，尺寸与矩形一致 |
| 多矩形更新 | 通过，单帧最多 11 个矩形 |
| Web 客户端逻辑 | 通过（Raw 首帧 + 348 个 JPEG 增量，Pointer/Key 编码正确） |
| 合成源 | 通过 |
| X11 抓屏 | 通过，800×600 捕获到 `#3366cc` |
| XTest 注入 | 通过，`xdotool` 读到 `400,300` |
| 真实浏览器渲染 | 页面可加载；沙箱内跨端口 WebSocket 受限，本机部署可用 |

## 已知限制

- `CopyRect` 尚未实现，滚动/拖窗仍按脏矩形发送（M2 剩余项）。
- 增量 JPEG 是有损的；纯文字桌面可用 `--jpeg-quality 85+`，或等待 ZRLE。
- 仅 `None` 安全类型，**没有加密和认证**；M7 前不要用于公网。
- 浏览器端 Raw 解码仅支持 32bpp Little-Endian（x86/ARM 常见平台）。
- Wayland 抓屏未实现；macOS / Windows 采集未实现。
- 某些远程沙箱的浏览器与工作负载不在同一网络命名空间，浏览器可能连不上 `127.0.0.1:<ws-port>`；这不影响本机真实部署。

## 下一步

按 [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md) 推进：

1. **M2 剩余**：CopyRect 滚动检测、ZRLE、自适应质量
2. **M3**：H.264 + WebCodecs
3. **M4**：输入映射完善、剪贴板、多显示器
4. **M5-M7**：UDP/QUIC、STUN/ICE/中继、TLS 与端到端加密

## 学习建议

每完成一个里程碑，先别急着写下一层，试着回答计划文档第 11 节的“学习检查点”。能用自己的话解释清楚，再继续。
