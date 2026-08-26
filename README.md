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
| **App** | http://localhost:19006 | Expo web — same code runs on Android/iOS |
| **Backend** | http://localhost:8000/health | FastAPI + RAG · API docs at `/docs` |
| **Upload server** | http://localhost:3000/health | timetable PDF → Firestore |

Stop everything with `STOP_CAMPUS_AI.bat` (Windows) or `Ctrl-C` (macOS/Linux).
Useful flags: `/expogo` runs in phone mode (QR code for Expo Go),
`/firewall` opens the ports for your LAN (run as administrator),
`/reinstall` rebuilds dependencies, `/nobrowser` skips the browser,
`--check` (shell) only verifies the setup.

Requirements: **Python 3.10+** and **Node.js 18+** on PATH.

### Works with no API key
Timetables, teacher availability, rooms, greetings and COMSATS answers (served
from ChromaDB with source links) all work out of the box.

### Free-form chat needs a key (one minute, one time)
```bat
SET_API_KEY.bat            :: Windows - paste your key, it validates and saves
./set_api_key.sh           # macOS / Linux
```
Get a free key at [console.groq.com/keys](https://console.groq.com/keys). The
script verifies it with Groq, then writes `backend/.env`, which is **git-ignored**
— the key stays on your machine and is never pushed to GitHub. (That is also why
no key ships in this repo: it is public, and a committed key would be scraped
and revoked within minutes.)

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
PDF ─► 1. pdfplumber  backend/scripts/extract_for_upload.py  ← exact, seconds
       2. pdf-parse   text layer (no native tools needed)
       3. OCR         pdf2pic + tesseract.js (scanned PDFs only)
```

COMSATS timetables are text PDFs, so tier 1 reads the real table cells instead
of OCR-ing images — no GraphicsMagick/Ghostscript needed. If Firestore refuses
the write the upload still succeeds: the parsed JSON is kept in
`Frontend/server/uploads/parsed_<ts>.json` and the response carries
`firestore:false` with the reason. Test the extractor directly:

```bash
python backend/scripts/extract_for_upload.py backend/timetable.pdf | head -c 400
```

## 🌐 How the app reaches the backend

`Frontend/src/constants/network.js` → `getServerUrl(port, envVar)` resolves in
this order:

| # | Situation | Result |
|---|---|---|
| 1 | `EXPO_PUBLIC_AI_SERVER_URL` / `EXPO_PUBLIC_TIMETABLE_SERVER_URL` set | that URL |
| 2 | Web on a port-prefixed https host (`8081-abc.host.app`) | `https://8000-abc.host.app` |
| 3 | Web on any other public domain | `''` — same origin, relative paths |
| 4 | localhost, LAN, or native (Expo Go) | `http://<host>:<port>` |

Rule 3 keeps a deployed app working behind one https origin (calling
`http://localhost:8000` from a hosted page would hit the *visitor's* machine).
Rule 4 is what makes a phone work: the LAN host comes from the Metro
connection. Prove it any time with `cd Frontend && npm run check:network`.

## 📦 What's inside

```
Campus_AI/
├─ START_CAMPUS_AI.bat / .sh   ← one-click launchers (+ STOP_CAMPUS_AI.bat)
├─ backend/                    ← FastAPI + LangChain + ChromaDB RAG
│   ├─ API.py                  ← routes, rate limit, API-key auth, CORS
│   ├─ pipeline.py             ← intent router + per-session chat memory
│   ├─ timetable_service.py    ← deterministic timetable/teacher/room logic
│   ├─ rag_store.py            ← ChromaDB vector store (COMSATS website)
│   ├─ scripts/extract_for_upload.py ← pdfplumber → app-ready upload JSON
│   ├─ llm.py / config.py      ← swap Groq ⇄ OpenAI ⇄ Ollama with 2 env vars
│   └─ tests/                  ← 36 tests incl. a 1,193-question routing sweep
├─ Frontend/                   ← Expo / React Native app (web + mobile)
│   ├─ server/                 ← timetable upload server (3-tier PDF parsing)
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
cd backend && python -m pytest tests -q     # 36 passed
```

`tests/test_1000_sentences.py` generates **1,193 questions** from the real data
(every teacher, class and room) across templates for availability, schedules,
class aliases, rooms, COMSATS info, greetings, off-topic, typos, follow-ups and
edge cases (empty, emoji, SQL injection, Urdu, 500 chars). It asserts zero
exceptions, zero empty answers and under 2% intent misroutes — currently
**0.00%**.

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
