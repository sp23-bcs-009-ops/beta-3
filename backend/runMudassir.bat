@echo off
REM ---------------------------------------------------------------------------
REM  Start ONLY the Campus AI backend (FastAPI) with auto-reload.
REM  Prefers backend\.venv (created by START_CAMPUS_AI.bat), then the legacy
REM  venv folder, then whatever Python is on PATH.
REM ---------------------------------------------------------------------------
setlocal EnableExtensions
cd /d "%~dp0"
title Campus AI Backend

set "PY="
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not defined PY if exist "venv\Scripts\python.exe" set "PY=venv\Scripts\python.exe"
if not defined PY (
    py -3 --version >nul 2>&1 && set "PY=py -3"
)
if not defined PY (
    python --version >nul 2>&1 && set "PY=python"
)
if not defined PY (
    echo ERROR: Python 3 not found. Run START_CAMPUS_AI.bat once to set it up.
    pause
    exit /b 1
)

echo Starting CampusAI Backend with %PY% ...
%PY% -m uvicorn API:app --host 0.0.0.0 --port 8000 --reload
if errorlevel 1 (
    echo.
    echo Backend exited with an error. Missing packages? Run:
    echo     %PY% -m pip install -r requirements.txt
)
pause
