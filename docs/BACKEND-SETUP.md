# 后端安装与连接指南

> **先读这一段**：潮汐启动台的 Windows 安装包与 Linux AppImage 都包含桌面界面、状态编排和桥接脚本，**不包含**朋友 timetetng 的后端程序 `ww-manager`、Python 环境或游戏本体。0.8.0 起，首次运行可以选择「一键安装 ww-manager」由启动器在本机自动准备后端；也可以按本文手动安装并填写路径。整个过程都在你自己的电脑上完成，不需要注册潮汐账号，也不需要连接项目作者的电脑。启动器只在用户确认后下载官方 uv 发布包与 PyPI 上的 ww-manager，不会把后端打进 exe。
>
> **Linux 用户请看这里**：本文的截图式路径、PowerShell 命令与 `%LOCALAPPDATA%` / `%APPDATA%` 示例都以 Windows 为主。Linux 用户同样可以使用首次运行向导完成 ww-manager 后端、游戏目录、dwproton / Wine prefix 运行环境与壁纸主题；Linux 的启动器配置目录是 `$XDG_CONFIG_HOME/WwLauncher`（未设置时是 `~/.config/WwLauncher`）。手动安装 ww-manager 时请按上游仓库的 Linux 说明操作，并使用 Linux 下的 `ww` 可执行文件路径。Linux 的已知限制（`.deb` 暂未发布，请先用 AppImage）见 [README 的 Linux 支持与已知限制](../README.md#linux-支持与-v090-已知限制)。

## 它是怎么连接后端的

```text
潮汐启动台.exe
   │ 在本机找到 ww.exe / Python
   ▼
ww-manager（你安装的后端）── 读写本机游戏目录
```

“已连接 ww-manager 2.5.4”表示启动台在本机找到了后端且成功读出版本，不是联网登录，也没有远程服务器。

## 最简单：使用首次运行向导

1. 打开潮汐启动台。检测到没有可用的 `ww-manager` 或没有游戏目录时，会自动弹出「初始化启动台」。也可以稍后点「稍后再说」退出向导；已经正确配置好的旧环境不会被强制改安装来源。
2. 在「后端 ww-manager」步骤点 **一键安装 ww-manager**。启动器会把官方 uv 发布包下载到 `%LOCALAPPDATA%\WwLauncher\backend\uv`，然后执行 `uv tool install ww-manager --python 3.13`，把 ww-manager、托管 Python 3.13、工具与缓存装进 `%LOCALAPPDATA%\WwLauncher\backend` 下的 `tools/`、`bin/`、`python/`、`cache/`，并在 `config.ini` 写入 `WwExe=`。不会改动系统里其他 uv 安装。
3. 在「游戏目录」步骤点 **选择游戏目录…**：已经安装游戏就选择包含 `Wuthering Waves.exe` 的文件夹（也可以选它的外层 `Wuthering Waves` 目录，启动器会查找内层 `Wuthering Waves Game`）；还没安装游戏可以选一个已有的空目录作为下载目标，稍后在主界面点「下载游戏」。
4. 完成后续步骤后点 **进入启动台**（Windows 是壁纸与主题；Linux 还会在已有游戏目录时多一个运行环境检查与安装步骤）。右上角显示「已连接 ww-manager …」并读到当前服务器与版本，就表示连接成功。

自动安装需要能访问 GitHub 与 PyPI（uv 还会下载托管的 Python）。安装或更新过程中可以取消；再次操作会继续使用已下载好的 uv 或重新准备缺失部分。自动安装取得的是当时最新的 uv 与 PyPI 上的 ww-manager，**不是 exe 内嵌的固定后端版本**；如果新版上游接口有变化导致连接或工具报错，请先向朋友确认兼容版本，再按上游说明回退。

安装完成后，右上角的 ww-manager 状态徽章可点开：能看到当前版本、最新版本、安装来源，手动「检查更新」，并在有新版本时「更新到 …」。启动器自己安装的副本使用托管 uv 升级；本机其他 uv tool 安装会尝试用本机 uv 升级；非 uv 安装方式仍会提示按上游说明手动更新。

## 手动安装（备选）

后端由朋友 **timetetng** 独立开发维护，源代码、说明和更新都在其仓库：<https://github.com/timetetng/wutheringwaves-cli-manager>。本项目不分发它；请以该仓库的安装说明为准。

上游 README 当前推荐的 Windows 方式是先安装 [uv](https://docs.astral.sh/uv/)，再安装 `ww-manager`。下面只是上游推荐流程的摘录，网络或版本问题请查看上游说明：

```powershell
# 安装 uv（二选一；已安装可跳过）。安装完请关闭并重新打开 PowerShell。
winget install --id=astral-sh.uv -e

# 或使用上游 README 给出的 PowerShell 安装命令：
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"

# 重新打开终端后确认 uv 可用，再安装后端
uv --version
uv tool install ww-manager

# 检查 ww 命令确实能运行
ww --version
```

如果 `ww --version` 提示找不到命令，先重开终端；也可以直接运行下面“默认安装路径”里的 `ww.exe` 全路径。

**版本兼容提示**：个人版与 0.7.0 的真机验证环境是朋友提供的 `ww-manager 2.5.4`（`dev d5971430` 快照）。0.8.0 的档位读取与版本查询已在 `ww-manager 2.5.4` 上做过只读核对；上游仍在更新，`uv tool install ww-manager` 与自动更新默认会拿到更新的版本，最新版并非自动等于经过验证。若连接或工具报错，请先向朋友确认兼容版本，再按上游说明指定版本或回退。不要为了试软件就修改或删除真实游戏文件，先用游戏目录的只读状态测试。

## 手动方式：确认默认安装路径

使用 uv 工具安装时，Windows 默认通常会落在用户的 Roaming AppData 下。**`<你的Windows用户名>` 应替换为实际用户名，不要照抄尖括号。**

| 用途 | 默认位置 |
|---|---|
| 后端工具目录 | `%APPDATA%\uv\tools\ww-manager` |
| 命令行程序 `ww.exe` | `%APPDATA%\uv\tools\ww-manager\Scripts\ww.exe` |
| 后端自带的 Python | `%APPDATA%\uv\tools\ww-manager\Scripts\python.exe` |
| 启动台自己的配置 | `%LOCALAPPDATA%\WwLauncher\config.ini` |

把 `%APPDATA%` 展开后，通常是：

```text
C:\Users\<你的Windows用户名>\AppData\Roaming\uv\tools\ww-manager\Scripts\ww.exe
C:\Users\<你的Windows用户名>\AppData\Roaming\uv\tools\ww-manager\Scripts\python.exe
```

启动台会在几个 uv 常见位置自动查找 `ww.exe` 和对应的 `python.exe`；你的 Windows 用户目录如果被重定向、或者把 uv 工具装到了自定义目录，就需要在下一步的 `config.ini` 明确写 `WwExe=`（见下文）。高级用户也可以用环境变量 `WW_LAUNCHER_WW_EXE` 与 `WW_LAUNCHER_PYTHON` 显式指定两个路径。

## 手动方式：告诉启动台游戏目录

如果不用首次向导，也可以在 `%LOCALAPPDATA%\WwLauncher\config.ini` 手动填写。没有此文件或配置不完整时，启动台会弹出初始化向导并提示缺少游戏目录或 `ww.exe`。**不要提交这个文件到 Git**，每个人电脑上的路径不同。

1. 在文件资源管理器地址栏输入 `%LOCALAPPDATA%\WwLauncher` 并回车；没有该文件夹就新建一个。
2. 用记事本新建 `config.ini`，按你的实际安装位置填写。下面是一个示例，**所有路径都要换成你自己的**：

```ini
WwExe=C:\Users\你的Windows用户名\AppData\Roaming\uv\tools\ww-manager\Scripts\ww.exe
GameDir=D:\Games\Wuthering Waves\Wuthering Waves Game
GameExe=D:\Games\Wuthering Waves\Wuthering Waves Game\Wuthering Waves.exe
GameTier=auto
GameArgs=
```

- `GameDir`：指向包含 `Wuthering Waves.exe` 和启动配置的游戏目录，常见形式是外层的 `Wuthering Waves` 下的 `Wuthering Waves Game` 文件夹。请以自己电脑实际位置为准，不要直接复制示例盘符。
- `GameExe`：游戏可执行文件；如果省略，启动台默认用 `GameDir` 下的 `Wuthering Waves.exe`。
- `WwExe`：上一步 `Scripts\ww.exe` 的实际路径。安装位置标准时启动台也会自动探测，但写出来最明确。
- `GameTier`：一般保持 `auto`，让启动台读取当前画质档位。
- 文件建议使用 UTF-8 保存。保存后重新打开启动台，右上角应显示「已连接 ww-manager …」并能读取到当前服务器与游戏版本。

> 你现在个人电脑上的配置是早期启动台生成的历史文件，所以能直接显示“已连接”。新用户必须自己完成以上步骤；公开 Release 不会带上你的私人路径。

## 先只读验证，再使用真实功能

```powershell
# 先确认上游后端能直接读取你的目录（只读，不会下载或删除）
ww --path "D:\Games\Wuthering Waves\Wuthering Waves Game" status
```

看到真实的服务器、版本、画质档位后，再打开潮汐启动台。先试“刷新状态”和只读的清理预览；下载、应用更新、清理、卸载和强制结束进程会真实修改文件或结束进程，请先读确认提示并做好备份。

如果仍显示未连接：

1. 在 PowerShell 运行 `& "$env:APPDATA\uv\tools\ww-manager\Scripts\ww.exe" --version`，确认 `ww.exe` 路径真实存在且能运行。
2. 确认 `config.ini` 位于当前用户的 `%LOCALAPPDATA%\WwLauncher\`，不是仓库目录或别人电脑上的 `C:\Users\...`。
3. 确认 `WwExe=`、`GameDir=` 指向本机存在的文件/文件夹，且 `GameDir` 内能看到 `Wuthering Waves.exe`。
4. 将启动台完全退出再打开；仍失败时附上打码后的错误信息、Windows 版本、`ww --version` 和上游版本或提交（不要附账号、令牌、完整个人路径）。

上面的手工步骤适合想用自己安装的 uv / 自定义目录、或自动安装失败时排查使用。无论自动还是手动，首次使用都建议先只读刷新状态；下载游戏、切换档位、应用更新、清理或修复会真实修改文件，请先读懂确认提示并做好备份。
