# 鸿蒙 PC ARM64 版 DeepSeek Harness

[English](README.md) | 中文

oheco 修订版本为 `0.3.0-rc.2-ohos.1`，命令行、配置和插件兼容性检查沿用上游 `0.3.0-rc.2`。Node 独立安装，请使用 oheco 的 Node.js `24.24.0-ohos.1` 和配套 npm。旧版 Node 24.21 不满足上游要求。运行包通过 oheco 软件目录获取签名依赖，普通 npm 公网源无法解析这些 `-ohos` 版本。

## 启动

```sh
node --version
dsh --version
dsh web --host 127.0.0.1 --port 3080 --no-open
```

未设置 `DSH_HOME` 时，启动器使用 `$XDG_CONFIG_HOME/deepseek-harness`。要原地沿用鸿蒙 PC 上已有的数据，启动前设置 `export DSH_HOME="$HOME/.dsh"`。启动器接受 `/storage/Users/currentUser` 下明确指定的 HMDFS 绝对目录，兼容目录的 `2770`、`2771` 和普通凭据文件的 `0660` 权限，拒绝符号链接。该存储是共享的，`chmod` 无法保证凭据私有；需要隔离时请选择私有目录。切换前请备份数据并停止旧服务。启动器不会移动数据。

要使用空白配置试用，可运行 `DSH_HOME="${XDG_CONFIG_HOME:?}/dsh-trial" dsh web --port 0 --no-open`，再使用系统分配的端口。请妥善保管输出的网址，不要写入共享日志。默认情况下每次启动都会生成新登录令牌；同一来源下，Cookie 仍有效的浏览器可以保持登录。

在浏览器中打开输出的网址，或在配套 App 的可信本地连接中填写端口和 `?token=` 后面的值。服务重启后再次打开连接时，请更新令牌。App 是独立的 DevEco Studio 工程，不承载 Node，也不启动服务。覆盖安装需要兼容的签名身份。

## 平台行为

- 右键菜单由 DSH 页面提供。选中文字且页面未接管右键菜单时，App 提供**复制**。前台本地 App 窗口可在文件管理器中显示公开目录或文件的父目录。选择**使用默认应用打开**只提示暂不支持。普通浏览器和 broker 连接不提供本机文件桥。
- PDF 和表格查看器由 Web 客户端提供。运行包包含 LibreOffice Kit `0.2.5` 和配套的 `0.2.4` WASM 引擎，可将 Office 文档转换为 PDF。默认读取 `/system/fonts`，可自行配置其他字体目录。缺少字体时排版可能有差异。本发行包不提供原生交互式 Office 编辑、Electron Desktop 或 Computer Use。
- 本机命令工具保留 `bash` 这个工具名，实际使用 `/usr/bin/zsh -f`，请使用 zsh 语法。交互终端请启动子 Shell，避免通过 `exec` 替换整个 Shell。进程表访问受限时不能精确判断空闲状态。远程执行方不会继承本机推断的 Shell。
- 鸿蒙不提供上游 Linux 和 macOS 的命令沙箱。受限命令会返回 `SANDBOX_UNAVAILABLE`，不会改成无隔离运行。启动器不更改默认权限策略。签名扩展提供文件锁和排他发布功能，不提供命令隔离。
- 本地插件如需卸载时一并移除磁盘副本，请优先使用 `file:`。在默认的扁平布局中，pnpm 11.28.5 移除依赖并停用插件包后，可能留下 `link:` 创建的符号链接。

鸿蒙构建在侧边栏及其 Worker 中使用 PDF.js 兼容版。文档检查执行打包后的两种预览 Worker，核对转换后 PDF 的文字和绘图指令，并验证两份表格样例中唯一的单元格 A1 有有效的行坐标。实际页面显示仍需在设备的 ArkWeb 中确认。

## 从仓库构建

在鸿蒙 PC ARM64 上准备 oheco LLVM 工具、`binary-sign-tool`、Git、curl、tar、Python 3.14 和引导用的 Node 24。`XDG_CACHE_HOME` 和 `TMPDIR` 必须指向彼此独立、可写的应用私有目录。在含完整本地对象的已提交仓库根目录执行。每个构建标识只能初始化一次：`fetch` 通过本机 10808 端口代理准备锁定的输入，`prepare` 创建独立离线构建树。锁文件改变后可能需要重新运行 `fetch`，补齐 pnpm 的供应链校验记录。

```sh
node ohos/build.mjs fetch inputs-1
node ohos/build.mjs prepare release-1
node ohos/build.mjs build release-1
node ohos/build.mjs check release-1
node ohos/build.mjs run release-1 node ohos/test-web.mjs
node ohos/build.mjs run release-1 node ohos/test-documents.mjs
node ohos/build.mjs deploy release-1
python3 -B ohos/package.py release-1
```

构建目录及其 `dist` 产物位于 `$XDG_CACHE_HOME/dsh-0.3.0-rc.2-ohos.1/builds/release-1`。工作区锁和 `ohos/inputs.json` 固定软件包及工具输入。构建脚本签名上游 OpenHarmony 打包工具，并使用同版本的 Lightning CSS WASM。JavaScript 加载器沿用 `0.1.10`，通过其本机构建入口加载单独固定的上游公开 `0.1.9` 源码编译的 N-API 目标。不使用 Linux 二进制，也不覆盖平台标识。App 编译及设备验证见仓库中的 `ohos/app/README.zh.md`。

## 试用本地候选

打包后，可以用归档和已校验的下载文件离线创建试用目录。每次新构建请使用未用过的标识。启动器只为当前进程选择独立的 Node 和 `$XDG_CONFIG_HOME/dsh-trial-0.3.0-rc.2-ohos.1`，无参数时在本机回环地址的空闲端口启动 Web。按 Ctrl+C 退出（状态码 130）。自动化测试单独使用临时配置。

```sh
cache="${XDG_CACHE_HOME:?}/dsh-0.3.0-rc.2-ohos.1"
node ohos/prepare-trial.mjs release-1
node ohos/test-web.mjs --trial "$cache/preview-release-1/dsh"
python3 -B ohos/test-install.py --candidate "$cache/builds/release-1/dist/deepseek-harness-0.3.0-rc.2-ohos.1.tgz"
```

安装检查通过代理访问 `oo` 正式目录，只在临时索引中替换候选包。发布后把 `--candidate <归档>` 换成 `--official`。若需验证 App 的原生登录代码，请在无签名构建后运行 `zsh -f ohos/build-app-probe.zsh <App 私有构建目录>`，再给安装检查传入 `--app-probe <App 私有构建目录>/app-probe`。这不会签名或安装 App。菜单点击、系统文件操作和文档显示仍需在设备的签名 App 中确认。
