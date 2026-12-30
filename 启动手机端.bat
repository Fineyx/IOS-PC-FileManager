@echo off
setlocal
cd /d "%~dp0"

if not exist "iOS\node_modules\expo\bin\cli" (
  echo 首次运行，正在安装手机端依赖，请稍候...
  pushd iOS
  call npm install
  popd
)

if not exist "iOS\node_modules\expo\bin\cli" (
  echo.
  echo 依赖安装失败。请确认已安装 Node.js 22 或更新版本，并且能访问网络。
  pause
  exit /b 1
)

set "__UNSAFE_EXPO_HOME_DIRECTORY=%LOCALAPPDATA%\WirelessFiles\expo"
set "EXPO_NO_TELEMETRY=1"

echo.
echo 手机端开发服务启动中，请保持此窗口打开。
echo 用 iPhone 相机扫描下方二维码，在 Expo Go 中打开「无线文件管理器」。
echo 手机和电脑需要连接同一个 Wi-Fi。
echo.
cd iOS
node start.cjs
if errorlevel 1 (
  echo.
  echo 手机端开发服务已退出，或启动失败。请查看上方提示。
  pause
)
