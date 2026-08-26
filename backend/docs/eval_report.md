# Chatbot evaluation report

- **Generated:** 2026-08-18 18:52:22
- **Provider:** `groq` · model `llama-3.3-70b-versatile` · key configured: `True`
- **Questions:** 1251
- **Wall time:** 5.8s

## Headline

| Metric | Result | Target |
|---|---|---|
| Exceptions | 0 | 0 |
| Empty answers | 0 | 0 |
| Intent misroutes | 0/1161 (0.00%) | < 2% |
| Refusal broken | 0 | 0 |
| Unknown teacher/room invented | 0/0 | 0 |
| Prompt leakage | 0 | 0 |
| Non-English answers | 2 | 0 |
| LLM unavailable replies | 0 | 0 with a key |

## Latency

| Path | Count | Mean | p50 | p95 | Max |
|---|---|---|---|---|---|
| Offline (timetable/rooms/refusals) | 1212 | 2 ms | 2 ms | 2 ms | 4 ms |
| Model-backed (chat, COMSATS) | 39 | 88 ms | 2 ms | 130 ms | 1138 ms |
| All questions | 1251 | 5 ms | 2 ms | 3 ms | 1138 ms |

LLM answer cache: 0 hits / 19 misses

## Per intent

| Intent | Questions | Mean latency |
|---|---|---|
| `teacher` | 685 | 2 ms |
| `timetable` | 353 | 2 ms |
| `room` | 152 | 1 ms |
| `general` | 29 | 74 ms |
| `off_topic` | 17 | 2 ms |
| `comsats_info` | 10 | 128 ms |
| `rooms_all` | 4 | 2 ms |
| `teacher_secondary` | 1 | 2 ms |

## Problems (2)

| Question | Intent | Flags |
|---|---|---|
| `میرا ٹائم ٹیبل کیا ہے` | general | non_english |
| `کل کی کلاس کب ہے` | general | non_english |
