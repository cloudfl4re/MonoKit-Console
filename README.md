# MonoKit-Console

![Go](https://img.shields.io/badge/Go-1.27.4-00ADD8?style=flat-square&logo=go&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black)
![Three.js](https://img.shields.io/badge/Three.js-0.170-000000?style=flat-square&logo=threedotjs&logoColor=white)
![Version](https://img.shields.io/badge/Version-1.0.0-blue?style=flat-square)
![License](https://img.shields.io/badge/License-GPL--3.0-green?style=flat-square)

MonoKit 舞台灯光桌面控制台，基于 Go（[MyGo](https://github.com/nya-owo/mygo)）与 React + TypeScript + Three.js 构建，用于与 MonoKit 舞台灯光服务端进行实时控制通信、三维场馆预览与时间轴预编译演出编排。

## 核心功能

### 实时控台
- **多类型灯具支持**：支持 `profile`（聚光灯）、`laser`（激光）、`q7`（Q7 方灯）、`line`（Line 条灯）与 `follow`（跟随灯）。
- **光学与色彩控制**：支持开关与渐变开关、亮度调节、手动拾色以及 HSV 色相渐变（渐变速度、相位、饱和度、明度）。
- **亮度模式与动态效果**：支持常亮、呼吸（周期）、流动（正向 / 反向 / 扩散 / 汇聚，速度 / 亮段长度 / 暗段间隔）及频闪 / 按住频闪。
- **运动与激光参数**：支持静止、左右扫、上下扫、转圈，可调水平角（Pan）、俯仰角（Tilt）、扩散角、长度、摆幅、摆速、转速与归中；激光支持光束数、扇角、扇面旋转、线宽与分束 / 光幕切换。
- **群控与编排辅助**：支持玩家跟随绑定与解除、安装位置（地面 / 墙面 / 吊顶）与槽位设置、错峰延迟、轮播群控、灯具编组（Group）以及场景快照保存与加载。

### 3D 舞台视口与独立监视窗
- **体素场馆与像素模型渲染**：基于 Three.js 渲染导出的 Minecraft 场馆体素网格、桁架结构与灯具像素模型，支持光束体素遮挡计算。
- **视图与交互**：支持**原版贴图**与**调光暗模**模式切换、光束显隐切换、视角预设（重置视角、正面、俯视、左侧、右侧）以及视口内单选 / 加选灯具。
- **独立 3D 监视窗**：支持弹出独立预览窗口（`/?mode=preview`），主窗口与监视窗双向实时同步选区、当前场馆、绑定舞台及渲染模式。

### 预编译演出时间轴
- **自动保存**：新建工程会立即保存。编辑轨道、切片、关键帧、配乐、节拍或标记，以及撤销和重做时，每次操作都会依次保存到软件目录的 `shows/`。连续拖动滑块或调色盘会在松手时保存一次。顶部按钮显示保存状态，失败时可以点击重试。自动保存只更新本地工程，更新服务器演出需要手动上传。
- **上传到服务器**：连接对应的 MonoKit 插件，选好舞台，打开工程并点击「上传到服务器」。控台会编译当前灯光时间轴并通过现有连接分片上传。配乐保留在桌面端。工程更新后，停止演出并点击「更新服务器演出」覆盖同一舞台上的旧版本。
- **服务器播放**：上传后默认播放服务器保存的版本。插件负责计时和灯光输出，控台可暂停、停止、拖动进度和前后微调。关闭桌面端后灯光继续播放，游戏内按 G 打开「演出」页，或用 `/mk show list` 查找播放命令。在停止状态下可以切换回离线预演或实机同步。
- **多轨道时间轴**：支持快照轨与灯具轨编排，插入场景快照或参数过渡切片，支持关键帧及多种缓动曲线（线性、缓入、缓出、缓入缓出、阶跃切换）。
- **配乐与节拍踩点**：支持导入 `.mp3` / `.wav` / `.ogg` / `.flac` / `.m4a` 配乐音频，支持自动节拍检测、手动打点、节拍倍率切换（每拍 / 每 2 拍 / 每 4 拍）及按节拍对齐或拆分切片。
- **预编译与实机同步**：内置演出预编译器与时间轴播放调度器，支持播放、暂停、停止、进度跳转，以及**实机同步**与**离线预演**模式切换。
- **工程导入与导出**：工程默认保存为 `.mkproj.json` / `.mkshow.json`，并支持导出/导入包含工程数据与音频媒体的 `.mkpack` 压缩包（及 `.json` 工程文件）。

### 网络连接与场馆热加载
- **WebSocket 控制通道**：默认连接 `ws://127.0.0.1:25580/ws`，支持访问密钥（Token）鉴权、断线重连、心跳保活与请求速率控制。
- **UDP 实时状态流**：支持基于 HMAC-SHA256 校验与时钟平滑同步的自定义 UDP 状态帧协议（兼容 v1 与扩展帧格式），UDP 不可用时自动回退至 WebSocket 通道。
- **场馆目录监控**：自动监听 `scenes/` 目录中新导出的场馆描述 JSON 与图集（`.atlas.png`）并即时更新与提示载入。

### 内置 MCP 服务（Streamable HTTP）
- **本机 MCP 端点**：随桌面端自动启动（默认 `http://127.0.0.1:25581/mcp`），仅绑定本机回环地址（`127.0.0.1`），支持可选 Bearer Token 鉴权与「连接与场馆」页一键复制客户端配置。
- **兼容实时控台**：提供连接管理、灯具状态查询、批量实时调光（`fixture.patch`）、一键黑场、按住频闪、灯具编组/安装管理、群控（错峰延迟/轮播/重置）、服务端场景快照与舞台管理等工具。
- **兼容预编译演出与 3D 场馆**：提供导出场馆 3D 灯位查询、演出工程创建/读取/保存/删除、轨道/切片/关键帧/标记批量编辑、预编译（`.mkshow.json`）、离线时刻求值及播放控制（播放/暂停/停止/跳转/实机同步），并与桌面端界面实时同步。

## 项目结构

```text
monokit-console/
├── main.go                    # 程序入口，嵌入 frontend/dist 并启动桌面应用
├── mygo.json                  # MyGo 桌面打包配置（应用信息、图标、前端构建命令）
├── go.mod / go.sum            # Go 模块依赖配置
├── rsrc_windows_amd64.syso    # Windows 资源文件
├── resources/                 # 应用图标资源
├── internal/
│   ├── app/                   # 应用初始化、目录解析、IPC 绑定服务与事件广播
│   ├── mcp/                   # 内置 Streamable HTTP MCP 服务端（实时控台、3D 场馆、预编译演出工具与资源）
│   ├── protocol/              # WebSocket 客户端、UDP 协议编解码与状态同步
│   ├── scenes/                # 导出场馆存储与目录变更监听
│   └── show/                  # 演出工程存储、预编译器与播放调度器
└── frontend/
    ├── index.html             # 前端页面入口
    ├── package.json           # 前端依赖（React 18、Three.js、Vite、TypeScript）
    ├── public/                # 静态资源、光学配置与灯具/桁架像素模型
    └── src/
        ├── bridge/            # Go 服务 IPC 调用与事件订阅封装
        ├── copy/              # 界面文案配置
        ├── engine/            # Three.js 舞台渲染、体素构建与遮挡、效果求值、节拍检测
        ├── types/             # TypeScript 类型定义
        └── ui/                # 控台、预编译演出、连接与场馆、3D 视口等界面组件
```

## 构建与运行

### 环境要求
- [Go](https://go.dev/dl/) `1.27.4` 或更高版本
- [Node.js](https://nodejs.org/) 与 `npm`
- 系统 WebView 运行时（Windows: WebView2；macOS: WKWebView；Linux: WebKitGTK）

### 构建步骤

1. 安装前端依赖并构建前端资源（`main.go` 通过 `//go:embed all:frontend/dist` 嵌入前端产物）：

```bash
cd frontend
npm install
npm run build
cd ..
```

2. 构建桌面端可执行文件：

```bash
# 方式一：直接使用 Go 编译（Windows GUI 模式）
go build -ldflags "-H=windowsgui -s -w" -o dist/MonoKit-Console.exe .

# 方式二：使用 MyGo CLI 构建打包（依据 mygo.json 自动执行前端构建并输出至 dist/）
go run github.com/egoist/mygo/cmd/mygo@latest build
```

### 运行时目录

程序启动后会在可执行文件同级目录（使用 `go run` 时为当前工作目录）自动初始化以下目录：
- `config/console-settings.json`：WebSocket / UDP 连接配置与访问密钥
- `config/mcp-settings.json`：内置 MCP 服务端口、自启动与 Bearer Token 配置
- `scenes/`：导出的场馆描述 `.json` 与 `.atlas.png` 贴图图集
- `shows/`：演出工程（`.mkproj.json`）、预编译演出（`.mkshow.json`）及配乐媒体文件（`shows/media/`）

## 开源协议

本项目基于 [GNU General Public License v3.0](LICENSE) 开源。
