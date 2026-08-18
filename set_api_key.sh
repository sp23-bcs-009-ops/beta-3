#!/usr/bin/env bash
# ============================================================================
#  Campus AI — store your free Groq API key (one time, ~1 minute)
#
#  The key is personal, so it cannot ship inside the repo (this repository is
#  PUBLIC — a key pushed here would be scraped and revoked within minutes).
#  This script keeps it on YOUR machine: it writes backend/.env, which is
#  git-ignored and never uploaded.
#
#  Usage:  ./set_api_key.sh            prompts for the key (input hidden)
#          ./set_api_key.sh gsk_xxx    non-interactive
# ============================================================================
set -uo pipefail
cd "$(dirname "$0")"

ENVFILE="backend/.env"
EXAMPLE="backend/.env.example"

echo ""
echo " ============================================"
echo "   Campus AI - enable free AI chat"
echo " ============================================"
echo ""
echo " 1. Open  https://console.groq.com/keys   (free, no credit card)"
echo " 2. Sign in, click 'Create API Key', copy it (starts with gsk_)"
echo ""
echo " The key is saved ONLY in backend/.env on this machine (git-ignored)."
echo ""

KEY="${1:-}"
if [ -z "$KEY" ]; then
  read -r -s -p " Paste your Groq API key: " KEY
  echo ""
fi

if [ -z "$KEY" ]; then
  echo ""
  echo " Nothing entered - no changes made."
  exit 1
fi

case "$KEY" in
  gsk_*) ;;
  *) echo " WARNING: Groq keys normally start with 'gsk_'. Continuing anyway." ;;
esac

# ── Verify the key before saving ────────────────────────────────────────────
if command -v curl >/dev/null 2>&1; then
  echo " Checking the key with Groq..."
  CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 15 \
      -H "Authorization: Bearer $KEY" https://api.groq.com/openai/v1/models)" || CODE=""
  [ -z "$CODE" ] && CODE="000"
  case "$CODE" in
    200) echo " Key accepted by Groq." ;;
    000|"") echo " (Cannot reach Groq right now - skipping the online check.)" ;;
    *)   echo ""
         echo " ERROR: Groq rejected that key (HTTP $CODE)."
         echo "        Check you copied the whole key, then run this again."
         exit 1 ;;
  esac
fi

# ── Create backend/.env from the example on first run ───────────────────────
if [ ! -f "$ENVFILE" ]; then
  [ -f "$EXAMPLE" ] && cp "$EXAMPLE" "$ENVFILE" || : > "$ENVFILE"
fi

# ── Replace or append GROQ_API_KEY, keeping every other line ────────────────
if grep -qE '^[[:space:]]*GROQ_API_KEY[[:space:]]*=' "$ENVFILE"; then
  tmp="$(mktemp)"
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      GROQ_API_KEY=*|\ *GROQ_API_KEY=*) printf 'GROQ_API_KEY=%s\n' "$KEY" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < "$ENVFILE" > "$tmp"
  mv "$tmp" "$ENVFILE"
else
  printf 'GROQ_API_KEY=%s\n' "$KEY" >> "$ENVFILE"
fi

chmod 600 "$ENVFILE" 2>/dev/null || true

echo ""
echo " ============================================"
echo "   Done - AI chat is enabled."
echo ""
echo "   Saved to: $ENVFILE  (git-ignored)"
echo "   Restart the backend to pick it up:"
echo "     ./START_CAMPUS_AI.sh"
echo " ============================================"
echo ""
