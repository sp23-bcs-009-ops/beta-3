@echo off
REM ============================================================================
REM  Campus AI - stop everything started by START_CAMPUS_AI.bat
REM  Closes the three launcher windows and frees ports 8000, 3000 and 8081.
REM ============================================================================
setlocal EnableExtensions EnableDelayedExpansion
title Campus AI - stopping

echo.
echo  Stopping Campus AI...

for %%W in ("Campus AI Backend" "Campus AI Upload Server" "Campus AI App") do (
    taskkill /fi "WINDOWTITLE eq %%~W*" /t /f >nul 2>&1
)

for %%P in (8000 3000 8081) do (
    for /f "tokens=5" %%A in ('netstat -ano ^| findstr /r /c:":%%P .*LISTENING"') do (
        taskkill /pid %%A /t /f >nul 2>&1
        echo    freed port %%P
    )
)

echo  Done - all Campus AI services stopped.
echo.
pause
exit /b 0
