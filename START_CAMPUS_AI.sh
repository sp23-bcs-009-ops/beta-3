#!/usr/bin/env bash
# ============================================================================
#  Campus AI — one-click launcher (macOS / Linux)
#
#  Mirrors START_CAMPUS_AI.bat:
#     1. backend    FastAPI + RAG           http://localhost:8000
#     2. tt server  timetable PDF upload    http://localhost:3000
#     3. app        Expo web                http://localhost:8081
#
#  Usage:  ./START_CAMPUS_AI.sh              normal start (Ctrl-C stops all)
#          ./START_CAMPUS_AI.sh --expo-go    phone mode: QR code for Expo Go
#          ./START_CAMPUS_AI.sh --reinstall  force dependency reinstall
#          ./START_CAMPUS_AI.sh --check      verify the environment and exit
# ============================================================================
set -uo pipefail
cd "$(dirname "$0")"

ROOT="$PWD"
BACKEND_PORT=8000
TT_PORT=3000
APP_PORT=8081
VENV="$ROOT/backend/.venv"
VENV_PY="$VENV/bin/python"
REINSTALL=0
CHECK_ONLY=0
EXPO_GO=0

for arg in "$@"; do
  case "$arg" in
    --reinstall) REINSTALL=1 ;;
    --check)     CHECK_ONLY=1 ;;
    --expo-go)   EXPO_GO=1 ;;
    *) echo "Unknown option: $arg"; exit 2 ;;
  esac
done

die() { echo ""; echo " ERROR: $*"; echo ""; exit 1; }

echo ""
echo " ============================================"
echo "   Campus AI - starting everything"
echo " ============================================"
echo ""

# ── 1. Python ───────────────────────────────────────────────────────────────
echo " [1/6] Looking for Python 3..."
PY=""
for candidate in "$VENV_PY" python3 python; do
  if command -v "$candidate" >/dev/null 2>&1; then PY="$candidate"; break; fi
done
[ -n "$PY" ] || die "Python 3 not found. Install Python 3.10+ and re-run."
echo "       found $("$PY" --version 2>&1)"

# ── 2. Node ─────────────────────────────────────────────────────────────────
echo " [2/6] Looking for Node.js..."
command -v node >/dev/null 2>&1 || die "Node.js not found. Install the LTS build from https://nodejs.org/"
command -v npm  >/dev/null 2>&1 || die "npm not found. Repair your Node.js installation."
echo "       found Node $(node --version)"

# ── 3. Backend venv + deps ──────────────────────────────────────────────────
echo " [3/6] Preparing the backend virtual environment..."
if [ "$REINSTALL" = "1" ] && [ -d "$VENV" ]; then
  echo "       --reinstall - removing the old venv"
  rm -rf "$VENV"
fi
if [ ! -x "$VENV_PY" ]; then
  echo "       creating backend/.venv (first run only)"
  "$PY" -m venv "$VENV" || die "could not create the virtual environment (apt install python3-venv?)"
fi
if [ ! -f "$VENV/.deps_ok" ]; then
  echo "       installing backend dependencies (a few minutes on first run)"
  "$VENV_PY" -m pip install --upgrade pip --quiet --disable-pip-version-check
  "$VENV_PY" -m pip install -r backend/requirements.txt --quiet --disable-pip-version-check \
    || die "installing backend dependencies failed"
  echo ok > "$VENV/.deps_ok"
else
  echo "       backend dependencies OK"
fi

if [ ! -f backend/.env ] && [ -f backend/.env.example ]; then
  cp backend/.env.example backend/.env
  echo "       created backend/.env - add GROQ_API_KEY to enable the AI chat"
fi

# ── 4. Node packages ────────────────────────────────────────────────────────
echo " [4/6] Preparing the app packages..."
if [ "$REINSTALL" = "1" ]; then
  rm -rf Frontend/node_modules Frontend/server/node_modules
fi
if [ ! -d Frontend/node_modules ]; then
  echo "       installing app dependencies (first run only, ~2 min)"
  (cd Frontend && npm install --legacy-peer-deps --no-audit --no-fund) || die "npm install failed in Frontend"
else
  echo "       app dependencies OK"
fi
if [ ! -d Frontend/server/node_modules ]; then
  echo "       installing upload-server dependencies"
  (cd Frontend/server && npm install --no-audit --no-fund) || die "npm install failed in Frontend/server"
else
  echo "       upload-server dependencies OK"
fi

if [ "$CHECK_ONLY" = "1" ]; then
  echo ""
  echo " Environment looks good. (--check: not starting services)"
  exit 0
fi

# ── 5. Ports ────────────────────────────────────────────────────────────────
echo " [5/6] Checking ports $BACKEND_PORT, $TT_PORT, $APP_PORT..."
port_busy() {
  if command -v lsof >/dev/null 2>&1; then lsof -ti tcp:"$1" >/dev/null 2>&1; return $?; fi
  if command -v ss   >/dev/null 2>&1; then ss -ltn "sport = :$1" 2>/dev/null | grep -q LISTEN; return $?; fi
  return 1
}
for p in "$BACKEND_PORT:backend" "$TT_PORT:upload server" "$APP_PORT:app"; do
  port="${p%%:*}"; label="${p#*:}"
  port_busy "$port" && echo "       NOTE: port $port already in use - assuming the $label is running."
done

# ── 6. Start ────────────────────────────────────────────────────────────────
echo " [6/6] Starting services..."
PIDS=()
cleanup() {
  echo ""
  echo " Stopping Campus AI..."
  for pid in "${PIDS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  exit 0
}
trap cleanup INT TERM

(cd backend && "$VENV_PY" -m uvicorn API:app --host 0.0.0.0 --port "$BACKEND_PORT") &
PIDS+=($!)
(cd Frontend/server && node index.js) &
PIDS+=($!)
if [ "$EXPO_GO" = "1" ]; then
  (cd Frontend && npx expo start --lan --port "$APP_PORT") &
else
  (cd Frontend && npx expo start --web --port "$APP_PORT") &
fi
PIDS+=($!)

LAN_IP="$( (ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}') || true )"
[ -n "${LAN_IP:-}" ] || LAN_IP="127.0.0.1"

wait_url() {
  local url="$1" tries="${2:-60}"
  for _ in $(seq 1 "$tries"); do
    if curl -sf -o /dev/null -m 3 "$url"; then return 0; fi
    sleep 1
  done
  echo "       WARNING: $url did not respond yet - check the log output above."
  return 1
}

echo "       waiting for the backend..."
wait_url "http://127.0.0.1:$BACKEND_PORT/health" 90
echo "       waiting for the upload server..."
wait_url "http://127.0.0.1:$TT_PORT/health" 30
if [ "$EXPO_GO" = "1" ]; then
  echo "       waiting for Metro (QR code appears above)..."
  wait_url "http://127.0.0.1:$APP_PORT/status" 120
else
  echo "       waiting for the app to build (first build can take a minute)..."
  wait_url "http://127.0.0.1:$APP_PORT/" 180
fi

echo ""
echo " ============================================"
echo "   Campus AI is running"
echo ""
if [ "$EXPO_GO" = "1" ]; then
  echo "   PHONE MODE - Expo Go"
  echo "     1. Install Expo Go on your phone"
  echo "     2. Same Wi-Fi as this computer"
  echo "     3. Scan the QR code printed above"
  echo ""
  echo "     This computer:  $LAN_IP"
  echo "     Phone -> backend: http://$LAN_IP:$BACKEND_PORT"
  echo "     Phone -> uploads: http://$LAN_IP:$TT_PORT"
else
  echo "   App        http://localhost:$APP_PORT"
  echo "   Backend    http://localhost:$BACKEND_PORT/health"
  echo "   API docs   http://localhost:$BACKEND_PORT/docs"
  echo "   Uploads    http://localhost:$TT_PORT/health"
  echo ""
  echo "   Phone instead of browser?  ./START_CAMPUS_AI.sh --expo-go"
fi
echo ""
echo "   Press Ctrl-C to stop everything."
echo " ============================================"
wait
