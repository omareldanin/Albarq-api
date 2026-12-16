@echo off
setlocal
cd /d "%~dp0"
docker info >nul 2>&1 || (echo Docker Desktop is not running. Start it, wait until it says "running", then try again. & pause & exit /b 1)
echo This switches the device to EMERGENCY mode: it stops following the cloud and
echo opens the system on this computer. Use it only when the internet is down.
choice /c YN /m "Continue"
if errorlevel 2 exit /b 0

docker compose up -d db || goto :fail
call :waitdb
docker compose exec -T db bash /offline/scripts/go-offline.sh || goto :fail
docker compose --profile app up -d api web || goto :fail
echo Starting the system...
timeout /t 20 /nobreak >nul
start "" http://localhost:8080
echo.
echo ===== EMERGENCY mode. Dashboard: http://localhost:8080 =====
echo When the internet is back, run 4-sync-back.bat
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
