@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "ELECTRON_RUN_AS_NODE="
call npm.cmd start
set "appExit=%errorlevel%"
popd
exit /b %appExit%
