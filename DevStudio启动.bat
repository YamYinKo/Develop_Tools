@echo off
chcp 65001 >nul
rem ===============================================
rem  DevStudio Hub 一键启动（Node.js 本机代理服务）
rem  双击即可：自动启动服务 + 打开浏览器
rem  关闭任务栏中最小化的 "DevStudio Hub Server" 窗口即停止服务
rem ===============================================
cd /d "%~dp0"

where node >nul 2>&1
if %errorlevel% neq 0 (
  echo [提示] 未检测到 Node.js，将直接用浏览器打开纯前端页面 index.html（除内网跨域代理外所有功能均可用）
  start "" "%~dp0index.html"
  exit /b 0
)

rem 检查服务是否已在运行（端口 8741）
powershell -NoProfile -Command "try{ $c=New-Object Net.Sockets.TcpClient('127.0.0.1',8741); $c.Close(); exit 0 }catch{ exit 1 }" >nul 2>&1
if %errorlevel%==0 goto open

start "DevStudio Hub Server" /min node "%~dp0server.mjs"
timeout /t 1 /nobreak >nul

:open
start "" "http://127.0.0.1:8741/"
