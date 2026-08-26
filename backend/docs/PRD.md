# PRD.md — Campus AI Backend

**Product Requirements Document · Backend only**
Project: Campus AI — COMSATS University Islamabad, Attock Campus
Scope of this document: `backend/` (FastAPI service). The Expo app, the admin
dashboard and the Node upload server are out of scope except where they call us.

> **Note:** sections marked 🔶 need details from the FYP documentation
> (supervisor name, roll numbers, defence dates, university-mandated wording).
> Everything else is derived from the working code in this repository.

---

## 1. What we are building

A **campus assistant API** that answers a student's questions about their
university day, from three sources of truth:

| Source | Serves | Needs internet? |
|---|---|---|
| Parsed timetable (`timetable_data.json`, 797 entries) | schedules, teacher availability, room occupancy | No |
| COMSATS website knowledge (ChromaDB, 35 chunks from 19 pages) | admissions, campuses, programs, fees | No (cached) |
| LLM (Groq / OpenAI / Ollama) | free-form conversation, phrasing of RAG answers | Yes (except Ollama) |

The defining constraint: **the assistant must be useful when the network, the
API key or the LLM provider is unavailable.** Timetable, teacher, room, greeting
and COMSATS answers are all produced without any model. Only open-ended chat
requires one.

### The problem it solves

Students at CUI Attock read a 56-page PDF timetable to answer questions like
"where is my next class?" or "is Sir Kamran free now?". The PDF is republished
every semester, is not searchable on a phone, and contains split rows, merged
cells and abbreviations. Teachers cannot see room clashes. Nobody can query it.

### What success looks like

1. Any timetable question is answered in **< 200 ms**, offline, from parsed data.
2. A new timetable PDF becomes live data in **one upload**, no code change.
3. The assistant **refuses** anything unrelated to campus life (< 2% misroutes).
4. It **never invents** a class, teacher or room that is not in the data.

---

## 2. Targeted users

| User | Role in `config.js` | What the backend gives them |
|---|---|---|
| **Student** | `student` | Own class schedule, next class, teacher availability, free rooms, COMSATS info |
| **Teacher** | `teacher` | Own teaching schedule, room occupancy, clash checks; may upload a timetable |
| **Staff / Admin** | `staff` | Timetable upload, knowledge refresh (`/comsats/refresh`), service health |
| **Guest** | `guest` | Read-only public endpoints (`/health`, `/comsats/status`) |

Secondary consumers: the **Expo app** (`/ask`, `/health`), the **admin dashboard**
(Firestore, not this API), and the **Node upload server**, which shells out to
`backend/scripts/extract_for_upload.py`.

🔶 *FYP doc: confirm whether evaluators expect a separate "HOD / Coordinator" role.*

---

## 3. Features

### F1 — Conversational Q&A (`POST /ask`)
One endpoint, nine intents, routed **before** any LLM call:

`timetable` · `teacher` · `teacher_secondary` · `room` · `room_unknown` ·
`rooms_all` · `comsats_info` · `general` · `off_topic`

* Structured answers (dict) for schedules; text for everything else.
* Per-session memory of the **last 50 messages** (`MEMORY_WINDOW`).
* Entity memory: "and tomorrow?" reuses the previous teacher/class/room.
* Off-topic questions are refused, not answered.

### F2 — Deterministic timetable engine
`timetable_service.py` (846 lines) resolves class aliases (`bcs-1`, `cs sem 5`,
`BS(CS)-I`), fuzzy teacher names (rapidfuzz), day/time filters, and room status.
Current data: **797 entries · 56 semesters · 119 teachers · 38 rooms · 230 subjects**.

### F3 — Timetable PDF ingestion
`pdf_to_json.py` + `scripts/extract_for_upload.py` parse the official PDF with
pdfplumber. The cell parser handles: multi-line subjects, initials
(`Dr. M. Yousaf Khan`), subject codes glued to titles (`SMCMr. Jameel Hussain`),
untitled teachers (`Raheel Zaman`), inline `room + teacher`, lab groups,
repeaters, and **split cells** (two classes in one slot).
Requirement: **zero non-empty cells may be dropped** (enforced by test).

### F4 — COMSATS knowledge (RAG)
`comsats_scraper.py` scrapes official pages → `comsats_knowledge.json` →
ChromaDB (`rag_store.py`). Answers cite their source URL. A failed scrape must
**never** overwrite a good cache.

### F5 — Swappable LLM provider
`GROQ_API_KEY` alone enables free cloud AI; otherwise OpenAI; otherwise local
Ollama. Failures degrade to an explanatory message naming the actual fix.

### F6 — Security & limits
API-key auth (`X-API-Key`, optional), rate limiting (`20/minute`), CORS
allowlist, and no secret ever returned by `/health`.

### F7 — REST endpoints for the app
`/student-timetable`, `/today-classes/{class}`, `/class-schedule/{class}/{day}`,
`/comsats/status`, `/comsats/refresh`, `/health`.

---

## 4. Non-functional requirements

| # | Requirement | Current status |
|---|---|---|
| N1 | Timetable answers need no internet | ✅ |
| N2 | Cold start < 5 s | ✅ ~2 s |
| N3 | Intent misroutes < 2% over 1,000+ questions | ✅ **0.00%** (1,193 questions) |
| N4 | No unhandled exception on any input (emoji, SQLi, Urdu, 500 chars, empty) | ✅ enforced by test |
| N5 | Runs on a student laptop, one double-click | ✅ `START_CAMPUS_AI.bat` |
| N6 | No secrets in the repository | ✅ `.env` git-ignored |

---

## 5. Out of scope (this phase)

* Writing to Firestore from the backend (the app owns that).
* Push notifications, attendance, grades, fee challans.
* Multi-campus support — data is CUI Attock only.
* Authentication of *users* — Firebase Auth handles that in the app; the backend
  only checks a shared API key.

---

## 6. Acceptance criteria

1. `pytest backend/tests -q` → **all pass** (currently 56).
2. `GET /health` reports `status: ok`, the active LLM provider and RAG doc count.
3. "What are BCS-1 classes on Monday?" returns real rows with **no API key set**.
4. "What is the capital of France?" is refused.
5. Uploading `timetable.pdf` yields 797 rows without dropping a cell.
