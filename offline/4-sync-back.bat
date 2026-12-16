@echo off
setlocal
cd /d "%~dp0"
docker info >nul 2>&1 || (echo Docker Desktop is not running. Start it, wait until it says "running", then try again. & pause & exit /b 1)
rem   4-sync-back.bat          push the work done on this device to the cloud
rem   4-sync-back.bat force    push even if the cloud changed the same rows meanwhile
rem   4-sync-back.bat discard  throw away the work done on this device
echo Closing the system on this device...
docker compose --profile app stop api web >nul 2>&1
docker compose up -d db || goto :fail
call :waitdb
docker compose exec -T db bash /offline/scripts/sync-back.sh %1 || goto :fail
echo.
echo Now copying the cloud again (the device keeps its current data until the new copy is ready)...
docker compose exec -T db bash /offline/scripts/resync.sh || goto :fail
echo.
echo ===== Done. The device follows the cloud again. =====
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
