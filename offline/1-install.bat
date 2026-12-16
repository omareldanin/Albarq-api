@echo off
setlocal
cd /d "%~dp0"
docker info >nul 2>&1 || (echo Docker Desktop is not running. Start it, wait until it says "running", then try again. & pause & exit /b 1)
if not exist cloud.env (echo Missing cloud.env: copy cloud.env.example to cloud.env and fill it in. & pause & exit /b 1)
if not exist api.env (echo Missing api.env: copy api.env.example to api.env and fill it in. & pause & exit /b 1)
if not exist .env copy .env.example .env >nul

echo [1/4] Building the system (the first time takes a while)...
docker compose --profile app build || goto :fail
echo [2/4] Starting the database...
docker compose up -d db || goto :fail
call :waitdb
echo [3/4] Creating the tables...
docker compose --profile app run --rm --no-deps api npx prisma migrate deploy || goto :fail
echo [4/4] Copying all the data from the cloud (can take hours the first time)...
docker compose exec -T db bash /offline/scripts/resync.sh || goto :fail
echo.
echo ===== Installed. The device now follows the cloud. Check it any time with 2-status.bat =====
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
