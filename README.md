# 🎓 Campus AI

AI-powered campus assistant for COMSATS University (Wah) — timetable Q&A,
teacher/room availability, COMSATS info via RAG, events, lost & found, and an
admin dashboard.

## 🚀 Quick start (one click)

| OS | Run this |
|---|---|
| **Windows** | double-click `START_CAMPUS_AI.bat` |
| **macOS / Linux** | `./START_CAMPUS_AI.sh` |

That's it. First run creates `backend/.venv`, installs every dependency, then
starts three services and opens the browser:

| Service | URL | What it does |
|---|---|---|
| **App** | http://localhost:8081 | Expo web — same code runs on Android/iOS |
| **Backend** | http://localhost:8000/health | FastAPI + RAG · API docs at `/docs` |
| **Upload server** | http://localhost:3000/health | timetable PDF → Firestore |

Stop everything with `STOP_CAMPUS_AI.bat` (Windows) or `Ctrl-C` (macOS/Linux).
Useful flags: `/expogo` runs in phone mode (QR code for Expo Go),
`/firewall` opens the ports for your LAN (run as administrator),
`/reinstall` rebuilds dependencies, `/nobrowser` skips the browser,
`--check` (shell) only verifies the setup.

Requirements: **Python 3.10+** and **Node.js 18+** on PATH.
For AI chat answers, paste a free [Groq](https://console.groq.com/keys) key into
`backend/.env` (`GROQ_API_KEY=…`). OpenAI and local Ollama also work —
everything except the chat runs fine with no LLM at all.

## 📱 Run it on your phone (Expo Go)

```bat
START_CAMPUS_AI.bat /expogo          :: Windows
./START_CAMPUS_AI.sh --expo-go       # macOS / Linux
```

1. Install **Expo Go** (Play Store / App Store) on the phone.
2. Put the phone on the **same Wi-Fi** as the PC.
3. Scan the QR code in the *Campus AI App* window
   (Android: scan inside Expo Go · iPhone: scan with the Camera app).

The phone figures out your PC's address from the Expo connection, so it calls
`http://<your-pc-ip>:8000` (AI) and `:3000` (uploads) automatically — no file
to edit. Verify any time from the app: **My Page → Tools → Service Status**.

**If the phone can't reach the backend**, it is almost always Windows Firewall.
Right-click `START_CAMPUS_AI.bat` → *Run as administrator*, and start it with
`/expogo /firewall` to open ports 8000, 3000 and 8081 for the local network.

Other phone notes:
- **Google sign-in is disabled in Expo Go** (Google rejects the `exp://`
  redirect). Use your `@cuiatk.edu.pk` email + password; the button explains
  this and re-enables itself in a development build.
- `npm run tunnel` works when the phone is on mobile data, but then Metro is
  remote — set `EXPO_PUBLIC_API_HOST=<your-pc-ip>` in `Frontend/.env`
  (see `Frontend/.env.example`) or the app won't find the backend.
- Sanity-check the URL logic any time with `cd Frontend && npm run check:network`.

## 🤖 Choosing the LLM

The provider is swappable from `backend/.env` — nothing else changes:

```bash
LLM_PROVIDER=groq                       # fast + free tier (recommended)
GROQ_API_KEY=gsk_...
GROQ_MODEL=llama-3.3-70b-versatile      # fallback: llama-3.1-8b-instant

# LLM_PROVIDER=openai   OPENAI_API_KEY=sk-...   OPENAI_MODEL=gpt-4o-mini
# LLM_PROVIDER=ollama   OLLAMA_MODEL=llama3.2:1b    (fully local, no key)
```

Leave `LLM_PROVIDER` empty and Campus AI auto-selects Groq when `GROQ_API_KEY`
is present, then OpenAI, then local Ollama. Every provider gets a smaller
fallback model, and if the model is unreachable the chat degrades to a clear
message instead of a 500 — timetable, teacher and room answers never depend on
the LLM. Check what is live at `GET /health`.

## 📄 Timetable PDF upload (My Page → Tools)

Staff and teachers upload the timetable PDF from **My Page → Tools →
Timetable Upload**. The pipeline is:

```
PDF ─► pdfplumber bridge (backend/pdf_bridge.py)   ← default: exact, seconds
        └► OCR fallback (pdf2pic + tesseract.js)   ← only for scanned PDFs
             ─► one Firestore document per semester (timetables/cs_sem6 …)
```

COMSATS timetables are text PDFs, so the bridge reads the real table cells
instead of OCR-ing images — no GraphicsMagick/Ghostscript needed. Test it
straight from the command line:

```bash
python backend/pdf_bridge.py backend/timetable.pdf | head -c 400
```

## 🌐 How the app reaches the backend

On web the app calls **its own origin** and the Expo dev server proxies:

```
/api/ai/…  ─►  http://127.0.0.1:8000   (AI backend)
/api/tt/…  ─►  http://127.0.0.1:3000   (upload server)
```

That keeps it working on localhost, over the LAN, and behind an https preview
where only one port is reachable. Native builds use the Metro LAN host with the
real ports. Override any of it with env vars:
`EXPO_PUBLIC_AI_SERVER_URL`, `EXPO_PUBLIC_TIMETABLE_SERVER_URL`,
`AI_BACKEND_URL`, `TIMETABLE_SERVER_URL`.

## 📦 What's inside

```
Campus_AI/
├─ START_CAMPUS_AI.bat / .sh   ← one-click launchers (+ STOP_CAMPUS_AI.bat)
├─ backend/                    ← FastAPI + LangChain + ChromaDB RAG
│   ├─ API.py                  ← routes, rate limit, API-key auth, CORS
│   ├─ pipeline.py             ← intent router + per-session chat memory
│   ├─ timetable_service.py    ← deterministic timetable/teacher/room logic
│   ├─ rag_store.py            ← ChromaDB vector store (COMSATS website)
│   ├─ pdf_bridge.py           ← pdfplumber → app-ready JSON (upload bridge)
│   ├─ llm.py / config.py      ← swap Groq ⇄ OpenAI ⇄ Ollama with 2 env vars
│   └─ tests/                  ← 30 routing regression tests (pytest)
├─ Frontend/                   ← Expo / React Native app (web + mobile)
│   ├─ devProxy.js             ← same-origin /api proxy for the dev server
│   ├─ metro.config.js         ← wires the proxy into Metro
│   ├─ server/                 ← timetable upload server (pdfplumber bridge)
│   └─ src/components/tools/   ← Tools shown in My Page (upload, diagnostics)
├─ dashboard/                  ← React admin dashboard (Firebase data)
├─ scripts/
│   └─ migrate_to_firestore.mjs← timetable JSON → Firestore migration
├─ firebase/
│   └─ firestore.rules         ← locked-down security rules (deploy these!)
└─ docker-compose.yml          ← full stack: backend + dashboard + frontend
```

## 🧪 Tests

```bash
cd backend && python -m pytest tests -q     # 30 passed
```

## 🐳 Docker (demo day)

```bash
docker compose up --build                        # backend :8000
docker compose --profile dashboard up --build    # + dashboard :5173
LLM_PROVIDER=groq GROQ_API_KEY=gsk-... docker compose up      # Groq mode
LLM_PROVIDER=openai OPENAI_API_KEY=sk-... docker compose up   # OpenAI mode
```

## 🔒 Security setup (do once)

1. **Firestore rules** — paste `firebase/firestore.rules` into
   Firebase Console → Firestore → Rules. The app already sends auth tokens
   with every write, so nothing breaks — but random strangers can no longer
   wipe your database.
2. **API key (optional)** — set `CAMPUS_AI_API_KEY=<secret>` in `backend/.env`
   to require `X-API-Key` on the backend endpoints.

## 🔄 Firebase migration + dashboard

```bash
node scripts/migrate_to_firestore.mjs     # timetable JSON → Firestore
cd dashboard && npm install && npm run dev  # → http://localhost:5173
```

The dashboard shows a **Live · Firebase** badge when reading Firestore and
falls back to a bundled snapshot when offline (demo-proof).
