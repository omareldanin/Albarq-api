@echo off
setlocal
cd /d "%~dp0"
docker info >nul 2>&1 || (echo Docker Desktop is not running. Start it, wait until it says "running", then try again. & pause & exit /b 1)
rem Run after every deploy of the system on the server.
if not exist .env copy .env.example .env >nul
for /f "usebackq tokens=1,* delims==" %%a in (".env") do if /i "%%a"=="CLIENT_DIR" set CLIENT_DIR=%%b
if "%CLIENT_DIR%"=="" set CLIENT_DIR=..\..\Albarq-client

echo [1/4] Getting the latest code...
pushd .. && git pull || (popd & goto :fail)
popd
pushd "%CLIENT_DIR%" && git pull || (popd & goto :fail)
popd
echo [2/4] Building...
docker compose --profile app build || goto :fail
docker compose up -d db || goto :fail
call :waitdb
echo [3/4] Updating the tables...
docker compose --profile app run --rm --no-deps api npx prisma migrate deploy || goto :fail
echo [4/4] Copying new tables...
docker compose exec -T db bash /offline/scripts/refresh.sh || goto :fail
echo.
echo ===== Updated. =====
pause
exit /b 0

:waitdb
docker compose exec -T db pg_isready -U albarq -d albarq >nul 2>&1 && exit /b 0
timeout /t 2 /nobreak >nul
goto :waitdb

:fail
echo.
echo ===== FAILED. Take a photo of this window and send it to support. =====
pause
exit /b 1
