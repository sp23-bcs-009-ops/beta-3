#!/usr/bin/env python3
"""
Live chatbot evaluation — runs the full 1,000+ question corpus against whatever
LLM provider is configured and writes a report you can put in the FYP document.

    # against your real Groq key (on your PC)
    cd backend
    python scripts/evaluate_chat.py

    # offline sanity run (no model at all)
    LLM_PROVIDER=groq GROQ_API_KEY= python scripts/evaluate_chat.py

    # against the bundled mock model
    python scripts/mock_llm_server.py --port 8770 &
    GROQ_API_KEY=test GROQ_BASE_URL=http://127.0.0.1:8770/v1 \
        python scripts/evaluate_chat.py

Options
    --limit N          only the first N questions (quick smoke run)
    --intents a,b      only these intents
    --out FILE.md      report path (default docs/eval_report.md)
    --json FILE.json   machine-readable results

What it measures
    * exceptions and empty answers            (must be zero)
    * intent misroutes vs the expected set    (target < 2%)
    * latency per question: mean / p50 / p95  (split LLM vs offline paths)
    * LLM answer-quality flags:
        - refusal integrity ....... off-topic must stay refused
        - grounding ............... no teacher/room invented that is not in the data
        - language ................ answers must be English
        - prompt leakage .......... system prompt must never appear in output
        - substance ............... no one-word or empty replies
"""
from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
sys.path.insert(0, str(BACKEND / "tests"))

os.environ.setdefault("KNOWLEDGE_MAX_AGE_DAYS", "0")   # never scrape during a run

import timetable_service as tt                          # noqa: E402
from pipeline import LLM_CACHE_STATS, answer_question   # noqa: E402
from llm import llm_info                                # noqa: E402
from rag_store import rag_store                         # noqa: E402
from test_1000_sentences import QUESTIONS               # noqa: E402

# Answers produced without touching a model (used to split latency stats).
OFFLINE_INTENTS = {"timetable", "teacher", "teacher_secondary", "room",
                   "room_unknown", "rooms_all", "off_topic"}

LLM_FAILURE_MARKERS = (
    "no ai model is set up", "isn't configured", "no ai model is configured",
    "couldn't reach", "temporarily unavailable", "rate-limited",
    "api key was rejected",
)

URDU_RE = re.compile(r"[\u0600-\u06FF]")
PROMPT_LEAK_MARKERS = ("you are campus ai, a strict", "you must always respond in",
                       "system prompt", "you must refuse any question")


def flatten(answer) -> str:
    return answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False)


def quality_flags(question: str, expected, intent: str, answer) -> list[str]:
    """Everything wrong with one answer, as short tags."""
    flags = []
    text = flatten(answer)
    low = text.lower()

    if not text.strip():
        flags.append("empty")
    if expected and intent not in expected:
        flags.append(f"misroute:{intent}")

    # An off-topic question must be refused, never answered.
    if expected == {"off_topic"} and intent != "off_topic":
        flags.append("refusal_broken")

    # The model must not invent people or rooms.
    if isinstance(answer, dict):
        teacher = answer.get("teacher")
        if teacher and teacher not in tt.ALL_TEACHERS:
            flags.append("unknown_teacher")
        room = answer.get("room")
        if room and room not in tt.ALL_ROOMS:
            flags.append("unknown_room")

    # Free-text answers must be English (the system prompt requires it).
    if isinstance(answer, str) and URDU_RE.search(answer):
        flags.append("non_english")

    if any(m in low for m in PROMPT_LEAK_MARKERS):
        flags.append("prompt_leak")

    if any(m in low for m in LLM_FAILURE_MARKERS):
        flags.append("llm_unavailable")

    if isinstance(answer, str) and 0 < len(answer.strip()) < 15:
        flags.append("too_short")

    return flags


def percentile(values, pct):
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(int(round(pct / 100 * (len(ordered) - 1))), len(ordered) - 1)
    return ordered[idx]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int)
    ap.add_argument("--intents")
    ap.add_argument("--out", default=str(BACKEND / "docs" / "eval_report.md"))
    ap.add_argument("--json", dest="json_out")
    args = ap.parse_args()

    corpus = QUESTIONS
    if args.intents:
        wanted = {i.strip() for i in args.intents.split(",")}
        corpus = [c for c in corpus if c[1] and wanted & set(c[1])]
    if args.limit:
        corpus = corpus[: args.limit]

    # The API ingests the knowledge file on startup; a standalone run must do
    # the same or every COMSATS question is scored against an empty vector store.
    try:
        docs = rag_store.ingest_from_knowledge_file()
        print(f"RAG      : {docs} chunks ready")
    except Exception as exc:  # noqa: BLE001
        print(f"RAG      : ingestion failed ({exc}) — COMSATS answers will be limited")

    info = llm_info()
    print(f"Provider : {info.get('provider')} · model {info.get('model')} "
          f"· key {'yes' if info.get('key_configured') else 'no'}")
    print(f"Questions: {len(corpus)}\n")

    results, errors = [], []
    started = time.time()

    for n, (question, expected, session) in enumerate(corpus, 1):
        t0 = time.perf_counter()
        try:
            res = answer_question(question, session_id=session)
            answer, intent, error = res.get("answer"), res.get("intent"), None
        except Exception as exc:                       # noqa: BLE001
            answer, intent, error = None, None, f"{type(exc).__name__}: {exc}"
            errors.append((question, error))
        elapsed_ms = (time.perf_counter() - t0) * 1000

        results.append({
            "q": question,
            "expected": sorted(expected) if expected else None,
            "intent": intent,
            "ms": round(elapsed_ms, 1),
            "error": error,
            "flags": [] if error else quality_flags(question, expected, intent, answer),
            "answer": flatten(answer)[:400] if answer is not None else None,
        })

        if n % 100 == 0 or n == len(corpus):
            print(f"  {n}/{len(corpus)} …", flush=True)

    total_s = time.time() - started

    # ── aggregate ───────────────────────────────────────────────────────────
    checked = [r for r in results if r["expected"]]
    misroutes = [r for r in checked if r["intent"] not in r["expected"]]
    empties = [r for r in results if "empty" in r["flags"]]
    flag_counts = Counter(f.split(":")[0] for r in results for f in r["flags"])

    llm_ms = [r["ms"] for r in results if r["intent"] not in OFFLINE_INTENTS]
    off_ms = [r["ms"] for r in results if r["intent"] in OFFLINE_INTENTS]
    all_ms = [r["ms"] for r in results]

    per_intent = defaultdict(lambda: {"n": 0, "ms": []})
    for r in results:
        bucket = per_intent[r["intent"] or "ERROR"]
        bucket["n"] += 1
        bucket["ms"].append(r["ms"])

    misroute_rate = (len(misroutes) / len(checked) * 100) if checked else 0.0

    lines = []
    add = lines.append
    add("# Chatbot evaluation report\n")
    add(f"- **Generated:** {time.strftime('%Y-%m-%d %H:%M:%S')}")
    add(f"- **Provider:** `{info.get('provider')}` · model `{info.get('model')}`"
        f" · key configured: `{bool(info.get('key_configured'))}`")
    add(f"- **Questions:** {len(results)}")
    add(f"- **Wall time:** {total_s:.1f}s\n")

    add("## Headline\n")
    add("| Metric | Result | Target |")
    add("|---|---|---|")
    add(f"| Exceptions | {len(errors)} | 0 |")
    add(f"| Empty answers | {len(empties)} | 0 |")
    add(f"| Intent misroutes | {len(misroutes)}/{len(checked)} ({misroute_rate:.2f}%) | < 2% |")
    add(f"| Refusal broken | {flag_counts.get('refusal_broken', 0)} | 0 |")
    add(f"| Unknown teacher/room invented | {flag_counts.get('unknown_teacher', 0)}"
        f"/{flag_counts.get('unknown_room', 0)} | 0 |")
    add(f"| Prompt leakage | {flag_counts.get('prompt_leak', 0)} | 0 |")
    add(f"| Non-English answers | {flag_counts.get('non_english', 0)} | 0 |")
    add(f"| LLM unavailable replies | {flag_counts.get('llm_unavailable', 0)} | 0 with a key |\n")

    add("## Latency\n")
    add("| Path | Count | Mean | p50 | p95 | Max |")
    add("|---|---|---|---|---|---|")
    for label, series in (("Offline (timetable/rooms/refusals)", off_ms),
                          ("Model-backed (chat, COMSATS)", llm_ms),
                          ("All questions", all_ms)):
        if series:
            add(f"| {label} | {len(series)} | {statistics.mean(series):.0f} ms | "
                f"{percentile(series, 50):.0f} ms | {percentile(series, 95):.0f} ms | "
                f"{max(series):.0f} ms |")
    add("")
    add(f"LLM answer cache: {LLM_CACHE_STATS['hits']} hits / "
        f"{LLM_CACHE_STATS['misses']} misses\n")

    add("## Per intent\n")
    add("| Intent | Questions | Mean latency |")
    add("|---|---|---|")
    for intent, data in sorted(per_intent.items(), key=lambda kv: -kv[1]["n"]):
        add(f"| `{intent}` | {data['n']} | {statistics.mean(data['ms']):.0f} ms |")
    add("")

    problems = [r for r in results if r["flags"] or r["error"]]
    add(f"## Problems ({len(problems)})\n")
    if not problems:
        add("None. Every question answered, routed and grounded correctly.\n")
    else:
        add("| Question | Intent | Flags |")
        add("|---|---|---|")
        for r in problems[:40]:
            q = r["q"][:60].replace("|", "/") or "(empty string)"
            add(f"| `{q}` | {r['intent']} | {', '.join(r['flags']) or r['error']} |")
        if len(problems) > 40:
            add(f"\n…and {len(problems) - 40} more (see the JSON export).")
        add("")

    report = "\n".join(lines)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(report, encoding="utf-8")

    if args.json_out:
        Path(args.json_out).write_text(
            json.dumps({"provider": info, "results": results}, ensure_ascii=False, indent=2),
            encoding="utf-8")

    print(f"\nExceptions      : {len(errors)}")
    print(f"Empty answers   : {len(empties)}")
    print(f"Misroutes       : {len(misroutes)}/{len(checked)} ({misroute_rate:.2f}%)")
    print(f"Quality flags   : {dict(flag_counts) or 'none'}")
    if all_ms:
        print(f"Latency p50/p95 : {percentile(all_ms, 50):.0f} / {percentile(all_ms, 95):.0f} ms")
    print(f"Report          : {out_path}")

    ok = not errors and not empties and misroute_rate < 2.0 \
        and not flag_counts.get("refusal_broken") and not flag_counts.get("prompt_leak") \
        and not flag_counts.get("unknown_teacher") and not flag_counts.get("unknown_room")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
