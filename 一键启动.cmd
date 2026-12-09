@echo off
chcp 65001 >nul
setlocal
if not exist "%~dp0u-study\启动 U Study.cmd" goto incomplete
if not exist "%~dp0u-study\launcher.mjs" goto incomplete
if exist "%~dp0runtime\" if not exist "%~dp0runtime\node.exe" goto incomplete
if exist "%~dp0runtime\node.exe" set "PATH=%~dp0runtime;%PATH%"
call "%~dp0u-study\启动 U Study.cmd" %*
exit /b %errorlevel%

:incomplete
echo U Study 文件不完整。请右键 ZIP 选择全部解压缩，再从解压后的文件夹运行。
pause
exit /b 1
