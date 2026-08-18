# rules.md — Campus AI Backend

Engineering rules for anyone (human or AI) editing `backend/`.
These are not style preferences: each one exists because breaking it has already
caused a bug in this project.

---

## 1. What to use

### Libraries (already chosen — do not add alternatives)

| Need | Use | Never use instead |
|---|---|---|
| HTTP | FastAPI + pydantic | Flask, Django, bare ASGI |
| PDF tables | **pdfplumber** | pdf2pic + OCR, PyPDF2, camelot |
| Fuzzy names | **rapidfuzz** | fuzzywuzzy, difflib, Levenshtein |
| Vectors | **chromadb** (embedded) | Pinecone, FAISS, a Chroma server |
| LLM | **langchain-openai** (`base_url` for Groq), **langchain-ollama** | raw `openai`, `groq`, `requests` to an LLM |
| Limits | **slowapi** | hand-rolled counters |
| Tests | **pytest** | unittest, nose |

Adding a dependency needs a reason that survives this question: *does it still
work on a student laptop with no internet and no admin rights?*

### Patterns to follow

* **Env-driven config only.** Read settings from `config.settings`, never
  `os.getenv` scattered through modules, and never hard-code a URL, port or model.
* **Deterministic first, LLM last.** If a question can be answered from parsed
  data, answer it there. The LLM is for phrasing and open chat only.
* **Every handler returns something useful.** No `None`, no empty string, no
  raw exception text.
* **One source of truth for parsing.** `extract_entries()` in `pdf_to_json.py`
  is used by both the CLI and the upload path. Do not write a second parser.
* **Structured answers stay structured.** Timetable handlers return dicts; the
  app renders them. Do not stringify them in the backend.
* **Type hints on public functions**, docstrings that say *why*, not *what*.

---

## 2. What to avoid

### Hard rules — these have all bitten us

1. **Never let a failed refresh overwrite good data.**
   A blocked scrape once rewrote `comsats_knowledge.json` with
   `chunk_count: 0` and the RAG went silently blank.
   → `refresh_comsats_knowledge()` keeps the previous cache when it gets 0 chunks.

2. **Never substring-match short keywords.**
   `"hi" in text` matched **hi**story and c**hi**cken, which whitelisted
   off-topic questions as greetings.
   → Use `\b` word boundaries (`_GREETING_RE`).

3. **Never end a regex alternation in `\b` after a bracket.**
   `...|APL)\b` can never match after `)`, so `EE C.Lab (G)` was invisible and
   its classes were dropped.
   → Use `(?!\w)`.

4. **Never require a rigid name shape.**
   `[A-Z][a-zA-Z\s()]+` cannot cross a full stop, so every
   `Dr. M. Yousaf Khan` was dropped — 52 cells.
   → Allow initials, hyphens, `(Visiting)`, and titles glued to subject codes.

5. **Never swallow an exception a caller could handle better.**
   `_run_chain()` caught LLM errors and returned an apology, which made the RAG
   fallback in `handle_comsats()` unreachable dead code.
   → `_invoke_chain()` raises `LLMUnavailable`; `_run_chain()` degrades. Callers
   with a real fallback use the raising variant.

6. **Never assume one cell = one class.**
   Cells can contain two subjects, two teachers and two rooms.
   → `parse_cell_entries()` returns a **list**.

7. **Never say "try again in a moment" for a permanent problem.**
   If no key is configured, waiting never helps.
   → `_llm_failure_message()` distinguishes not-configured / not-pulled /
   401 / 429 / network.

8. **Never commit a secret.** `.env` is git-ignored and this repo is **public**.
   Keys are set with `SET_API_KEY.bat` / `set_api_key.sh`. `/health` reports
   `key_configured: true|false` — never the key.

9. **Never regenerate the timetable JSON without running the tests.**
   `timetable_data.json` feeds `ALL_TEACHERS`, class aliases and the 1,193-question
   sweep. Regenerate, then `pytest tests -q`.

10. **Never widen `_OFF_TOPIC_KEYWORDS` carelessly.**
    Words like *math*, *code*, *error* are also real subjects. Hard keywords
    refuse outright; soft (subject-like) keywords only refuse when the sentence
    has no scheduling signal.

### Error-handling policy

| Situation | Response |
|---|---|
| Bad input (empty, emoji, SQLi, 500 chars) | normal answer path, never a 500 |
| Unknown class/teacher/room | helpful message listing valid options |
| LLM unreachable | explain the actual cause + what still works |
| Firestore/network down (upload server) | keep the parse, report `firestore:false` |
| Missing API key with auth enabled | `401` with a clear `detail` |
| Rate limit exceeded | slowapi `429` |

Rule of thumb: **an error message must name the fix.** "Server error" is a bug.

---

## 3. Boundaries for AI coding agents

**Allowed without asking**
* Fix a bug covered by a failing test; add tests.
* Add a handler/intent, following the existing shape.
* Improve messages, docstrings, docs in `backend/docs/`.
* Regenerate timetable JSON from a new PDF **and** re-run the suite.

**Ask first**
* Adding or removing a dependency in `requirements.txt`.
* Changing a response shape the app already consumes (`/ask`, `/student-timetable`).
* Moving data to Firestore/SQL, or making the backend require network at boot.
* Changing default ports (8000 / 3000 / 19006) or env variable names.
* Deleting a test, or relaxing a threshold (misroutes < 2%, zero dropped cells).

**Never**
* Commit `.env`, an API key, or a Firebase service-account file.
* Weaken the off-topic refusal to "be more helpful".
* Invent timetable data — if it is not in the parsed JSON, say so.
* Reformat a whole file to satisfy a linter (drowns real diffs).
* Push to `main` — work on the session branch and open a PR.

---

## 4. Definition of done

A backend change is done when **all** of these hold:

1. `pytest backend/tests -q` passes (56 tests today, never fewer).
2. `GET /health` returns `status: ok`.
3. The feature works with **no API key set**, or degrades with a message that
   names the fix.
4. New behaviour has a test that fails without the change.
5. Docs in `backend/docs/` are updated if behaviour or structure changed.
6. `memory.md` is updated with what changed and what is next.
