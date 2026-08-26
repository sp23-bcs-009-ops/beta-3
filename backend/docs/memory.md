# memory.md — Campus AI Backend

Working memory for AI coding sessions. **Read this first, update it last.**
Keep it short: current state, what changed, what is next. Delete stale detail.

---

## Current state — 18 Aug 2026

**Branch:** `arena/01a00fe5-beta-3` · **Repo:** `sp23-bcs-009-ops/beta-3` (public)
**Health:** `pytest backend/tests -q` → **56 passed** · `GET /health` → `ok`

| Metric | Value |
|---|---|
| Timetable entries | 797 (56 semesters, 119 teachers, 38 rooms, 230 subjects) |
| PDF cells dropped | **0** of 797 |
| Intent misroutes | **0.00%** over 1,193 generated questions |
| Knowledge chunks | 35 (from 19 official pages) |
| Backend LOC | ~4,270 across 14 Python files |

**Runs with no API key:** timetables, teachers, rooms, greetings/small talk,
COMSATS answers (quoted from ChromaDB with source links).
**Needs a key:** free-form chat only → `SET_API_KEY.bat` / `./set_api_key.sh`.

---

## Currently being worked on

Nothing in progress. Phase 7.1 and 7.2 are now covered by
`scripts/evaluate_chat.py`, which writes `docs/eval_report.md`.

**Next up (from `phases.md`):** 7.3 — manual audit of ~50 answers against the
printed timetable, then Phase 8 (production readiness).

### Running the evaluation

```bash
cd backend
python scripts/evaluate_chat.py                 # uses your configured provider
python scripts/evaluate_chat.py --limit 100     # quick smoke run

# no key at all (offline behaviour)
LLM_PROVIDER=groq GROQ_API_KEY= python scripts/evaluate_chat.py

# against the bundled mock model, incl. failure injection
python scripts/mock_llm_server.py --port 8770 --rate-limit 0.3 --fail-rate 0.2 &
GROQ_API_KEY=test GROQ_BASE_URL=http://127.0.0.1:8770/v1 python scripts/evaluate_chat.py
```

Exit code is 0 only when there are no exceptions, no empty answers, misroutes
< 2%, no broken refusals, no prompt leakage and no invented teachers/rooms — so
it can gate CI.

---

## What has been completed

### Phases 1–6 ✅ (see `phases.md` for the task-level breakdown)
Timetable engine · HTTP API · intent routing + memory · RAG/ChromaDB ·
LLM provider layer · hardening, ingestion and tests.

### Change log (newest first)

| Commit | What changed |
|---|---|
| `e30b83f` | COMSATS answers work with no key (dead RAG fallback fixed); `SET_API_KEY` scripts |
| `3bdfb66` | Greetings answered locally (no LLM); provider-aware failure messages |
| `6ea60a5` | **PDF parser rewrite** — 136 dropped cells → 0; 661 → 797 entries; memory 8 → 50 |
| `256a9dc` | Groq via OpenAI-compatible `base_url`; 3-tier upload; Campus Tools; launcher; 1,193-question suite; routing fixes; knowledge cache restored to 35 chunks |
| `06f06e5` | Expo Go readiness (frontend) |
| `0603be2` | First pass: Groq, pdfplumber bridge, Tools in My Page, proxy, launcher |
| `870f46c` | Imported Campus_AI source |

### Bugs found and fixed (do not reintroduce — see `rules.md`)

1. Greeting substring match — `"hi"` inside *history*/*chicken* whitelisted off-topic questions.
2. Off-topic keywords checked *after* the loose timetable shortcut → "capital of France" answered as a timetable.
3. `\b` after `)` in `ROOM_PATTERN` → `EE C.Lab (G)` invisible.
4. Teacher regex could not cross a full stop → every `Dr. M. Yousaf Khan` dropped (52 cells).
5. Subject codes on/glued to the teacher line → 64 cells dropped.
6. Untitled teachers (`Raheel Zaman`) → 20 cells dropped.
7. `_run_chain()` swallowed LLM errors → RAG fallback in `handle_comsats()` was dead code.
8. Empty scrape overwrote `comsats_knowledge.json` (35 chunks → 0).
9. Greetings required a cloud model → first message failed with no key.
10. Bare follow-ups ("and tomorrow?") fell through to the LLM instead of reusing the entity.

---

## Open questions / decisions taken

| Topic | Decision | Revisit when |
|---|---|---|
| Backend reading Firestore instead of JSON | **No.** JSON is a generated artifact; Firestore would need service-account creds and would break offline answers. The app owns Firestore. | A second campus or live edits are needed |
| Sessions in memory (500 max, lost on restart) | Acceptable for the FYP demo | Phase 8.2 |
| Hashing embedder instead of sentence-transformers | Keeps the image small and works offline | Answer quality complaints |
| Ship an API key in the repo | **Never** — repo is public, `.env` is git-ignored | — |

---

## Gotchas for the next session

* **Regenerating timetable JSON changes `ALL_TEACHERS`** → the 1,193-question
  corpus regenerates too. Always run the full suite after `python pdf_to_json.py`.
* Tests force `LLM_PROVIDER=groq` with an **empty** key so no network is touched;
  do not "fix" that.
* `backend/.venv`, `node_modules` and `.env` are not in git — rebuild with
  `START_CAMPUS_AI.bat` (or `./START_CAMPUS_AI.sh --check`).
* `chroma_db/` is regenerated on boot from `comsats_knowledge.json`; deleting it
  is safe, deleting the JSON is not.
* Ports: backend **8000**, upload server **3000**, Expo web **19006**.

---

## How to update this file

At the end of every working session, edit three things:

1. **Current state** — metrics if they moved, latest commit.
2. **Currently being worked on** — the file/task you stopped in, and why.
3. **Change log** — one row: commit + one sentence.

If you found a bug worth never repeating, add it to the list above **and** to
`rules.md §2`.
