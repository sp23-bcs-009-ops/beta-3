"""
Large-scale routing regression: 1000+ generated questions through the real
pipeline, built from the actual timetable data (every teacher, class and room).

What it protects
    1. Zero exceptions      — no question may raise, however malformed.
    2. Zero empty answers   — every question gets usable content back.
    3. < 2% intent misroutes — the router must send questions to the right
                               handler (this is what regressed when
                               "what is the capital of France" was answered
                               as a timetable query).

The LLM is deliberately unreachable here: LLM_PROVIDER=groq with an empty key
makes get_chat_model() raise immediately, so the suite is fast, offline and
deterministic while still exercising the real routing + fallback text.
"""
import os
import random
import re
import sys
from collections import Counter
from pathlib import Path

import pytest

# ── Force an offline, deterministic LLM before anything imports config ──────
os.environ["LLM_PROVIDER"] = "groq"
os.environ["GROQ_API_KEY"] = ""
os.environ["KNOWLEDGE_MAX_AGE_DAYS"] = "0"   # never trigger a scrape in tests

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import timetable_service as tt            # noqa: E402
from pipeline import answer_question      # noqa: E402

random.seed(20260817)                     # reproducible sample selection

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]
SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"]

TEACHERS = sorted(tt.ALL_TEACHERS)
CLASSES = sorted(tt.TIMETABLE.keys())
ROOMS = sorted(tt.ALL_ROOMS)

# Intent groups the router may legitimately choose for each template.
TEACHER_INTENTS = {"teacher", "teacher_secondary"}
TIMETABLE_INTENTS = {"timetable"}
ROOM_INTENTS = {"room", "rooms_all", "room_unknown"}
COMSATS_INTENTS = {"comsats_info"}
GREETING_INTENTS = {"general"}
OFFTOPIC_INTENTS = {"off_topic"}


def _short_name(teacher: str) -> str:
    """'Dr. Khalid Awan' → 'Khalid Awan' (how students actually type it)."""
    return re.sub(r"^(Dr\.|Mr\.|Ms\.|Mrs\.|Prof\.)\s*", "", teacher).strip()


def _typo(text: str) -> str:
    """Swap two adjacent characters in the middle of a longish word."""
    words = text.split()
    for i, w in enumerate(words):
        if len(w) >= 6 and w.isalpha():
            j = len(w) // 2
            words[i] = w[:j - 1] + w[j] + w[j - 1] + w[j + 1:]
            break
    return " ".join(words)


def build_questions():
    """Returns [(question, allowed_intents_or_None, session_id)]."""
    cases = []

    # ── 1. Teacher availability (every teacher, several phrasings) ──────────
    teacher_templates = [
        "Is {t} free on {day}?",
        "When is {t} available on {day}?",
        "Show me {t} schedule",
        "What classes does {t} teach on {day}?",
        "Is sir {short} busy on {day}?",
    ]
    for i, teacher in enumerate(TEACHERS):
        for k, template in enumerate(teacher_templates):
            cases.append((
                template.format(t=teacher, short=_short_name(teacher), day=DAYS[(i + k) % len(DAYS)]),
                TEACHER_INTENTS,
                f"t{i}",
            ))

    # ── 2. Class schedules (every class) ────────────────────────────────────
    class_templates = [
        "What are {c} classes on {day}?",
        "{c} timetable for {day}",
        "Show me the schedule of {c}",
        "Does {c} have any lecture on {day}?",
    ]
    for i, cls in enumerate(CLASSES):
        for k, template in enumerate(class_templates):
            cases.append((
                template.format(c=cls, day=DAYS[(i + k) % len(DAYS)]),
                TIMETABLE_INTENTS,
                f"c{i}",
            ))

    # ── 3. Class aliases students actually type ─────────────────────────────
    aliases = []
    for sem_word, roman in [("1", "I"), ("2", "II"), ("3", "III"), ("4", "IV"),
                            ("5", "V"), ("6", "VI"), ("7", "VII"), ("8", "VIII")]:
        aliases += [
            f"bcs-{sem_word} timetable",
            f"BCS {sem_word} classes on Monday",
            f"cs sem {sem_word} schedule",
            f"bsse-{sem_word} timetable",
            f"se semester {sem_word} classes today",
            f"BS(CS)-{roman} schedule for Tuesday",
        ]
    for i, alias in enumerate(aliases):
        cases.append((alias, TIMETABLE_INTENTS, f"a{i}"))

    # ── 4. Rooms (every room) ───────────────────────────────────────────────
    room_templates = [
        "Is {r} free right now?",
        "What class is in {r} today?",
        "Who is teaching in {r} on {day}?",
        "{r} schedule",
    ]
    for i, room in enumerate(ROOMS):
        for k, template in enumerate(room_templates):
            cases.append((
                template.format(r=room, day=DAYS[(i + k) % len(DAYS)]),
                ROOM_INTENTS,
                f"r{i}",
            ))
    for phrase in ["which rooms are free now", "show all rooms availability",
                   "list available rooms", "room usage today"]:
        cases.append((phrase, ROOM_INTENTS, "rall"))

    # ── 5. COMSATS information ──────────────────────────────────────────────
    comsats = [
        "What are the COMSATS campuses?",
        "Tell me about COMSATS admissions",
        "COMSATS University fee structure",
        "How do I apply to COMSATS?",
        "What programs does COMSATS offer?",
        "COMSATS Attock campus contact",
        "Is COMSATS a public university?",
        "COMSATS scholarship information",
        "comsats admission deadline",
        "about comsats university islamabad",
    ]
    for i, q in enumerate(comsats):
        cases.append((q, COMSATS_INTENTS, f"k{i}"))

    # ── 6. Greetings / small talk ───────────────────────────────────────────
    greetings = [
        "hello", "hi", "hey there", "good morning", "good evening",
        "assalam o alaikum", "how are you", "thanks", "thank you very much",
        "bye", "goodbye", "salam",
    ]
    for i, q in enumerate(greetings):
        cases.append((q, GREETING_INTENTS, f"g{i}"))

    # ── 7. Off-topic (must be refused, not answered) ────────────────────────
    offtopic = [
        "what is the capital of France",
        "tell me about cats",
        "who invented the telephone",
        "write a poem about winter",
        "what is the weather today",
        "give me a chicken biryani recipe",
        "who won the cricket match yesterday",
        "explain photosynthesis",
        "tell me a joke",
        "what is the biography of Dr. Khalid Awan",
        "what is the age of Mr. Usman Anwar",
        "recommend a movie to watch",
        "how do I fix a null pointer exception in java",
        "what is the history of the Mughal empire",
        "who is the president of the United States",
        "sing me a song",
    ]
    for i, q in enumerate(offtopic):
        cases.append((q, OFFTOPIC_INTENTS, f"o{i}"))

    # ── 8. Typos on real entities ───────────────────────────────────────────
    for i, teacher in enumerate(TEACHERS[:40]):
        cases.append((_typo(f"Is {teacher} free on Monday?"), None, f"ty{i}"))
    for i, cls in enumerate(CLASSES[:30]):
        cases.append((_typo(f"{cls} timetable for Tuesday"), None, f"tc{i}"))

    # ── 9. Edge cases — must not crash, must answer something ───────────────
    edge = [
        "",
        "   ",
        "?",
        "🎓",
        "😀😀😀😀",
        "'; DROP TABLE users; --",
        "1 OR 1=1",
        "<script>alert('xss')</script>",
        "SELECT * FROM timetable WHERE 1=1",
        "میرا ٹائم ٹیبل کیا ہے",
        "کل کی کلاس کب ہے",
        "aaaa" * 125,                      # 500 characters
        "x" * 500,
        "\n\n\t\t",
        "1234567890",
        "!!!???...",
        "NULL",
        "undefined",
        "{}",
        "[]",
    ]
    for i, q in enumerate(edge):
        cases.append((q, None, f"e{i}"))

    # ── 10. Follow-up pairs (entity carried by session memory) ──────────────
    followups = []
    for i, teacher in enumerate(TEACHERS[:25]):
        sid = f"f-t{i}"
        followups.append((f"Is {teacher} free on Monday?", TEACHER_INTENTS, sid))
        followups.append(("and tomorrow?", TEACHER_INTENTS, sid))
    for i, cls in enumerate(CLASSES[:25]):
        sid = f"f-c{i}"
        followups.append((f"What are {cls} classes on Monday?", TIMETABLE_INTENTS, sid))
        followups.append(("what about Tuesday?", TIMETABLE_INTENTS, sid))
    cases.extend(followups)

    return cases


QUESTIONS = build_questions()


def _is_empty(answer) -> bool:
    if answer is None:
        return True
    if isinstance(answer, str):
        return not answer.strip()
    if isinstance(answer, (list, dict, tuple, set)):
        return len(answer) == 0
    return False


@pytest.fixture(scope="module")
def results():
    """Run every question once; later tests assert over the same run."""
    out = []
    for question, expected, session in QUESTIONS:
        try:
            res = answer_question(question, session_id=session)
            out.append({
                "q": question, "expected": expected, "session": session,
                "intent": res.get("intent"), "answer": res.get("answer"),
                "error": None,
            })
        except Exception as exc:  # noqa: BLE001 — that is what we are testing
            out.append({
                "q": question, "expected": expected, "session": session,
                "intent": None, "answer": None, "error": f"{type(exc).__name__}: {exc}",
            })
    return out


def test_corpus_is_large_enough():
    assert len(QUESTIONS) >= 1000, f"only {len(QUESTIONS)} questions generated"


def test_no_exceptions(results):
    failures = [(r["q"][:70], r["error"]) for r in results if r["error"]]
    assert not failures, f"{len(failures)} question(s) raised:\n" + "\n".join(
        f"  {q!r} → {e}" for q, e in failures[:15]
    )


def test_no_empty_answers(results):
    empties = [r["q"][:70] for r in results if _is_empty(r["answer"])]
    assert not empties, f"{len(empties)} empty answer(s), e.g. {empties[:10]}"


def test_intent_misroute_rate_under_2_percent(results):
    checked = [r for r in results if r["expected"]]
    misroutes = [r for r in checked if r["intent"] not in r["expected"]]
    rate = len(misroutes) / len(checked) * 100

    by_kind = Counter(
        f"{sorted(r['expected'])} → {r['intent']}" for r in misroutes
    )
    detail = "\n".join(f"  {k}: {v}" for k, v in by_kind.most_common(10))
    samples = "\n".join(f"  {r['q'][:70]!r} → {r['intent']}" for r in misroutes[:10])

    assert rate < 2.0, (
        f"{len(misroutes)}/{len(checked)} misrouted ({rate:.2f}%)\n"
        f"top patterns:\n{detail}\nexamples:\n{samples}"
    )


def test_off_topic_questions_are_refused(results):
    """The specific regression: general-knowledge must not become timetable."""
    bad = [
        r["q"] for r in results
        if r["expected"] == OFFTOPIC_INTENTS and r["intent"] != "off_topic"
    ]
    assert not bad, f"{len(bad)} off-topic question(s) were answered: {bad[:8]}"


def test_followups_reuse_previous_entity(results):
    """'and tomorrow?' must stay on the previous intent, not fall to general."""
    followups = [r for r in results if r["q"] in ("and tomorrow?", "what about Tuesday?")]
    assert followups, "no follow-up cases were generated"
    dropped = [r for r in followups if r["intent"] == "general"]
    assert not dropped, f"{len(dropped)}/{len(followups)} follow-ups fell through to the LLM path"


def test_greetings_never_depend_on_the_llm(results):
    """
    "Hello!" must answer instantly with no API key configured.

    Regression: greetings went down the LLM path, so with no key (or Ollama not
    installed) the very first message a user sent came back as
    "I couldn't reach the AI model just now".
    """
    llm_failure_markers = (
        "couldn't reach", "isn't configured", "No AI model is set up",
        "temporarily unavailable", "rate-limited",
    )
    greeted = [r for r in results if r["expected"] == GREETING_INTENTS]
    assert greeted, "no greeting cases generated"

    broken = [
        (r["q"], str(r["answer"])[:60])
        for r in greeted
        if any(m.lower() in str(r["answer"]).lower() for m in llm_failure_markers)
    ]
    assert not broken, f"{len(broken)} greeting(s) fell through to the LLM: {broken[:5]}"


def test_small_talk_reply_is_helpful():
    """Greeting answers should also say what the assistant can do."""
    from pipeline import small_talk_reply

    for q in ["Hello!", "hi", "assalam o alaikum", "what can you do", "who are you"]:
        reply = small_talk_reply(q)
        assert reply, f"no canned reply for {q!r}"
    assert "Class schedules" in small_talk_reply("Hello!")
    assert small_talk_reply("What are BCS-1 classes on Monday?") is None


def test_comsats_answers_work_without_an_llm(results):
    """
    COMSATS questions must answer from ChromaDB even with no API key.

    Regression: handle_comsats() had a RAG fallback, but _run_chain() swallowed
    the failure and returned an apology, so the retrieved pages were thrown
    away and the user got "No AI model is set up" instead of real content.
    """
    comsats = [r for r in results if r["expected"] == COMSATS_INTENTS]
    assert comsats, "no COMSATS cases generated"

    apologies = [
        r["q"] for r in comsats
        if "no ai model" in str(r["answer"]).lower()
        or "isn't configured" in str(r["answer"]).lower()
    ]
    assert not apologies, (
        f"{len(apologies)}/{len(comsats)} COMSATS questions returned an apology "
        f"instead of website content: {apologies[:5]}"
    )

    # Every answer should carry something citable or substantive.
    thin = [r["q"] for r in comsats if len(str(r["answer"]).strip()) < 40]
    assert not thin, f"answers too thin: {thin[:5]}"
