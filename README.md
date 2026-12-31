# 无线文件管理器 · iPhone ↔ Windows

不插数据线、不买 Mac，在同一个 Wi-Fi 下用 Windows 电脑管理 iPhone 上的照片和文件。

Windows 是主操作界面，iPhone 负责授权。第一次连接扫一次二维码，之后在电脑上浏览缩略图、勾选、批量导出；电脑也可以把文件发送到手机的 App 收件箱。

**当前进度：第一阶段最小闭环已开发完成，本机自动验证通过，待 iPhone 真机验证。** 详见 [第一阶段说明](docs/phase1.md)。

## 现在能做什么

- **扫码配对**：Windows 生成一次性二维码（120 秒有效、单次使用），手机扫码后两端核对 6 位数字，电脑点「允许连接」才建立会话。
- **共享照片**：手机上单独开关，可只选若干张，也可共享系统允许 Expo Go 访问的全部照片。电脑分页显示缩略图，多选导出原件，同名文件自动追加 `(1)`、`(2)`。
- **反向发送**：手机开启「允许接收」后，电脑拖放或选择文件发送，文件进入手机 App 的「收件箱」，可在手机上通过系统分享菜单另存到「文件」。
- **随时撤权**：默认全部关闭；手机上关闭共享或断开连接后，电脑上的照片列表、缩略图和导出入口随即失效。
- **原件优先**：导出的是原始文件，不转码；仅存于 iCloud 的照片会提示先在手机上下载。

第一阶段只支持照片和普通文件。视频、实况照片拆分、共享文件夹和独立 IPA 安装包留待后续阶段。

## 使用前准备

| 项目 | 要求 |
| --- | --- |
| 电脑 | Windows 10/11 x64，和 iPhone 连接同一个 Wi-Fi，网络为「专用网络」 |
| iPhone | 从 App Store 安装最新版 **Expo Go**（支持 SDK 58）；首次打开需要联网 |
| Node.js | 22 或更新版本（仅运行 `启动手机端.bat` 时需要，用于启动 Expo 开发服务） |
| Windows 客户端 | [Release 下载 `WirelessFiles.exe`](https://github.com/Fineyx/IOS-PC-FileManager/releases/tag/v0.1.0-phase1)（仓库不含二进制，需从 Release 下载或本地构建） |

## 两种 iPhone 运行方式

| 方式 | 说明 |
| --- | --- |
| **独立 IPA（推荐）** | 从 [Release](https://github.com/Fineyx/IOS-PC-FileManager/releases/tag/v0.1.0-phase1) 下载 `WirelessFiles-unsigned.ipa`，用全能签等工具签名后安装到 iPhone。bundle id `com.fineyx.wirelessfiles`，最低 iOS 16.4。不需要 Expo Go，也不需要电脑一直启动开发服务。签名需要你自己的有效证书、私钥和描述文件。 |
| **Expo Go 调试** | 双击 `启动手机端.bat`，iPhone 用相机扫终端二维码，在 Expo Go 中打开。改代码后自动刷新，适合开发调试。 |

## 真机使用步骤

1. 双击 Release 下载的 `WirelessFiles.exe`（或本地构建的同名文件）。首次运行时 Windows 防火墙会弹窗，勾选「专用网络」并允许。
2. 如果使用独立 IPA：在 iPhone 上签名安装「无线文件管理器」，打开后直接跳到第 4 步。如果使用 Expo Go：点「扫码连接电脑」前，先双击 `启动手机端.bat`，用 iPhone 相机扫终端二维码打开 App。
3. 手机 App 首次启动会请求相机、照片访问权限，按提示允许。
4. 电脑客户端进入「连接手机」页，选择电脑的局域网网卡，点「生成配对码」。
5. 手机 App 点「扫码连接电脑」并允许相机权限，扫描电脑上的配对码；核对两端数字一致后，在电脑上点「允许连接」。
6. 手机 App 打开「共享照片」，选择照片并确认。电脑切到「照片」页即可看到缩略图，多选后点「导出到电脑…」。
7. 需要电脑发文件时，手机 App 打开「允许接收」，电脑切到「发送文件」页拖入文件；手机 App 的「收件箱」里可以另存。

传输期间手机保持解锁、App 保持前台。锁屏、切到后台或断网会断开连接，回到前台后重新扫码配对即可。

## 从源码构建

Windows 客户端需要 .NET 10 SDK：

```powershell
dotnet publish Windows/WirelessFiles.csproj -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o artifacts/Windows
```

手机端使用 Expo SDK 58：

```bash
cd iOS
npm install        # 安装依赖
npm start          # 自动选端口启动 Expo 开发服务（等同双击 启动手机端.bat）
npm run check      # TypeScript 类型检查
npm run bundle     # 导出 iOS 生产资源包到 dist/
```

## 运行测试

回环联测使用真实的 Windows 配对/传输代码和手机端状态机（`iOS/device.ts`、`iOS/link.ts`），仅用 Node 替身替代 iOS 原生相册、文件系统与加解密模块。需要 Node.js 和已安装的 `iOS/node_modules`：

```bash
dotnet run --project tests/Loopback.csproj -c Release
```

覆盖：拒绝配对、默认拒绝访问、只授权 3 张照片的列表与缩略图、iCloud-only 与越界/已撤销 ID 拒绝、多块下载与 SHA-256 校验、同名不覆盖、校验失败清理、读取中撤权、非法路径、反向传输、空文件和错误摘要。

## 目录结构

```text
.
├── Windows/                  Windows 客户端（C# + WPF + ASP.NET Core Kestrel）
│   ├── MainWindow.xaml(.cs)  界面与操作流程
│   ├── Bridge.cs             配对服务、加密 WebSocket 通道
│   └── Transfers.cs          分块上传/下载与落盘校验
├── iOS/                      iPhone 客户端（React Native + Expo）
│   ├── App.tsx               界面
│   ├── link.ts               扫码连接与加密消息
│   ├── device.ts             相册查询、原件读取、收件箱与传输状态机
│   └── start.cjs             自动选端口的开发服务启动器
├── tests/                    回环联测（C# 驱动 + Node 手机替身）
├── docs/
│   ├── v1-design.md          完整首版设计稿与验收清单
│   └── phase1.md             第一阶段实现说明、验证结果与待真机项
├── artifacts/Windows/        发布输出（已被 .gitignore 排除）
└── 启动手机端.bat            启动 Expo 开发服务并显示二维码
```

## 安全与隐私

- 只在局域网内直连，没有云端中转。
- 通道使用 WebSocket + AES-256-GCM；32 字节一次性密钥通过二维码带外传递，每条消息绑定方向与序号。
- 二维码等同连接凭据，只在可信局域网内使用，不要分享或截图外传。
- 手机端默认关闭所有共享；照片只读，电脑不能删除或修改原件；收到的文件只放在 App 私有收件箱。
- 每次连接都需要新的配对码，不保存长期信任。

## IPA 云端构建

仓库已配置 [GitHub Actions 流水线](.github/workflows/ios-ipa.yml)：在 macOS 云端执行 `expo prebuild` 和 `xcodebuild`，产出未签名 IPA。推送到 `main` 的 iOS 改动会自动构建，也可以在 Actions 页面手动点 `Run workflow`。

生成的文件在 Actions 运行记录的 Artifacts 中，名为 `WirelessFiles-unsigned-ipa`。签名与安装由你在 Windows 上用自己的证书完成。

## 已知限制

- 独立 IPA 尚未在真机验证签名与安装；签名需要你自己的有效证书、私钥和描述文件。
- 部分 Windows 开启 Hyper-V/WSL/Docker 后会保留 8081–8480 端口，Expo 默认端口无法绑定；`启动手机端.bat` 会自动改用 19000–19099。
- 启动脚本把 Expo 配置目录重定向到 `%LOCALAPPDATA%\WirelessFiles\expo`，避免部分机器上 `%USERPROFILE%\.expo` 不可写。
- 暂不支持视频、实况照片、共享文件夹、远程删除、断点续传和后台传输。

## 待真机验证

本机已通过 Windows 构建、界面布局检查、4 组回环联测、TypeScript 检查和 iOS 资源包导出。以下项目需要在 iPhone 上确认：

1. Expo Go 扫描终端二维码加载项目，相机、照片、本地网络权限正常。
2. 电脑防火墙允许后手机能连接配对码；拒绝、过期或重复使用均无法建立会话。
3. 只授权 3 张照片时电脑只显示这 3 张；手机撤销后电脑同步失效。
4. 真实缩略图显示正常，导出原件与手机内文件一致（含 HEIC、中文名、同名文件）。
5. iCloud-only 照片给出下载提示。
6. 电脑发送的文件进入收件箱并能另存；关闭接收时无法发送。
7. 传输中锁屏、切后台、断网或断开连接时两端提示与清理正确。

## 文档

- [完整首版设计稿与验收清单](docs/v1-design.md)
- [第一阶段实现说明](docs/phase1.md)
