@echo off
REM ============================================================================
REM  Campus AI - store your free Groq API key (one time, ~1 minute)
REM
REM  Why this exists: the key is personal, so it cannot be shipped in the repo
REM  (this repository is PUBLIC - a key pushed here would be scraped and
REM  revoked within minutes). This script keeps it on YOUR machine only:
REM  it writes backend\.env, which is git-ignored and never uploaded.
REM
REM  Usage: double-click this file, paste your key, press Enter.
REM ============================================================================
setlocal EnableExtensions EnableDelayedExpansion
title Campus AI - API key setup
cd /d "%~dp0"

set "ENVFILE=%CD%\backend\.env"
set "EXAMPLE=%CD%\backend\.env.example"

echo.
echo  ============================================
echo    Campus AI - enable free AI chat
echo  ============================================
echo.
echo  1. Open  https://console.groq.com/keys   (free, no credit card)
echo  2. Sign in with Google / GitHub / email
echo  3. Click "Create API Key", copy it (starts with gsk_)
echo  4. Paste it below and press Enter
echo.
echo  Your key is saved ONLY in backend\.env on this PC.
echo  That file is git-ignored, so it never reaches GitHub.
echo.

set "GKEY="
set /p "GKEY=Paste your Groq API key: "

if "%GKEY%"=="" (
    echo.
    echo  Nothing entered - no changes made.
    pause
    exit /b 1
)

REM ── Basic shape check ────────────────────────────────────────────────────
echo %GKEY% | findstr /b "gsk_" >nul
if errorlevel 1 (
    echo.
    echo  WARNING: Groq keys normally start with "gsk_". Continuing anyway.
)

REM ── Verify the key against Groq before saving ────────────────────────────
echo.
echo  Checking the key with Groq...
set "KEYOK=0"
where curl >nul 2>&1
if not errorlevel 1 (
    set "CODE="
    for /f %%S in ('curl -s -o nul -m 15 -w "%%{http_code}" -H "Authorization: Bearer %GKEY%" https://api.groq.com/openai/v1/models') do set "CODE=%%S"
    if "!CODE!"=="200" set "KEYOK=1"
    REM 000 / empty means the request never completed (offline, proxy, firewall)
    if "!CODE!"=="000" set "KEYOK=2"
    if "!CODE!"==""    set "KEYOK=2"
) else (
    set "KEYOK=2"
)

if "%KEYOK%"=="1" echo  Key accepted by Groq.
if "%KEYOK%"=="2" echo  (Cannot reach Groq right now - skipping the online check.)
if "%KEYOK%"=="0" (
    echo.
    echo  ERROR: Groq rejected that key ^(HTTP !CODE!^).
    echo         Check you copied the whole key, then run this file again.
    pause
    exit /b 1
)

REM ── Create backend\.env from the example on first run ────────────────────
if not exist "%ENVFILE%" (
    if exist "%EXAMPLE%" (
        copy /y "%EXAMPLE%" "%ENVFILE%" >nul
    ) else (
        echo.> "%ENVFILE%"
    )
)

REM ── Rewrite GROQ_API_KEY, keeping every other line intact ────────────────
powershell -NoProfile -Command ^
  "$p='%ENVFILE%'; $k='%GKEY%';" ^
  "$lines = Get-Content -LiteralPath $p;" ^
  "if ($lines -match '^\s*GROQ_API_KEY\s*=') { $lines = $lines -replace '^\s*GROQ_API_KEY\s*=.*', ('GROQ_API_KEY=' + $k) } else { $lines += ('GROQ_API_KEY=' + $k) }" ^
  "Set-Content -LiteralPath $p -Value $lines -Encoding UTF8"

if errorlevel 1 (
    echo  ERROR: could not write %ENVFILE%
    pause
    exit /b 1
)

echo.
echo  ============================================
echo    Done - AI chat is enabled.
echo.
echo    Saved to: backend\.env   ^(git-ignored^)
echo    Restart the backend to pick it up:
echo      close the "Campus AI Backend" window, then run START_CAMPUS_AI.bat
echo  ============================================
echo.
pause
exit /b 0
