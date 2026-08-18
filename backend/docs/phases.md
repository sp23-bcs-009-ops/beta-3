# phases.md — Campus AI Backend

The backend broken into phases, each independently demoable.
Phases 1–6 are **complete and verified in this repository**; 7–9 are the
remaining FYP work.

Legend: ✅ done · 🟡 partial · ⬜ not started

---

## Phase 1 — Timetable engine (offline core) ✅

*Goal: answer schedule questions with no network, no model, no database.*

| # | Task | Status |
|---|---|---|
| 1.1 | Parse `timetable.pdf` with pdfplumber into JSON | ✅ |
| 1.2 | Load into `timetable_service.TIMETABLE` at import | ✅ |
| 1.3 | Class alias resolution (`bcs-1`, `cs sem 5`, `BS(CS)-I`) | ✅ |
| 1.4 | Fuzzy teacher matching (rapidfuzz) + false-positive guard | ✅ |
| 1.5 | Room status: free / in-session / arranged | ✅ |
| 1.6 | Day and time-slot filters | ✅ |

**Exit criteria:** "What are BCS-1 classes on Monday?" returns real rows offline.
**Result:** 797 entries · 56 semesters · 119 teachers · 38 rooms · 230 subjects.

---

## Phase 2 — HTTP API ✅

*Goal: expose the engine to the app.*

| # | Task | Status |
|---|---|---|
| 2.1 | FastAPI app + `/health` | ✅ |
| 2.2 | `POST /ask` (single conversational entry point) | ✅ |
| 2.3 | `POST /student-timetable`, `GET /today-classes/{class}`, `GET /class-schedule/{class}/{day}` | ✅ |
| 2.4 | CORS for the Expo app | ✅ |
| 2.5 | OpenAPI docs at `/docs` | ✅ |

**Exit criteria:** the app renders a timetable fetched over HTTP.

---

## Phase 3 — Intent routing & conversation ✅

*Goal: understand what the student is actually asking.*

| # | Task | Status |
|---|---|---|
| 3.1 | Router with 9 intents | ✅ |
| 3.2 | Session memory, last 50 messages | ✅ |
| 3.3 | Entity memory → follow-ups ("and tomorrow?") | ✅ |
| 3.4 | Off-topic refusal (hard vs soft keywords) | ✅ |
| 3.5 | Small talk answered locally, no LLM | ✅ |

**Exit criteria:** < 2% misroutes over 1,000+ questions.
**Result:** **0.00%** over 1,193 questions.

---

## Phase 4 — Knowledge / RAG ✅

| # | Task | Status |
|---|---|---|
| 4.1 | Scrape official COMSATS pages → `comsats_knowledge.json` | ✅ 19 pages, 35 chunks |
| 4.2 | ChromaDB store + offline hashing embedder | ✅ |
| 4.3 | Direct answers for common questions (no model) | ✅ |
| 4.4 | RAG answers quote sources when no LLM is available | ✅ |
| 4.5 | Failed scrape must not blank the cache | ✅ |
| 4.6 | Background refresh when cache older than N days | ✅ |

**Exit criteria:** COMSATS questions answer with citations and no API key.

---

## Phase 5 — LLM provider layer ✅

| # | Task | Status |
|---|---|---|
| 5.1 | Provider abstraction: Groq / OpenAI / Ollama | ✅ |
| 5.2 | Auto-select from whichever key exists | ✅ |
| 5.3 | Fallback model via `.with_fallbacks()` | ✅ |
| 5.4 | Failures degrade with an actionable message | ✅ |
| 5.5 | One-command key setup (`SET_API_KEY.bat` / `.sh`) | ✅ |

**Exit criteria:** `GROQ_API_KEY` alone switches the assistant to cloud AI.

---

## Phase 6 — Hardening & ingestion ✅

| # | Task | Status |
|---|---|---|
| 6.1 | API-key auth middleware (`X-API-Key`) | ✅ |
| 6.2 | Rate limiting (`20/minute`) | ✅ |
| 6.3 | `scripts/extract_for_upload.py` for the upload server | ✅ |
| 6.4 | Cell parser: split cells, initials, glued titles, untitled teachers | ✅ 0 cells dropped (was 136) |
| 6.5 | 1,193-question regression sweep | ✅ |
| 6.6 | PDF parser test suite | ✅ 17 tests |
| 6.7 | Docker image + compose | ✅ |

**Exit criteria:** `pytest backend/tests -q` → 56 passed.

---

## Phase 7 — Evaluation & FYP evidence 🟡

*Goal: numbers a supervisor can put in a report.*

| # | Task | Status |
|---|---|---|
| 7.1 | Accuracy table per intent (precision/recall on a labelled set) | ✅ `scripts/evaluate_chat.py` → `docs/eval_report.md` |
| 7.2 | Latency benchmark: p50/p95, split offline vs model-backed | ✅ same report |
| 7.3 | Compare answers against the printed timetable (manual audit, ~50 samples) | ⬜ |
| 7.4 | Load test (e.g. 50 concurrent students) | ⬜ |
| 7.5 | Export test output as a report artifact | ✅ markdown + JSON export |

🔶 *Match these to the evaluation criteria in the FYP documentation.*

---

## Phase 8 — Production readiness ⬜

| # | Task | Status |
|---|---|---|
| 8.1 | Structured logging (JSON, request id) | ⬜ |
| 8.2 | Persist sessions (currently in-memory, lost on restart) | ⬜ |
| 8.3 | Serve behind HTTPS + set `CORS_ORIGINS` explicitly | ⬜ |
| 8.4 | Enable `CAMPUS_AI_API_KEY` in the deployed config | ⬜ |
| 8.5 | Deploy target chosen (campus server / Railway / Render) | ⬜ |
| 8.6 | Timetable versioning: keep history, allow rollback | ⬜ |

---

## Phase 9 — Nice to have ⬜

* Semester-aware answers for a logged-in student (backend knows the roll number).
* Clash detection report for teachers/HOD.
* Urdu / Roman-Urdu question support (edge cases are already handled safely).
* Voice input via Whisper (Groq hosts `whisper-large-v3`).
* Push "your next class moved" notifications.

---

## Suggested order for the remaining work

```
7.1 → 7.2 → 7.3      (evidence for the report — highest FYP value)
   → 8.1 → 8.4 → 8.3 (make the deployment defensible)
   → 8.2 → 8.6       (robustness)
   → 9.x             (only if time remains before the defence)
```
