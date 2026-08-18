# design.md — Campus AI Backend

For a backend, "design" is not colours and fonts — it is the **contract** the
app renders. This file defines that contract, then maps it to the app's theme so
backend output and UI stay in sync.

*(The literal Color / Fonts / Typography sections live in the frontend; §5 here
records only the values the backend's response keys drive.)*

---

## 1. API design language

### Naming

| Thing | Convention | Example |
|---|---|---|
| Routes | lowercase, hyphenless, plural resources | `/student-timetable`, `/today-classes/{class_name}` |
| JSON keys | `snake_case` from Python handlers | `class_name`, `available_classes`, `day_name` |
| Answer discriminator | `type` | `schedule`, `teacher_availability` |
| Env vars | `SCREAMING_SNAKE` | `GROQ_API_KEY`, `MEMORY_WINDOW` |
| Intents | short lowercase nouns | `timetable`, `room`, `off_topic` |

### Status codes

| Code | Used for |
|---|---|
| `200` | success — **including** "not found" answers that carry guidance |
| `401` | `X-API-Key` missing/invalid (only when `CAMPUS_AI_API_KEY` is set) |
| `422` | pydantic rejected the request body |
| `429` | rate limit (`20/minute`) exceeded |
| `500` | genuine server fault — should never be reachable from user input |

**Rule:** a question the assistant cannot answer is still a `200` with a helpful
answer. Do not use HTTP errors for conversational outcomes.

---

## 2. Response shapes

### `POST /ask`

```json
{ "answer": <string | object>, "intent": "timetable" }
```

`answer` is a **string** for conversation (greetings, refusals, RAG, errors) and
an **object** for data. Every object carries a `type` so the app can pick a
renderer. The twelve types in use:

| `type` | Meaning |
|---|---|
| `schedule` | classes for a class+day |
| `next_class` | the upcoming class |
| `teacher_availability` | free/busy slots for a teacher |
| `teacher_classes` · `teacher_next_class` | a teacher's lectures |
| `teacher_ambiguous` | several teachers matched — asks the user to choose |
| `teachers_free_now` | who is free right now |
| `room_availability` · `rooms_schedule` | room state |
| `class_rooms` · `class_teachers` · `subject_teachers` | lookups |

Example:

```json
{
  "answer": {
    "type": "schedule",
    "class": "BS(CS)-I",
    "day": "Monday",
    "classes": [
      { "subject": "Pre Calculus I", "teacher": "Dr. Muhammad Ozair",
        "room": "CR 4", "time": "8:30-10:00", "day": "Monday" }
    ]
  },
  "intent": "timetable"
}
```

### REST endpoints

```json
{ "success": true,  "data": { … } }
{ "success": false, "error": "Class 'XYZ' not found in timetable",
  "available_classes": ["BS(CS)-I", "…"] }
```

**Every failure carries the recovery path** — the valid options, or the command
to run. This is the single most important convention in the codebase.

### `GET /health`

```json
{ "status": "ok",
  "llm":  { "provider": "groq", "model": "llama-3.3-70b-versatile",
            "fallback": "llama-3.1-8b-instant", "key_configured": false },
  "rag":  { "collection": "comsats_knowledge", "documents": 35,
            "embedder": "hashing-fallback (offline)" },
  "auth_enabled": false, "rate_limit": "20/minute" }
```

`key_configured` is a boolean — **the key itself is never returned.**

---

## 3. Voice and tone of generated text

The backend writes user-facing prose, so it has a style:

* **Short, concrete, second person.** "Sir Kamran is free Friday 10:00–11:30."
* **Emoji as signposts, sparingly:** 📅 schedule · 👨‍🏫 teacher · 🚪 room ·
  🎓 COMSATS · ⚙️ setup needed · ⚠️ warning · ✓ success.
* **Refusals stay friendly and offer an alternative** (`REFUSAL` in `pipeline.py`).
* **Errors name the fix**, never "something went wrong".
* **No hedging.** If the data has no class, say there is none — never guess.
* **English only**, even when asked in Urdu/Roman-Urdu (system prompt rule).

---

## 4. System prompt design

Three prompts in `pipeline.py`, each with one job:

| Prompt | Job | Guard rails |
|---|---|---|
| `SYSTEM_PROMPT` | general chat | scope list, explicit refusal instruction, English only |
| `COMSATS_PROMPT` | phrase RAG results | answer only from context, cite the URL, no chatty openers |
| `REFUSAL` | fixed text | never LLM-generated, so it cannot drift |

Deterministic answers **never** pass through a prompt — a schedule is data, not
a generation.

---

## 5. Theme values the backend drives

The backend returns status keys; the app owns the palette. Keep these in sync
(`Frontend/src/constants/colors.js`):

| Backend value | App label | Light colour |
|---|---|---|
| `mine` | My Class | `#EF4444` |
| `arranged` | Arranged | `#F97316` |
| `occupied` | In Session | `#CA8A04` |
| `free` | Available | `#16A34A` |
| `issue` | Issue Reported | `#2563EB` |

Brand: `#3D2B8E` (purple), `#1A56B0` (blue), accent `#6C47D4`.
Typography, spacing and fonts are frontend concerns — see `Frontend/README.md`.

**Rule:** if you add a room/class state in the backend, add its colour and label
in `colors.js` in the same change, or the app renders an unstyled state.

---

## 6. Data contract with the upload server

`scripts/extract_for_upload.py` prints exactly one JSON object on stdout:

```json
{ "roomMap":      { "LT3": [ { "day": "Mon", "start": "08:30", "end": "10:00",
                              "subject": "…", "prof": "…", "sem": 6 } ] },
  "displayRows":  [ { "day": "Mon", "slots": [ { "n": 1, "subject": "…",
                              "prof": "…", "room": "LT3", "mine": false, "sem": 6 } ] } ],
  "subjectsList": ["…"],
  "lectureSlots": { "1": { "label": "Lecture 1", "start": "08:30", "end": "10:00" } },
  "entryCount":   797 }
```

Rules: times are always `HH:MM` (zero-padded); days are three letters (`Mon`);
rooms are normalised (`LT3`, `Lab2`, `CR4`); failures print `{"error": "..."}`
and exit `1`. Changing this shape breaks `Frontend/server/index.js` and
`useTimetable.js` — update all three together.

---

## 7. Lecture slots (fixed)

| # | Start | End |
|---|---|---|
| 1 | 08:30 | 10:00 |
| 2 | 10:00 | 11:30 |
| 3 | 11:30 | 13:15 |
| 4 | 13:35 | 15:00 |
| 5 | 15:00 | 16:30 |

Defined once in `scripts/extract_for_upload.py` and mirrored in the app's
`FALLBACK_LECTURE_SLOTS`. If the university changes the timings, change both.
