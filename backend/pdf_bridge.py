#!/usr/bin/env python3
"""
pdfplumber bridge — the Python half of the timetable-PDF upload fix.

The Node upload server (Frontend/server/index.js) used to convert every page
of the PDF to an image (pdf2pic → GraphicsMagick + Ghostscript) and OCR it with
Tesseract. On a normal Windows machine those native binaries are missing, so
*every* upload failed, and even when it worked the OCR text produced rows the
app could not render.

COMSATS timetable PDFs are real, text-based PDFs with ruled tables, so no OCR
is needed: pdfplumber reads the cells directly — fast (seconds, not minutes)
and far more accurate. The Node server now shells out to this script and only
falls back to OCR if this bridge finds nothing.

Usage
    python pdf_bridge.py <timetable.pdf> [--dept cs] [--out result.json]

Output (stdout, JSON — the ONLY thing printed on success):
    {
      "success": true,
      "engine": "pdfplumber",
      "pageCount": 12,
      "entryCount": 214,
      "lectureSlots": { "1": {"label","start","end"}, ... },
      "documents": [
        {
          "docId": "cs_sem6", "dept": "cs", "semester": 6,
          "roomMap": {...}, "displayRows": [...], "subjectsList": [...],
          "entryCount": 27
        }, ...
      ],
      "warnings": [...]
    }

Every failure is reported as {"success": false, "error": "..."} with exit
code 1, so the Node side never has to parse a stack trace.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

# Make sure sibling modules import when called from another working directory.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

DAY_SHORT = {
    "monday": "Mon", "mon": "Mon",
    "tuesday": "Tue", "tue": "Tue", "tues": "Tue",
    "wednesday": "Wed", "wed": "Wed",
    "thursday": "Thu", "thu": "Thu", "thur": "Thu", "thurs": "Thu",
    "friday": "Fri", "fri": "Fri",
    "saturday": "Sat", "sat": "Sat",
    "sunday": "Sun", "sun": "Sun",
}
DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

ROMAN = {
    "I": 1, "II": 2, "III": 3, "IV": 4,
    "V": 5, "VI": 6, "VII": 7, "VIII": 8,
}

DEPT_ALIASES = {
    "cs": "cs", "se": "se", "ai": "ai", "ee": "ee", "ce": "ce",
    "ba": "ba", "a&f": "af", "english": "english", "bda": "bda", "maths": "maths",
}


# ─── helpers ──────────────────────────────────────────────────────────────────

def normalise_day(raw: str) -> str | None:
    return DAY_SHORT.get(str(raw or "").strip().lower())


def normalise_room(raw: str) -> str:
    """'CS C. Lab 2' → 'Lab2', 'LT 3' → 'LT3' — matches the app's room ids."""
    room = re.sub(r"\s+", " ", str(raw or "")).strip()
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


def parse_semester_label(label: str, default_dept: str = "cs") -> tuple[str, int | None]:
    """'BS(CS)-VI' → ('cs', 6);  'BA(BA)-VII' → ('ba', 7)."""
    text = str(label or "")
    dept = default_dept
    m = re.search(r"[A-Z]{2}\s*\(?\s*([A-Za-z&]+)\s*\)?\s*[-–]", text)
    if m:
        dept = DEPT_ALIASES.get(m.group(1).strip().lower(), m.group(1).strip().lower())

    sem = None
    m = re.search(r"[-–]\s*([IVX]+)\s*$", text.strip(), re.IGNORECASE)
    if m:
        sem = ROMAN.get(m.group(1).upper())
    if sem is None:
        m = re.search(r"[-–]\s*(\d)\b", text)
        if m:
            sem = int(m.group(1))
    return dept, sem


def parse_time_slot(slot: str) -> tuple[str, str]:
    """'8:30-10:00' → ('08:30', '10:00')."""
    parts = re.split(r"\s*[-–]\s*", str(slot or "").strip())
    if len(parts) != 2:
        return "", ""
    return _pad_time(parts[0]), _pad_time(parts[1])


def _pad_time(t: str) -> str:
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*$", str(t or ""))
    if not m:
        return str(t or "").strip()
    return f"{int(m.group(1)):02d}:{m.group(2)}"


def to_minutes(hhmm: str) -> int:
    m = re.match(r"^(\d{1,2}):(\d{2})$", str(hhmm or ""))
    return int(m.group(1)) * 60 + int(m.group(2)) if m else 10 ** 6


def build_lecture_slots(entries: list[dict]) -> tuple[dict, dict]:
    """
    Number the distinct time slots found in the PDF chronologically.
    Returns (lectureSlots, slot_label → lecture number).
    """
    seen = {}
    for e in entries:
        start, end = parse_time_slot(e.get("time_slot", ""))
        if start and end:
            seen[e["time_slot"]] = (start, end)

    ordered = sorted(seen.items(), key=lambda kv: to_minutes(kv[1][0]))
    lecture_slots, index = {}, {}
    for n, (label, (start, end)) in enumerate(ordered, start=1):
        lecture_slots[str(n)] = {"label": f"Lecture {n}", "start": start, "end": end}
        index[label] = n
    return lecture_slots, index


# ─── document builders (shapes the app expects) ───────────────────────────────

def build_documents(entries: list[dict], lecture_index: dict, lecture_slots: dict,
                    default_dept: str) -> list[dict]:
    grouped: dict[tuple[str, int], list[dict]] = {}
    warnings: list[str] = []

    for e in entries:
        dept, sem = parse_semester_label(e.get("semester", ""), default_dept)
        if not sem:
            continue
        grouped.setdefault((dept, sem), []).append(e)

    documents = []
    for (dept, sem), sem_entries in sorted(grouped.items()):
        room_map: dict[str, list[dict]] = {}
        by_day: dict[str, list[dict]] = {}
        subjects: dict[str, dict] = {}

        for e in sem_entries:
            day = normalise_day(e.get("day", ""))
            if not day:
                continue
            n = lecture_index.get(e.get("time_slot", ""))
            slot = lecture_slots.get(str(n), {}) if n else {}
            start, end = slot.get("start", ""), slot.get("end", "")
            room = normalise_room(e.get("room", ""))
            subject = (e.get("subject") or "").strip()
            prof = (e.get("teacher") or "").strip()
            is_lab = bool(e.get("is_lab"))

            if room:
                room_map.setdefault(room, []).append({
                    "day": day, "lectureNum": n, "start": start, "end": end,
                    "subject": subject, "prof": prof, "dept": dept, "sem": sem,
                    "isLab": is_lab, "isMine": False,
                })

            by_day.setdefault(day, []).append({
                "n": n, "start": start, "end": end, "subject": subject,
                "prof": prof, "room": room, "dept": dept, "sem": sem,
                "isLab": is_lab, "mine": False,
            })

            if subject and subject not in subjects:
                subjects[subject] = {
                    "subject": subject, "prof": prof, "dept": dept,
                    "sem": sem, "isLab": is_lab,
                }

        display_rows = [
            {"day": d, "slots": sorted(by_day[d], key=lambda s: (s["n"] or 99, s["start"]))}
            for d in DAY_ORDER if d in by_day
        ]

        documents.append({
            "docId": f"{dept}_sem{sem}",
            "dept": dept,
            "semester": sem,
            "roomMap": room_map,
            "displayRows": display_rows,
            "subjectsList": list(subjects.values()),
            "entryCount": len(sem_entries),
        })

    if not documents:
        warnings.append("No semester could be identified in this PDF.")

    return documents


# ─── main ─────────────────────────────────────────────────────────────────────

def run(pdf_path: str, default_dept: str = "cs") -> dict:
    try:
        import pdfplumber  # noqa: F401  (imported for a clear error message)
    except ImportError:
        raise RuntimeError(
            "pdfplumber is not installed. Run:  pip install -r backend/requirements.txt"
        )

    from pdf_to_json import extract_entries

    entries, stats = extract_entries(pdf_path, verbose=False)
    lecture_slots, lecture_index = build_lecture_slots(entries)
    documents = build_documents(entries, lecture_index, lecture_slots, default_dept)

    warnings = list(stats.get("errors", []))
    if entries and not documents:
        warnings.append("Entries were found but no semester label could be parsed.")

    return {
        "success": bool(documents),
        "engine": "pdfplumber",
        "pageCount": stats.get("page_count", 0),
        "pagesWithSemester": stats.get("pages_with_semester", 0),
        "entryCount": len(entries),
        "lectureSlots": lecture_slots,
        "documents": documents,
        "warnings": warnings,
        "error": None if documents else (
            "No timetable tables could be read from this PDF. It may be a scanned "
            "image — the server will try OCR instead."
        ),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Extract a timetable PDF into app-ready JSON")
    ap.add_argument("pdf", help="path to the timetable PDF")
    ap.add_argument("--dept", default="cs", help="fallback department code (default: cs)")
    ap.add_argument("--out", help="also write the JSON to this file")
    args = ap.parse_args()

    try:
        result = run(args.pdf, args.dept)
    except Exception as e:  # noqa: BLE001 — always answer in JSON
        json.dump({"success": False, "engine": "pdfplumber", "error": str(e)}, sys.stdout)
        sys.stdout.write("\n")
        return 1

    payload = json.dumps(result, ensure_ascii=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(payload)
    sys.stdout.write(payload + "\n")
    return 0 if result["success"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
