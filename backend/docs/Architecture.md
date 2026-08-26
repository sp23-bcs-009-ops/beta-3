# Architecture.md — Campus AI Backend

App flow, folder/file structure and tech stack for `backend/`.
Every number here was read from the running code, not estimated.

---

## 1. Request flow

```
                    ┌──────────────────────────────────────────┐
  POST /ask  ──────▶│ API.py — thin HTTP layer                 │
                    │  • slowapi rate limit (20/minute)        │
                    │  • X-API-Key auth (optional)             │
                    │  • CORS                                  │
                    └───────────────────┬──────────────────────┘
                                        ▼
                    ┌──────────────────────────────────────────┐
                    │ pipeline.py — router + memory            │
                    │  1. detect class / teacher / room        │
                    │  2. resolve bare follow-ups from memory  │
                    │  3. small talk?  → canned reply, no LLM  │
                    │  4. COMSATS?     → RAG                   │
                    │  5. off-topic?   → refuse                │
                    │  6. else         → deterministic handler │
                    └───┬───────────────┬──────────────────┬───┘
                        ▼               ▼                  ▼
          ┌──────────────────┐ ┌────────────────┐ ┌─────────────────┐
          │ timetable_service│ │ rag_store.py   │ │ llm.py          │
          │  797 entries     │ │ ChromaDB, 35   │ │ Groq / OpenAI / │
          │  no network      │ │ chunks + cites │ │ Ollama          │
          └──────────────────┘ └────────────────┘ └─────────────────┘
```

**Key ordering rule:** the LLM is the *last* resort, never the first. Intent
routing, entity extraction and small talk all happen before any network call,
which is why the service still answers with no API key.

### Offline degradation ladder

| Failure | What still works |
|---|---|
| No API key | everything except free-form chat |
| No internet | + COMSATS answers (cached chunks, quoted with sources) |
| Corrupt/blank knowledge cache | timetable, teachers, rooms, greetings |
| LLM 401 / 429 / timeout | same, plus a message naming the real fix |

---

## 2. Folder & file structure

```
backend/
├── API.py                  289 lines  HTTP layer: 7 routes, auth, CORS, limits
├── pipeline.py             694 lines  intent router, session memory, handlers
├── timetable_service.py    846 lines  deterministic schedule/teacher/room logic
├── rag_store.py            211 lines  ChromaDB wrapper + hashing embedder
├── llm.py                  124 lines  provider abstraction + fallback model
├── config.py                91 lines  env-driven settings (+ tiny .env loader)
├── comsats_scraper.py      486 lines  official-site scraper → knowledge JSON
├── normalizer.py           231 lines  text/alias normalisation helpers
├── pdf_to_json.py          415 lines  PDF → timetable JSON (CLI + shared core)
├── update_comsats_data.py   19 lines  one-shot refresh script
│
├── scripts/
│   └── extract_for_upload.py  215 lines  PDF → app-ready upload JSON
│
├── tests/                  56 tests
│   ├── test_routing.py         30  original routing regressions
│   ├── test_1000_sentences.py   9  1,193-question sweep (0.00% misroutes)
│   └── test_pdf_parser.py      17  every real cell shape + zero-drop guarantee
│
├── data files
│   ├── timetable.pdf            source of truth (56 pages)
│   ├── timetable_data.json      structured: semester → day → slot → classes
│   ├── timetable_flat.json      flat list, 797 entries
│   └── comsats_knowledge.json   35 chunks from 19 official pages
│
├── chroma_db/              generated vector store (git-ignored)
├── requirements.txt        11 direct dependencies
├── .env.example            documented settings; .env is git-ignored
├── Dockerfile              python:3.11-slim, healthcheck, /data volume
└── docs/                   these six documents
```

### Module boundaries (who may import whom)

```
API.py ──▶ pipeline.py ──▶ timetable_service.py
                       ├─▶ rag_store.py ──▶ chromadb
                       ├─▶ comsats_scraper.py
                       └─▶ llm.py ──▶ langchain_openai / langchain_ollama
all ──▶ config.py
```

`timetable_service.py` imports **nothing** from pipeline or API — it is pure
logic over the parsed JSON and can be unit-tested alone. `config.py` imports
nothing from the project. No module reaches back "up" the arrows.

---

## 3. Data flow: PDF → answer

```
timetable.pdf
   │  pdfplumber: page → tables → cells
   ▼
parse_cell_entries()            ← handles split cells, initials, glued titles,
   │                              untitled teachers, inline room+teacher
   ▼
[{semester, day, time_slot, subject, teacher, room, is_lab, is_repeater, …}] × 797
   │
   ├─▶ timetable_flat.json ─┐
   └─▶ timetable_data.json ─┴─▶ timetable_service.TIMETABLE (loaded at import)
                                       │
                                       ▼
                            answers for /ask and the REST endpoints
```

The **same** `extract_entries()` powers the CLI and the app's upload path, so a
PDF parsed from the phone can never differ from one parsed on the command line.

---

## 4. Tech stack

| Layer | Choice | Why this one |
|---|---|---|
| Web framework | **FastAPI** ≥0.110 | async, typed, free OpenAPI docs at `/docs` |
| Server | **uvicorn** ≥0.29 | standard ASGI server, `--reload` in dev |
| Validation | **pydantic** ≥2.6 | request models, fails loudly on bad input |
| Fuzzy matching | **rapidfuzz** ≥3.6 | teacher/class name typos; C-fast, no numpy |
| Vector store | **chromadb** ≥0.5 | embedded, file-backed, no server to run |
| LLM plumbing | **langchain** / **langchain-core** ≥0.2 | LCEL chains + `.with_fallbacks()` |
| LLM providers | **langchain-openai** ≥0.1 | one client for OpenAI *and* Groq (`base_url`) |
| Local LLM | **langchain-ollama** ≥0.1 | offline option, no key |
| PDF parsing | **pdfplumber** ≥0.11 | reads real table cells; no GraphicsMagick/Ghostscript |
| Rate limiting | **slowapi** ≥0.1.9 | per-IP limits that work with FastAPI |
| Tests | **pytest** | 56 tests, runs in ~8 s |

**Deliberately not used:** no ORM or SQL (data is a generated artifact, not
relational), no Celery/Redis (no long jobs — parsing is seconds), no sentence-
transformers (a hashing embedder keeps the image small and works offline),
no separate Chroma server (embedded mode is enough for 35 chunks).

---

## 5. Configuration surface

All behaviour is env-driven (`config.py`, `.env.example`):

| Variable | Default | Effect |
|---|---|---|
| `LLM_PROVIDER` | *(empty)* | empty → auto: Groq if key, else OpenAI if key, else Ollama |
| `GROQ_API_KEY` | — | enables free cloud AI on its own |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` | fallback `llama-3.1-8b-instant` |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | `gpt-4o-mini` | paid alternative |
| `OLLAMA_MODEL` / `OLLAMA_HOST` | `llama3.2:1b` / `127.0.0.1:11434` | local |
| `CAMPUS_AI_API_KEY` | *(empty)* | when set, `X-API-Key` required |
| `RATE_LIMIT` | `20/minute` | slowapi expression |
| `CORS_ORIGINS` | `*` | comma-separated allowlist in production |
| `CHROMA_DIR` / `RAG_TOP_K` | `./chroma_db` / `4` | vector store |
| `MEMORY_WINDOW` | `50` | chat messages kept per session |
| `KNOWLEDGE_MAX_AGE_DAYS` | `7` | background re-scrape threshold (0 = off) |

---

## 6. Deployment

* **Local:** `START_CAMPUS_AI.bat` / `.sh` → uvicorn on `:8000`.
* **Docker:** `backend/Dockerfile` (python:3.11-slim, `/data` volume for Chroma,
  healthcheck on `/health`), orchestrated by root `docker-compose.yml`.
* **Ports:** backend `8000`, upload server `3000`, Expo web `19006`.
* **State:** the only mutable state is `chroma_db/` and `comsats_knowledge.json`.
  Sessions are in-memory and capped at 500 sessions (naive eviction).
