# 更新记录

## 0.9.0 — 2026-12-26

本版增加 Linux 运行支持与完整首次启动引导，并补充双平台 release 构建。

### Linux 支持

- 新增 Linux 运行环境管理：dwproton 安装、Wine prefix 初始化、游戏启动与运行日志。
- 新增「安装引导」步骤：检查 dwproton、Wine prefix 与 DLL、游戏目录和游戏主程序，支持重新检查、修改游戏目录和一键安装/修复运行环境。
- 启动设置支持 dwproton 版本、已有目录、prefix 路径、分辨率、全屏、额外参数及 MangoHud / GameMode / Gamescope 选项。
- 首次读取官方启动器管理的完整游戏目录即可识别版本、服务器与画质档位；`ww sync` 仍可用于强制校验。

### 首次启动引导与壁纸

- 首次向导覆盖后端 ww-manager、游戏目录、Linux 运行环境和壁纸主题，可从设置中重新打开。
- 壁纸步骤支持选择官方壁纸、下载官方壁纸包、选择本地目录或单张图片，并支持自定义轮播。
- 修复固定模式选择壁纸后不生效、旧图覆盖 `fixedKey` 的问题。

### 构建

- CI 增加 Linux（deb / AppImage）与 Windows（NSIS）release 产物构建和 artifact 上传。

### 已知问题（发布后注明）

- CI 构建的 `.deb` 控制信息里 `Package` 字段为中文产品名「鸣潮启动台」，不符合 Debian 包名规则（只允许小写 ASCII 字母、数字与 `+ - .`），可能被 `dpkg` 拒绝安装。v0.9.0 Release 因此暂未上传 `.deb`，Linux 用户请先使用 AppImage；修复包名并重新构建验证后再补发。
- 首次向导在 Windows（以及 Linux 上选择新游戏目录）时会跳过 Linux 运行环境步骤，但壁纸步骤的序号仍固定显示为 4，看起来会从 2 直接跳到 4；只是显示编号问题，向导流程与“上一步/下一步”仍正常。将在下一补丁版本修正。

## 0.8.0 — 2026-12-24

本版整合朋友 **timetetng** 的 PR #1（8 个提交）：新增首次运行向导与后端自动安装/更新、游戏本体下载与画质档位切换、官方壁纸包和自定义本地背景，并让带进度条的长任务都可以取消。`ww-manager` 的核心后端仍由 timetetng 独立开发维护，本项目负责桌面界面、编排、桥接与体验整合。

### 首次运行、后端安装与更新

- 首次运行向导：检测到没有 ww-manager 后端或没有可用的游戏目录时，启动后弹出「初始化启动台」。
  - 一键安装 ww-manager：下载官方 uv 发布包到 `%LOCALAPPDATA%\WwLauncher\backend\uv`，再用 `uv tool install ww-manager --python 3.13` 把 ww-manager、托管 Python 3.13 和其它依赖装进启动器自己的 `backend` 目录（`tools/`、`bin/`、`python/`、`cache/`），并自动写入 `WwExe=`。
  - 选择游戏目录：调用 Windows 文件夹选择框，自动识别 `Wuthering Waves.exe`（也支持选外层目录），校验后写入 `GameDir=` / `GameExe=`；已有的空目录可作为稍后下载游戏的目标。
- 后端面板：右上角「已连接 ww-manager」改为可点按钮，打开后查看当前/最新版本与安装来源，可手动「检查更新」、更新到新版，或用 GitHub 按钮打开上游仓库；有新版本时角标带红点。
- 后端版本更新：启动或打开面板时通过已安装的 ww-manager Python 查询 PyPI 最新版本；有新版时走 `uv tool upgrade ww-manager`（启动器自己安装的副本使用托管 uv 与目录；本机已有的 uv tool 安装使用本机 uv；其余安装方式仍提示按上游说明手动更新）。
- `config.ini` 写入统一为保留原有注释、BOM 和换行的 `save_launcher_values`。
- 新增 Tauri 命令：`backend_info`、`backend_install`、`backend_update`、`pick_game_dir`、`set_game_dir`。

### 游戏本体、画质档位与更新入口

- 游戏本体下载：未检测到游戏本体（目录为空或没有 `Wuthering Waves.exe`）时，主界面启动按钮变为「下载游戏」，选择服务器与画质档位后执行 `ww download <server> <tier>`；下载完成后把实际找到的游戏目录与可执行文件写回配置。
- 画质档位切换：左栏「当前在航」的档位变成按钮，点开读取 `ww resource` 菜单数据，列出 SD/HD/UHD 的状态（当前/已安装/未安装）、版本与占用大小，选择后执行 `ww resource <tier>`。
- 预下载/更新入口移到主界面启动按钮左侧，点开是小菜单（后台预下载 / 立即下载 / 稍后提醒），不再占用左栏提醒面板。
- 新增 Tauri 命令：`tier_status`、`run_tier_switch`、`run_game_download`；`system_action` 支持打开 `github` 上的上游仓库。

### 壁纸与背景

- 官方壁纸包进入界面：左下壁纸胶囊新增入口，把 23 张官方壁纸按内置清单逐张下载到 `%LOCALAPPDATA%\WwLauncher\wallpapers`，逐个校验字节数与 SHA-256，带进度，下载完成即可用于轮播，也可一键删除。官方壁纸只在用户本机按需下载，不随安装包或源码分发。
- 自定义本地背景：可选一个目录（只读取第一层的 jpg / jpeg / png / webp / gif / bmp）或单张图片；图片原位引用、不复制也不修改原文件，按当前图片提取配色并应用到界面。
- 轮播节奏可调：支持按间隔轮播、每次打开随机（之后不自动切换）、固定当前（手动翻页后记住新的这张）；间隔可设为 1 秒到 24 小时，设置保存在 `%LOCALAPPDATA%\WwLauncher\background.json`。
- 新增 Tauri 命令：`wallpaper_status`、`wallpaper_fetch`、`wallpaper_remove`、`background_status`、`pick_background_dir`、`pick_background_file`、`clear_custom_background`、`set_background_source`、`set_background_rotation`、`set_fixed_background`、`custom_background_theme`。

### 进度、取消与修复

- 所有带进度条的任务现在都可取消：游戏本体下载、画质档位切换、增量更新/预下载/应用、校验修复、继续下载、ww-manager 安装/更新、官方壁纸包拉取；后端面板、首次向导和进度卡片都提供取消入口。
- 可恢复任务的取消会保留已下载进度，下次可继续；取消「应用增量更新」不会回滚已改写的部分文件，界面会提示稍后重新应用或运行一次校验修复。取消正在安装/更新的后端可能留下未完成的缓存或目录，再次操作会继续使用或重新准备后端。
- 修复画质档位切换与游戏本体下载没有进度、无法取消的问题；修复壁纸拉取完成后界面仍停在「正在拉取」的问题。
- 加固取消与任务互斥：官方壁纸包拉取也使用同一把任务锁，不能与 ww-manager 的下载/更新等任务同时运行；取消入口会同时通知两类任务，避免共用子进程记录时互相干扰。
- 文档与声明：更新后端安装指南、README 与第三方声明，补充 `image`、`sha2` 两个直接依赖和按需下载的 uv / 托管 Python 的许可边界。
- 素材与许可：保留朋友 PR #1 在标题栏使用的官方《鸣潮 / WUTHERING WAVES》字标图片 `src/assets/brand/wuthering-waves-logo.png`（304×199 PNG，6.9 KB，不是本项目自绘）。README、ASSET_POLICY 与第三方声明已写明：该官方字标不属于 MIT，著作权与商标权归库洛游戏及相应权利人，仅用于指代所启动的游戏，本项目是非官方社区作品；公开的 `win64.exe` / `win64.zip` 会包含这张标题栏字标，官方壁纸仍只在用户本机按需下载、不随源码或安装包分发。若权利人提出要求，可直接移除该图片与标题栏引用。

## 上线后文档补充 — 2026-12-23

- 新增 [新用户后端安装与连接指南](docs/BACKEND-SETUP.md)：明确公开 exe 不含 `ww-manager` 后端与 Python 环境，列出上游安装命令、默认 `ww.exe` / `python.exe` 路径、`%LOCALAPPDATA%\WwLauncher\config.ini` 示例和只读排查步骤。
- README 顶部与真实功能要求处增加显著说明，避免用户误以为只下载 exe 就自动连接后端。只补文档，不改变 v0.7.0 程序与已发布附件。

## 0.7.0 — 2026-12-22（功能基线） / 2026-12-23（开源整理）

### 致谢与分工

- 核心后端 [`ww-manager`](https://github.com/timetetng/wutheringwaves-cli-manager) 由本项目作者的朋友 **timetetng** 独立开发并维护，采用 MIT；本项目提供桌面界面、编排、桥接与体验整合，后端业务能力归属上游。

### 开源版新增

- 建立独立的干净 Git 仓库，只纳入可公开再分发的原创源码与文档，原个人工作目录、实测记录、exe 和桌面程序保持不变。
- 新增三张原创抽象背景「夜潮 / 翠潮 / 余晖」，带独立配色和轮换；代码生成全新品牌图标与 favicon，代替原先的 Q 版角色头像。
- 可选脚本 `scripts/fetch_wallpapers.py`：按官方公开地址下载壁纸到本机、校验大小和 SHA-256，生成本地配色目录；下载结果不进入 Git。
- 新增 **MIT License** 于本项目原创代码、文档与原创美术，允许使用、修改、分发与商用，须保留版权与许可声明。上游 ww-manager 也采用 MIT，第三方依赖保留各自原有许可。
- 新增上游 ww-manager 许可、第三方依赖声明、素材与商标范围、贡献与安全说明、默认素材离线自检及 GitHub Actions 工作流。

### 功能基线（与个人版 v0.7.0 相同的业务源码）

- 「潮汐驾驶台」全幅背景、顶部壁纸胶囊、左下航迹、右下舵与工具弹层；工具对话框、确认框、状态机保留真实业务。
- 上游提醒、增量下载进度与速度、进入游戏时暂停并保留断点、重启续传 / 暂不 / 丢弃；只读更新计划快照与确认后应用。
- 三服读取与切换启动、国际服缓存策略、校验修复、磁盘清理、工具设置、手动处理更新、强制结束游戏确认、日志与无障碍适配。

真实的 `ww-manager` 集成仍需自行安装上游工具和游戏；开源仓库本身不分发游戏、官方壁纸、角色美术或已签名的安装包（0.8.0 起标题栏保留一张官方字标，已在 0.8.0 小节单独说明，不属 MIT）。
