# MonoKit-Console

![Go](https://img.shields.io/badge/Go-1.27.4-00ADD8?style=flat-square&logo=go&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black)
![Three.js](https://img.shields.io/badge/Three.js-0.170-000000?style=flat-square&logo=threedotjs&logoColor=white)
![Version](https://img.shields.io/badge/Version-1.0.0-blue?style=flat-square)
![License](https://img.shields.io/badge/License-GPL--3.0-green?style=flat-square)

MonoKit 舞台灯光与 MonoPyro 舞台烟火一体化桌面控制台，基于 Go（[MyGo](https://github.com/nya-owo/mygo)）与 React + TypeScript + Three.js 构建。提供实时控台、GPU 实例化批处理三维场馆预览、灯光 + 烟火时间轴预编译演出编排，以及内置 Streamable HTTP MCP 自动化服务。

> 注：本仓库为独立桌面应用程序；游戏内控台模组 `MonoKit-Console`（NeoForge）位于 `MonoKit` 仓库。

## 核心功能

### 实时控台（灯光与 MonoPyro 烟火）
- **灯光控台**：
  - 支持 `profile`（聚光灯）、`laser`（激光）、`q7`（Q7 方灯）、`line`（Line 条灯）与 `follow`（跟随灯）。
  - 光学与色彩控制：开关与渐变开关、亮度调节、手动拾色以及 HSV 色相渐变（渐变速度、相位、饱和度、明度）。
  - 亮度模式与动态效果：常亮、呼吸（周期）、流动（正向 / 反向 / 扩散 / 汇聚，速度 / 亮段长度 / 暗段间隔）及频闪 / 按住频闪。
  - 运动与激光参数：静止、左右扫、上下扫、转圈，可调水平角（Pan）、俯仰角（Tilt）、扩散角、长度、摆幅、摆速、转速与归中；激光支持光束数、扇角、扇面旋转、线宽与分束 / 光幕切换。
  - 群控与编排辅助：玩家跟随绑定与解除、安装位置（地面 / 墙面 / 吊顶）与槽位设置、错峰延迟、轮播群控、灯具编组（Group）以及场景快照保存与加载；配备虚拟滚动灯具列表（`VirtualizedFixtureList`），流畅管理大规模舞台设备。
- **MonoPyro 烟火控台**：
  - 服务端启用 MonoPyro 桥接后自动可用，支持喷火、三头喷火、冷火花、喷烟、烟花与彩带 6 类设备。
  - 提供参数调校（安装方式与喷射方向自动锁定防误触）、单次点放与按住持续喷射、设备重命名与分组、未绑定旧设备查看，以及向在线玩家发放烟火绑定器。
  - 六列通道操作台：按类型执行发射、持续喷射 / 连续发射、正向 / 反向 / 扩散 / 汇聚流动、循环开关、单列停止与紧急全部停止，并支持调节流动速度、轮间隔与烟花连发间隔。

### 3D 舞台视口与独立监视窗
- **GPU 实例化批处理渲染**：基于 Three.js 与 `fixtureBatch` 批处理管线渲染 `/mkc` 导出的 Minecraft 体素场馆、桁架与灯具像素模型，支持光束体素遮挡计算。
- **MonoPyro 3D 模型与实时 VFX 预览**：加载 6 类烟火设备像素模型，显示点位标记并实时预览喷射 VFX 特效；支持在 3D 视口内直接点选或加选灯具与烟火设备。
- **视图、场馆映射与独立监视窗**：支持**原版贴图**与**调光暗模**切换、光束显隐、视角预设（重置 / 正面 / 俯视 / 左侧 / 右侧）、场馆与多舞台自动关联映射；支持弹出独立 3D 监视窗（`/?mode=preview`），主窗与监视窗双向实时同步灯具及烟火选区、当前场馆、绑定舞台与渲染模式。

### 预编译演出时间轴
- **多轨道混合编排**：支持**快照轨、灯具轨与 MonoPyro 烟火轨**，可插入场景快照、参数过渡切片、关键帧（线性 / 缓入 / 缓出 / 缓入缓出 / 阶跃切换）以及烟火单次点放 / 持续喷射片段。
- **配乐与节拍踩点**：支持导入 `.mp3` / `.wav` / `.ogg` / `.flac` / `.m4a` 配乐音频，支持自动节拍检测、手动打点、节拍倍率切换（每拍 / 每 2 拍 / 每 4 拍）及按节拍对齐或拆分切片。
- **自动保存与帧合并回放**：编辑操作自动依次保存至本地 `shows/` 目录；内置预编译器与带帧合并（Frame Coalescing）的播放调度器，支持**离线预演**与**实机同步**切换。
- **上传与服务端播放**：连接 MonoKit 插件并选好舞台后，将编译后的灯光、场景快照与烟火事件分片上传至服务器（配乐留在桌面端）。服务端按 tick 独立播放，关闭桌面端后演出继续运行，可暂停、停止、跳转与前后微调，也可在游戏内按 **G** 或 `/mk show` 控制。
- **工程导入与导出**：本地工程保存为 `.mkproj.json` / `.mkshow.json`；导出 `.mkpack` 时自动精简工程 JSON 并将 `.wav` / `.flac` 无损配乐转码为 MP3（立体声 `192 kbps` / 单声道 `128 kbps`）以减小包体，并支持直接拖拽 `.mkpack` / `.json` 文件到窗口导入。

### 界面与交互设计
- 采用 **Optic Black** 仪表盘风格（详见 [DESIGN.md](DESIGN.md)），深色为默认并支持骨白浅色主题。
- 参数区使用标尺滑块（`RulerSlider`）与圆环开关（`RingToggle`），支持等宽数字读数、键盘快捷操作与减少动效选项。

### 网络连接与场馆热加载
- **WebSocket 控制通道**：表单默认地址 `ws://127.0.0.1:25580/ws`（连接 MonoKit 插件默认端口 `2500` 时填入服务端 `websocket.public-url` 即可），启用 `permessage-deflate` 压缩，支持访问密钥（Token）鉴权、断线重连、心跳保活与请求速率控制。
- **UDP 实时状态流**：支持基于 HMAC-SHA256 校验与时钟平滑同步的 UDP 状态帧协议（兼容 v1 与扩展帧格式），支持即时快照拉取，UDP 不可用时自动回退至 WebSocket 通道。
- **场馆目录监控**：自动监听 `scenes/` 目录中新导出的场馆描述 `.json` 与贴图图集（`.atlas.png`），提取舞台 ID / 名称映射并即时提示载入。

### 内置 MCP 服务（Streamable HTTP）
- 随桌面端自动启动（默认 `http://127.0.0.1:25581/mcp`），仅绑定本机回环地址（`127.0.0.1`），支持可选 Bearer Token 鉴权与「连接与场馆」页一键复制客户端配置。
- **工具清单**：
  - **实时灯光**：`console_get_status`、`console_connect`、`console_disconnect`、`console_list_fixtures`、`console_patch_fixtures`、`console_blackout`、`console_hold_strobe`、`console_manage_fixture`、`console_controller`、`console_scene`、`console_stage`
  - **MonoPyro 烟火**：`pyro_list`、`pyro_patch`、`pyro_fire`、`pyro_hold`、`pyro_perform`、`pyro_timing`、`pyro_give_binder`
  - **预编译演出**：`show_list_projects`（支持按 `stageId` 过滤）、`show_get_project`、`show_create_project`、`show_save_project`、`show_delete_project`、`show_edit_tracks`、`show_edit_clips`、`show_add_pyro_clip`、`show_edit_markers`、`show_compile`、`show_evaluate_at`、`show_playback`
  - **3D 场馆**：`venue_list`、`venue_get_fixtures`
- **MCP 资源**：`monokit://status`、`monokit://snapshot`、`monokit://shows`、`monokit://shows/{id}`、`monokit://venues`、`monokit://venues/{name}`、`monokit://reference/schema`

## 项目结构

```text
monokit-console/
├── main.go                    # 程序入口，嵌入 frontend/dist 并启动桌面应用
├── mygo.json                  # MyGo 桌面打包配置（应用信息、图标、前端构建命令）
├── DESIGN.md                  # Optic Black 桌面控台视觉与文案规范
├── go.mod / go.sum            # Go 模块依赖（已将 mygo 替换为 github.com/nya-owo/mygo）
├── rsrc_windows_amd64.syso    # Windows 资源文件
├── resources/                 # 应用图标资源
├── .github/workflows/ci.yml   # Windows / Linux / macOS 跨平台构建与测试 CI
├── internal/
│   ├── app/                   # 应用初始化、IPC 绑定服务、MCP 服务封装与 .mkpack 媒体转码导出
│   ├── mcp/                   # 内置 Streamable HTTP MCP 服务端（灯光 / 烟火 / 演出 / 场馆工具与资源）
│   ├── protocol/              # WebSocket 客户端、UDP 协议编解码、状态同步与单元测试
│   ├── scenes/                # 导出场馆存储、舞台关联元数据与目录监听
│   └── show/                  # 演出工程存储、预编译器、烟火编排、帧合并调度器与服务端打包
└── frontend/
    ├── index.html             # 前端页面入口
    ├── package.json           # 前端依赖（React 18、Three.js、Vite、TypeScript）
    ├── public/                # 静态资源、光学配置及灯具/桁架/monopyro/ 模型资源
    └── src/
        ├── bridge/            # Go 服务 IPC 调用与事件订阅封装
        ├── copy/              # 界面文案配置
        ├── theme/             # Optic Black 主题令牌
        ├── engine/            # Three.js 批处理渲染（fixtureBatch）、舞台映射（projectStage）、烟火模型/标记/VFX、体素遮挡、节拍检测
        ├── types/             # TypeScript 类型定义
        └── ui/                # 灯光控台、烟火控台、预编译演出、连接与场馆、虚拟列表、标尺控件与 3D 视口组件
```

## 构建、测试与运行

### 环境要求
- [Go](https://go.dev/dl/) `1.27.4` 或更高版本
- [Node.js](https://nodejs.org/)（CI 使用 Node `24`）与 `npm`
- 系统 WebView 运行时（Windows: WebView2；macOS: WKWebView；Linux: WebKitGTK）

### 构建步骤

1. 安装前端依赖并构建前端产物（`main.go` 通过 `//go:embed all:frontend/dist` 嵌入）：

```bash
cd frontend
npm ci       # 或 npm install
npm run build
cd ..
```

2. 运行 Go 静态检查与单元测试：

```bash
go vet ./...
go test ./...
```

3. 构建桌面端可执行文件（与 `.github/workflows/ci.yml` 对齐）：

```bash
# Windows (amd64)
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath \
  -ldflags "-H=windowsgui -s -w -X github.com/egoist/mygo.production=1 -X github.com/egoist/mygo.packageName=MonoKit-Console -X github.com/egoist/mygo.packageVersion=1.0.0 -X github.com/egoist/mygo.packageIdentifier=dev.cloudfl4re.monokit.console" \
  -o dist/MonoKit-Console-windows-amd64.exe .

# Linux (amd64)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath \
  -ldflags "-s -w -X github.com/egoist/mygo.production=1 -X github.com/egoist/mygo.packageName=MonoKit-Console -X github.com/egoist/mygo.packageVersion=1.0.0 -X github.com/egoist/mygo.packageIdentifier=dev.cloudfl4re.monokit.console" \
  -o dist/MonoKit-Console-linux-amd64 .

# macOS (arm64)
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath \
  -ldflags "-s -w -X github.com/egoist/mygo.production=1 -X github.com/egoist/mygo.packageName=MonoKit-Console -X github.com/egoist/mygo.packageVersion=1.0.0 -X github.com/egoist/mygo.packageIdentifier=dev.cloudfl4re.monokit.console" \
  -o dist/MonoKit-Console-darwin-arm64 .
```

### 运行时目录

程序启动后会在可执行文件同级目录（使用 `go run` 时为当前工作目录）自动初始化以下目录：
- `config/console-settings.json`：WebSocket / UDP 连接配置与访问密钥
- `config/mcp-settings.json`：内置 MCP 服务端口、自启动与 Bearer Token 配置
- `scenes/`：导出的场馆描述 `.json` 与 `.atlas.png` 贴图图集
- `shows/`：演出工程（`.mkproj.json`）、预编译演出（`.mkshow.json`）及配乐媒体文件（`shows/media/`）

## 开源协议

本项目基于 [GNU General Public License v3.0](LICENSE) 开源。
