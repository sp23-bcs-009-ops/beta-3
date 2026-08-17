@echo off
REM ============================================================================
REM  Campus AI - one-click launcher for Windows
REM
REM  Starts everything a demo needs, in this order:
REM     1. backend      FastAPI + RAG            http://localhost:8000
REM     2. tt server    timetable PDF upload     http://localhost:3000
REM     3. app          Expo web                 http://localhost:8081
REM
REM  Robustness (why this rewrite exists):
REM     * finds Python via the py launcher, PATH, or an existing venv
REM     * installs backend deps into backend\.venv - never pollutes system pip
REM     * creates backend\.env from .env.example on first run
REM     * verifies Node + npm before touching the app
REM     * detects ports already in use instead of failing silently later
REM     * waits for each service to answer before opening the browser
REM     * every failure prints what to do next and keeps the window open
REM
REM  Usage:  START_CAMPUS_AI.bat            normal start (Expo web in browser)
REM          START_CAMPUS_AI.bat /expogo    phone mode: QR code for Expo Go
REM          START_CAMPUS_AI.bat /firewall  also allow ports 8000/3000 through
REM                                         Windows Firewall (needs admin)
REM          START_CAMPUS_AI.bat /reinstall force dependency reinstall
REM          START_CAMPUS_AI.bat /nobrowser do not open the browser
REM ============================================================================
setlocal EnableExtensions EnableDelayedExpansion
title Campus AI Launcher
cd /d "%~dp0"

set "ROOT=%CD%"
set "BACKEND_PORT=8000"
set "TT_PORT=3000"
set "APP_PORT=8081"
set "VENV=%ROOT%\backend\.venv"
set "VENV_PY=%VENV%\Scripts\python.exe"
set "REINSTALL=0"
set "OPENBROWSER=1"
set "EXPOGO=0"
set "FIREWALL=0"

:parse_args
if "%~1"=="" goto args_done
if /i "%~1"=="/reinstall"  set "REINSTALL=1"
if /i "%~1"=="--reinstall" set "REINSTALL=1"
if /i "%~1"=="/nobrowser"  set "OPENBROWSER=0"
if /i "%~1"=="--nobrowser" set "OPENBROWSER=0"
if /i "%~1"=="/expogo"     set "EXPOGO=1"
if /i "%~1"=="--expo-go"   set "EXPOGO=1"
if /i "%~1"=="/firewall"   set "FIREWALL=1"
if /i "%~1"=="--firewall"  set "FIREWALL=1"
shift
goto parse_args
:args_done

echo.
echo  ============================================
echo    Campus AI - starting everything
echo  ============================================
echo.

REM ---------------------------------------------------------------- 1. Python
echo  [1/6] Looking for Python 3...
set "PY="
if exist "%VENV_PY%" set "PY="%VENV_PY%""
if not defined PY (
    py -3 --version >nul 2>&1 && set "PY=py -3"
)
if not defined PY (
    python --version >nul 2>&1 && set "PY=python"
)
if not defined PY (
    echo.
    echo  ERROR: Python 3 was not found.
    echo         Install Python 3.10 or newer from https://www.python.org/downloads/
    echo         IMPORTANT: tick "Add python.exe to PATH" during setup, then
    echo         close this window and run START_CAMPUS_AI.bat again.
    goto fail
)
for /f "tokens=*" %%v in ('%PY% --version 2^>^&1') do echo        found %%v

REM ------------------------------------------------------- 2. Node.js and npm
echo  [2/6] Looking for Node.js...
where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo  ERROR: Node.js was not found.
    echo         Install the LTS build from https://nodejs.org/ then re-run this file.
    goto fail
)
where npm >nul 2>&1
if errorlevel 1 (
    echo.
    echo  ERROR: npm was not found even though Node.js is installed.
    echo         Repair your Node.js installation and re-run this file.
    goto fail
)
for /f "tokens=*" %%v in ('node --version 2^>^&1') do echo        found Node %%v

REM ------------------------------------------------- 3. Backend venv and deps
echo  [3/6] Preparing the backend virtual environment...
if "%REINSTALL%"=="1" if exist "%VENV%" (
    echo        /reinstall - removing the old venv
    rmdir /s /q "%VENV%"
)
if not exist "%VENV_PY%" (
    echo        creating backend\.venv  ^(first run only^)
    %PY% -m venv "%VENV%"
    if errorlevel 1 (
        echo.
        echo  ERROR: could not create the virtual environment.
        echo         Try:  %PY% -m pip install --upgrade virtualenv
        goto fail
    )
)
if not exist "%VENV%\.deps_ok" (
    echo        installing backend dependencies  ^(a few minutes on first run^)
    "%VENV_PY%" -m pip install --upgrade pip --quiet --disable-pip-version-check
    "%VENV_PY%" -m pip install -r "%ROOT%\backend\requirements.txt" --quiet --disable-pip-version-check
    if errorlevel 1 (
        echo.
        echo  ERROR: installing backend dependencies failed.
        echo         Check your internet connection, then run:
        echo             "%VENV_PY%" -m pip install -r "%ROOT%\backend\requirements.txt"
        goto fail
    )
    echo ok> "%VENV%\.deps_ok"
) else (
    echo        backend dependencies OK
)

if not exist "%ROOT%\backend\.env" (
    if exist "%ROOT%\backend\.env.example" (
        copy /y "%ROOT%\backend\.env.example" "%ROOT%\backend\.env" >nul
        echo        created backend\.env - add GROQ_API_KEY to enable the AI chat
    )
)

REM --------------------------------------------------------- 4. Node packages
echo  [4/6] Preparing the app packages...
if "%REINSTALL%"=="1" (
    if exist "%ROOT%\Frontend\node_modules"        rmdir /s /q "%ROOT%\Frontend\node_modules"
    if exist "%ROOT%\Frontend\server\node_modules" rmdir /s /q "%ROOT%\Frontend\server\node_modules"
)
if not exist "%ROOT%\Frontend\node_modules" (
    echo        installing app dependencies  ^(first run only, ~2 min^)
    pushd "%ROOT%\Frontend"
    call npm install --legacy-peer-deps --no-audit --no-fund
    if errorlevel 1 (
        popd
        echo.
        echo  ERROR: npm install failed in Frontend.
        goto fail
    )
    popd
) else (
    echo        app dependencies OK
)
if not exist "%ROOT%\Frontend\server\node_modules" (
    echo        installing upload-server dependencies
    pushd "%ROOT%\Frontend\server"
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        popd
        echo.
        echo  ERROR: npm install failed in Frontend\server.
        goto fail
    )
    popd
) else (
    echo        upload-server dependencies OK
)

REM ------------------------------------------------------------ 5. Free ports
echo  [5/6] Checking ports %BACKEND_PORT%, %TT_PORT%, %APP_PORT%...
call :check_port %BACKEND_PORT% "Campus AI backend"
call :check_port %TT_PORT%      "timetable upload server"
call :check_port %APP_PORT%     "Expo web app"

REM ------------------------------------------------- 5b. LAN IP + firewall
set "LAN_IP="
for /f "usebackq tokens=*" %%I in (`powershell -NoProfile -Command "(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1 -ExpandProperty IPv4Address).IPAddress" 2^>nul`) do set "LAN_IP=%%I"
if not defined LAN_IP set "LAN_IP=127.0.0.1"

if "%FIREWALL%"=="1" (
    net session >nul 2>&1
    if errorlevel 1 (
        echo        NOTE: /firewall needs an elevated prompt - right-click this file
        echo              and choose "Run as administrator" to add the rules.
    ) else (
        netsh advfirewall firewall delete rule name="Campus AI backend" >nul 2>&1
        netsh advfirewall firewall delete rule name="Campus AI upload server" >nul 2>&1
        netsh advfirewall firewall delete rule name="Campus AI Metro" >nul 2>&1
        netsh advfirewall firewall add rule name="Campus AI backend" dir=in action=allow protocol=TCP localport=%BACKEND_PORT% >nul
        netsh advfirewall firewall add rule name="Campus AI upload server" dir=in action=allow protocol=TCP localport=%TT_PORT% >nul
        netsh advfirewall firewall add rule name="Campus AI Metro" dir=in action=allow protocol=TCP localport=%APP_PORT% >nul
        echo        firewall rules added for ports %BACKEND_PORT%, %TT_PORT%, %APP_PORT%
    )
)

REM --------------------------------------------------------- 6. Start services
echo  [6/6] Starting services...
start "Campus AI Backend" cmd /k "cd /d "%ROOT%\backend" && "%VENV_PY%" -m uvicorn API:app --host 0.0.0.0 --port %BACKEND_PORT%"
start "Campus AI Upload Server" cmd /k "cd /d "%ROOT%\Frontend\server" && node index.js"
if "%EXPOGO%"=="1" (
    set "OPENBROWSER=0"
    start "Campus AI App" cmd /k "cd /d "%ROOT%\Frontend" && npx expo start --lan --port %APP_PORT%"
) else (
    start "Campus AI App" cmd /k "cd /d "%ROOT%\Frontend" && npx expo start --web --port %APP_PORT%"
)

echo        waiting for the backend...
call :wait_url "http://127.0.0.1:%BACKEND_PORT%/health" 90
echo        waiting for the upload server...
call :wait_url "http://127.0.0.1:%TT_PORT%/health" 30
if "%EXPOGO%"=="1" (
    echo        waiting for Metro  ^(QR code appears in the app window^)...
    call :wait_url "http://127.0.0.1:%APP_PORT%/status" 120
) else (
    echo        waiting for the app to build  ^(first build can take a minute^)...
    call :wait_url "http://127.0.0.1:%APP_PORT%/" 180
)

if "%OPENBROWSER%"=="1" start "" "http://localhost:%APP_PORT%"

echo.
echo  ============================================
echo    Campus AI is running
echo.
if "%EXPOGO%"=="1" (
    echo    PHONE MODE - Expo Go
    echo      1. Install "Expo Go" from the Play Store / App Store
    echo      2. Put the phone on the SAME Wi-Fi as this PC
    echo      3. Scan the QR code in the "Campus AI App" window
    echo         ^(Android: scan in Expo Go   iPhone: scan with the Camera app^)
    echo.
    echo      This PC on the network:  %LAN_IP%
    echo      Phone will call backend: http://%LAN_IP%:%BACKEND_PORT%
    echo      Phone will call uploads: http://%LAN_IP%:%TT_PORT%
    echo.
    echo      If the phone shows "cannot reach the backend", Windows Firewall
    echo      is blocking it - close this, right-click START_CAMPUS_AI.bat,
    echo      "Run as administrator", and pass /expogo /firewall
) else (
    echo    App        http://localhost:%APP_PORT%
    echo    Backend    http://localhost:%BACKEND_PORT%/health
    echo    API docs   http://localhost:%BACKEND_PORT%/docs
    echo    Uploads    http://localhost:%TT_PORT%/health
    echo.
    echo    Phone instead of browser?  START_CAMPUS_AI.bat /expogo
)
echo.
echo    To stop everything: run STOP_CAMPUS_AI.bat
echo  ============================================
echo.
pause
exit /b 0

REM ---------------------------------------------------------------- functions
:check_port
setlocal
set "PORT=%~1"
set "LABEL=%~2"
netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo        NOTE: port %PORT% is already in use - assuming %LABEL% is already running.
)
endlocal
exit /b 0

:wait_url
setlocal
set "URL=%~1"
set "TRIES=%~2"
where curl >nul 2>&1
if errorlevel 1 goto wait_ps
for /l %%i in (1,1,%TRIES%) do (
    curl -s -o nul -m 3 "%URL%" && (endlocal & exit /b 0)
    timeout /t 1 /nobreak >nul
)
echo        WARNING: %URL% did not respond yet - check its window for errors.
endlocal
exit /b 1
:wait_ps
powershell -NoProfile -Command ^
  "$d=(Get-Date).AddSeconds(%TRIES%); while((Get-Date) -lt $d){ try{ Invoke-WebRequest -Uri '%URL%' -UseBasicParsing -TimeoutSec 3 | Out-Null; exit 0 }catch{ Start-Sleep -Seconds 1 } }; exit 1"
endlocal
exit /b %errorlevel%

:fail
echo.
echo  Startup aborted. Nothing was left running.
echo.
pause
exit /b 1
