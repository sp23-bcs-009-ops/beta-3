#!/usr/bin/env python3
"""
extract_for_upload.py — PDF ➜ app-ready timetable JSON (stdout).

Called by the Node upload server (Frontend/server/index.js) as the FIRST
strategy for a timetable PDF. The old server went straight to
pdf2pic + tesseract OCR, which needs GraphicsMagick and Ghostscript installed
natively — on a normal Windows machine they are missing, so every upload died
with "No pages could be converted".

COMSATS timetables are real text PDFs with ruled tables, so pdfplumber reads
the cells directly: seconds instead of minutes, and exact text instead of OCR
guesses. The heavy lifting is reused from pdf_to_json.py
(detect_semester_from_pdfplumber + parse_page_table, via extract_entries) so
the CLI extractor and the upload path can never drift apart.

Usage
    python extract_for_upload.py <timetable.pdf>

Stdout (exactly one JSON object)
    {
      "roomMap":      { "LT3": [ {day,start,end,subject,prof,sem}, ... ] },
      "displayRows":  [ {day, slots:[ {n,subject,prof,room,mine,sem} ]} ],
      "subjectsList": ["Linear Algebra", ...],
      "lectureSlots": { "1": {label,start,end}, ... },
      "entryCount":   661
    }

Errors are reported as {"error": "..."} with exit code 1, so the Node side
never has to parse a stack trace.
"""
from __future__ import annotations

import json
import os
import re
import sys

# Import siblings no matter which directory we were launched from.
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BACKEND_DIR)

# Fixed lecture slots of the COMSATS Attock timetable.
LECTURE_SLOTS = {
    "1": {"label": "Lecture 1", "start": "08:30", "end": "10:00"},
    "2": {"label": "Lecture 2", "start": "10:00", "end": "11:30"},
    "3": {"label": "Lecture 3", "start": "11:30", "end": "13:15"},
    "4": {"label": "Lecture 4", "start": "13:35", "end": "15:00"},
    "5": {"label": "Lecture 5", "start": "15:00", "end": "16:30"},
}

# "8:30-10:00" as printed in the PDF → lecture number above.
SLOT_TO_LECTURE = {
    "8:30-10:00": 1,
    "10:00-11:30": 2,
    "11:30-13:15": 3,
    "13:35-15:00": 4,
    "15:00-16:30": 5,
}

DAY_SHORT = {
    "monday": "Mon", "mon": "Mon",
    "tuesday": "Tue", "tue": "Tue", "tues": "Tue",
    "wednesday": "Wed", "wed": "Wed",
    "thursday": "Thu", "thu": "Thu", "thurs": "Thu",
    "friday": "Fri", "fri": "Fri",
    "saturday": "Sat", "sat": "Sat",
    "sunday": "Sun", "sun": "Sun",
}
DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

ROMAN = {"I": 1, "II": 2, "III": 3, "IV": 4, "V": 5, "VI": 6, "VII": 7, "VIII": 8}


def norm_time(value: str) -> str:
    """'8:30' → '08:30'. Anything unparseable is returned trimmed."""
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*$", str(value or ""))
    return f"{int(m.group(1)):02d}:{m.group(2)}" if m else str(value or "").strip()


def norm_day(value: str) -> str | None:
    return DAY_SHORT.get(str(value or "").strip().lower())


def norm_room(value: str) -> str:
    """'CS C. Lab 2' → 'Lab2', 'LT 3' → 'LT3' — the ids the app's map uses."""
    room = re.sub(r"\s+", " ", str(value or "")).strip()
    if not room:
        return ""
    m = re.search(r"\bLT\s*(\d+)", room, re.IGNORECASE)
    if m:
        return f"LT{m.group(1)}"
    m = re.search(r"(?:C\.?\s*)?Lab\s*(\d+)", room, re.IGNORECASE)
    if m:
        return f"Lab{m.group(1)}"
    m = re.search(r"\b(CR|LH)\s*(\d+)", room, re.IGNORECASE)
    if m:
        return f"{m.group(1).upper()}{m.group(2)}"
    return room


def semester_number(label: str) -> int | None:
    """'BS(CS)-VI' → 6."""
    text = str(label or "").strip()
    m = re.search(r"[-–]\s*([IVX]+)\s*$", text, re.IGNORECASE)
    if m:
        return ROMAN.get(m.group(1).upper())
    m = re.search(r"[-–]\s*(\d)\b", text)
    return int(m.group(1)) if m else None


def lecture_number(time_slot: str) -> int | None:
    key = re.sub(r"\s+", "", str(time_slot or "")).replace("–", "-")
    if key in SLOT_TO_LECTURE:
        return SLOT_TO_LECTURE[key]
    # Fall back to matching the start time against the fixed slots.
    start = norm_time(key.split("-")[0]) if "-" in key else ""
    for num, slot in LECTURE_SLOTS.items():
        if slot["start"] == start:
            return int(num)
    return None


def build_payload(entries: list[dict]) -> dict:
    room_map: dict[str, list[dict]] = {}
    by_day: dict[str, list[dict]] = {}
    subjects: list[str] = []
    seen_subjects: set[str] = set()
    counted = 0

    for entry in entries:
        day = norm_day(entry.get("day", ""))
        if not day:
            continue

        n = lecture_number(entry.get("time_slot", ""))
        slot = LECTURE_SLOTS.get(str(n), {}) if n else {}
        start = norm_time(slot.get("start", ""))
        end = norm_time(slot.get("end", ""))
        room = norm_room(entry.get("room", ""))
        subject = (entry.get("subject") or "").strip()
        prof = (entry.get("teacher") or "").strip()
        sem = semester_number(entry.get("semester", ""))
        counted += 1

        if room:
            room_map.setdefault(room, []).append({
                "day": day, "start": start, "end": end,
                "subject": subject, "prof": prof, "sem": sem,
            })

        by_day.setdefault(day, []).append({
            "n": n, "subject": subject, "prof": prof,
            "room": room, "mine": False, "sem": sem,
        })

        if subject and subject not in seen_subjects:
            seen_subjects.add(subject)
            subjects.append(subject)

    display_rows = [
        {
            "day": day,
            "slots": sorted(by_day[day], key=lambda s: (s["n"] if s["n"] else 99, s["subject"])),
        }
        for day in DAY_ORDER if day in by_day
    ]

    return {
        "roomMap": room_map,
        "displayRows": display_rows,
        "subjectsList": subjects,
        "lectureSlots": LECTURE_SLOTS,
        "entryCount": counted,
    }


def main() -> int:
    if len(sys.argv) < 2:
        json.dump({"error": "usage: extract_for_upload.py <timetable.pdf>"}, sys.stdout)
        return 1

    pdf_path = sys.argv[1]
    try:
        import pdfplumber  # noqa: F401  (imported here for a clear message)
    except ImportError:
        json.dump({"error": "pdfplumber is not installed. Run: pip install -r backend/requirements.txt"}, sys.stdout)
        return 1

    try:
        # extract_entries() runs detect_semester_from_pdfplumber() per page and
        # feeds each page's table through parse_page_table().
        from pdf_to_json import extract_entries

        entries, stats = extract_entries(pdf_path, verbose=False)
        payload = build_payload(entries)
    except FileNotFoundError:
        json.dump({"error": f"PDF not found: {pdf_path}"}, sys.stdout)
        return 1
    except Exception as exc:  # noqa: BLE001 — always answer in JSON
        json.dump({"error": f"{type(exc).__name__}: {exc}"}, sys.stdout)
        return 1

    if payload["entryCount"] == 0:
        json.dump({"error": "No timetable rows found (PDF may be scanned images)."}, sys.stdout)
        return 1

    payload["pageCount"] = stats.get("page_count", 0)
    json.dump(payload, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
