@echo off
setlocal
cd /d "%~dp0"
docker info >nul 2>&1 || (echo Docker Desktop is not running. Start it, wait until it says "running", then try again. & pause & exit /b 1)
rem Fresh copy of the cloud (after a long outage, or when 2-status.bat shows errors).
rem   5-resync.bat        continue a copy already in progress, or start one
rem   5-resync.bat fresh  start over
docker compose --profile app stop api web >nul 2>&1
docker compose up -d db || goto :fail
call :waitdb
docker compose exec -T db bash /offline/scripts/resync.sh %1 || goto :fail
echo.
echo ===== Done. =====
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
