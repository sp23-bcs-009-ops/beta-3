import pdfplumber
import json
import os
import re

# ─── CONFIG ───────────────────────────────────────────────────────────────────
PDF_PATH       = os.path.join(os.path.dirname(__file__), "timetable.pdf")
OUTPUT_JSON    = os.path.join(os.path.dirname(__file__), "timetable_data.json")
OUTPUT_FLAT    = os.path.join(os.path.dirname(__file__), "timetable_flat.json")
# ──────────────────────────────────────────────────────────────────────────────

# ─── TIME SLOTS ───────────────────────────────────────────────────────────────
TIME_SLOTS = [
    "8:30-10:00",
    "10:00-11:30",
    "11:30-13:15",
    "13:35-15:00",
    "15:00-16:30"
]

# ─── PATTERNS ─────────────────────────────────────────────────────────────────

# Semester pattern e.g. BS(CS)-I, BS(BA)-III, BS(EE)-VIII
SEMESTER_PATTERN = re.compile(
    r"BS\s*\(?\s*(CS|SE|AI|EE|CE|BA|A&F|English|BDA|Maths)\s*\)?\s*[-–]\s*(I{1,3}V?|V?I{0,3}|IV|VIII|VII|VI|V|IV|III|II|I)\b",
    re.IGNORECASE
)

# Also match BA(BA)-VII style
SEMESTER_PATTERN2 = re.compile(
    r"BA\s*\(?\s*(BA|CS|SE|AI|EE|CE|A&F|English|BDA|Maths)\s*\)?\s*[-–]\s*(I{1,3}V?|V?I{0,3}|IV|VIII|VII|VI|V|IV|III|II|I)\b",
    re.IGNORECASE
)

ROOM_PATTERN    = re.compile(
    r"\b("
    # Specific room codes (highest priority)
    r"CR\s*\d+|LH\s*\d+|LT\s*\d+|"
    # Lab rooms: "CS Lab 1", "CS C. Lab 2", "EE C.Lab 3", etc.
    r"(?:CS|EE|CE|SE|AI|Maths|English|BDA)\s+(?:C\.?\s*)?Lab\s*(?:\d+|\([A-Z]\))|"
    # Other named rooms
    r"EE\s*Hall|ECA\s*Lab|CS\s*DLD\s*Lab|Machine\s*Lab|EE\s*Com\s*Lab|RT\s*Lab|"
    r"Con\s*Sys\s*Lab|WorkS\s*Lab|APL"
    # (?!\w) instead of \b: a trailing \b can never match after ")", so
    # group-lettered labs like "EE C.Lab (G)" were invisible to the parser.
    r")(?!\w)",
    re.IGNORECASE
)
# Titled teacher: "Dr. Khalid Awan", "Mr. M. Saqlain (Visiting)",
# "Ms. Ayesha Bibi-Khan". The old pattern used [A-Z][a-zA-Z\s()]+ which could
# not cross a full stop, so every name with an initial ("Dr. M. Yousaf Khan")
# was silently dropped along with its class.
TEACHER_PATTERN = re.compile(
    # Either a normal word-boundary title ("Dr. Khalid Awan") or a title glued
    # to a subject code with no space ("SMCMr. Jameel Hussain"), which the PDF
    # produces when a cell is narrow.
    r"(?:\b|(?<=[A-Z]))(?:Mr|Ms|Mrs|Dr|Prof)\.\s*"
    r"(?:[A-Z][A-Za-z'\-]*\.?\s*){1,5}"
    r"(?:\((?:Visiting|VF|visiting)\))?"
    r"|\b(?:Mr|Ms|Mrs|Dr|Prof)\s+"
    r"(?:[A-Z][A-Za-z'\-]*\.?\s*){1,5}"
    r"(?:\((?:Visiting|VF|visiting)\))?"
)

# Untitled teacher fallback: "Raheel Zaman", "Tayyaba Batool". Only used when a
# cell has a subject and a room but no titled name, so it cannot swallow
# ordinary subject text.
UNTITLED_NAME_RE = re.compile(r"^[A-Z][A-Za-z'\-]*(?:\s+[A-Z][A-Za-z'\-.]*){1,3}$")

# Words that mean a line is subject text, never a person's name.
_SUBJECT_WORDS = {
    "lab", "labs", "programming", "data", "system", "systems", "management",
    "theory", "analysis", "analytics", "design", "network", "networks",
    "structures", "fundamentals", "communication", "computing", "language",
    "languages", "engineering", "mathematics", "calculus", "algebra",
    "physics", "chemistry", "biology", "economics", "accounting", "marketing",
    "finance", "business", "literature", "poetry", "criticism", "islamic",
    "studies", "psychology", "sociology", "ethics", "research", "project",
    "software", "hardware", "database", "algorithms", "operating", "digital",
    "electronics", "circuits", "signals", "machine", "learning", "artificial",
    "intelligence", "vision", "graphics", "mobile", "application", "web",
    "security", "compiler", "construction", "automata", "discrete",
    "probability", "statistics", "differential", "equation", "equations",
    "linear", "numerical", "quran", "islamiat", "pakistan", "civics",
    "entrepreneurship", "leadership", "skills", "writing", "report",
    "introduction", "advanced", "applied", "principles", "practices",
    "professional", "technologies", "technology", "of", "and", "to", "for",
}


def _looks_like_person(line: str) -> bool:
    """Heuristic for an untitled teacher name."""
    text = line.strip().rstrip(",")
    if not text or any(ch.isdigit() for ch in text):
        return False
    if not UNTITLED_NAME_RE.match(text):
        return False
    return not any(w.lower().strip("().,") in _SUBJECT_WORDS for w in text.split())
REPEATER_PATTERN = re.compile(r"\bRepeater\b", re.IGNORECASE)
LAB_GROUP_PATTERN = re.compile(r"\bLab\s*Group\s*(\d)\b", re.IGNORECASE)
GROUP_PATTERN = re.compile(r"\bGroup\s*(\d)\b", re.IGNORECASE)
AS_PATTERN = re.compile(r"^\s*AS\s*$")

# ─── HELPERS ──────────────────────────────────────────────────────────────────

def detect_semester_from_pdfplumber(pdf_text):
    """Extract semester from pdfplumber-extracted text (much more reliable)"""
    # Try full pattern
    m = SEMESTER_PATTERN.search(pdf_text)
    if m:
        return m.group(0).strip()
    m = SEMESTER_PATTERN2.search(pdf_text)
    if m:
        return m.group(0).strip()
    return None

def clean_teacher(raw):
    """Clean teacher name"""
    raw = raw.strip()
    # Remove trailing junk
    raw = re.sub(r'\s+', ' ', raw)
    return raw

def is_lab_subject(subject):
    return bool(re.search(r'\(Lab\)', subject, re.IGNORECASE))

# ─── CORE PARSER ──────────────────────────────────────────────────────────────

def parse_cell_entries(cell_text):
    """
    Parse ONE timetable cell into a LIST of entries.

    A cell is not always one class. The timetable puts two classes in a single
    slot (split cells: two subjects, two teachers, two rooms), and the layout
    varies a lot:

        "Software Engineering\nDr. Khalid Awan\nLT3"      1 class, 3 lines
        "BT Dr. Asim Anwar\nLH 4"                          subject abbreviated
                                                            on the teacher line
        "Data Structures\nRaheel Zaman\nLH 5"              teacher has no title
        "Data Structures (Lab)\nEE C.Lab (G) Saad Rustam"   room + teacher inline
        "Maths Dr. A\nLT1\nPhysics Dr. B\nLT2"             split cell: 2 classes

    The previous version returned at most one entry and required a *titled*
    teacher on its own line, so 136 of 797 cells (17%) in the current PDF were
    dropped silently — those classes never reached the app.
    """
    if not cell_text or not cell_text.strip() or cell_text.strip().upper() == "AS":
        return []

    entries = []
    state = {"subject": [], "teacher": None, "room": None,
             "repeater": False, "group": None}

    def reset():
        state.update({"subject": [], "teacher": None, "room": None,
                      "repeater": False, "group": None})

    def flush():
        """Emit the pending entry if it has enough information."""
        subject_parts = [p for p in state["subject"] if p]
        teacher = state["teacher"]

        # No titled teacher? The last text fragment may be an untitled name
        # ("Raheel Zaman"), which only happens after a subject.
        if not teacher and len(subject_parts) >= 2:
            candidate = subject_parts[-1]
            if _looks_like_person(candidate) and not ROOM_PATTERN.search(candidate):
                teacher = clean_teacher(candidate)
                subject_parts = subject_parts[:-1]

        subject = " ".join(subject_parts).strip()
        subject = re.sub(r"\s{2,}", " ", subject).strip(" -,")

        if subject and teacher:
            entries.append({
                "subject": subject,
                "teacher": teacher,
                "room": state["room"] or "",
                "is_repeater": state["repeater"],
                "is_lab": is_lab_subject(subject),
                "lab_group": state["group"],
            })
        reset()

    for raw_line in cell_text.split("\n"):
        line = raw_line.strip()
        if not line or line.upper() == "AS":
            continue

        # Markers first — they can share a line with the room.
        if REPEATER_PATTERN.search(line):
            state["repeater"] = True
            line = REPEATER_PATTERN.sub(" ", line).strip()

        group_match = LAB_GROUP_PATTERN.search(line) or GROUP_PATTERN.search(line)
        if group_match:
            state["group"] = f"Group {group_match.group(1)}"
            line = line.replace(group_match.group(0), " ").strip()

        # Room may sit anywhere on the line ("EE C.Lab (G) Saad Rustam").
        room_match = ROOM_PATTERN.search(line)
        if room_match:
            if state["room"] and state["teacher"] and state["subject"]:
                flush()                     # a second room starts a new class
            state["room"] = room_match.group().strip()
            line = (line[:room_match.start()] + " " + line[room_match.end():]).strip()

        # Teacher may share the line with a subject abbreviation ("BT Dr. Asim").
        teacher_match = TEACHER_PATTERN.search(line)
        if teacher_match:
            if state["teacher"]:
                flush()                     # a second teacher starts a new class
            before = line[:teacher_match.start()].strip()
            after = line[teacher_match.end():].strip()
            state["teacher"] = clean_teacher(teacher_match.group())
            if before:
                state["subject"].append(before)
            line = after

        if line:
            state["subject"].append(line)

        # Subject + teacher + room is a complete class; anything after it in the
        # same cell belongs to the next one.
        if state["subject"] and state["teacher"] and state["room"]:
            flush()

    flush()
    return entries


def parse_table_cell(cell_text):
    """Backwards-compatible single-entry view of parse_cell_entries()."""
    found = parse_cell_entries(cell_text)
    return found[0] if found else None


def parse_page_table(table, semester, page_num):
    """Parse a pdfplumber extracted table into timetable entries"""
    entries = []

    # Map day abbreviations to full names
    day_map = {
        'Mon': 'Monday', 'Tue': 'Tuesday', 'Wed': 'Wednesday',
        'Thu': 'Thursday', 'Fri': 'Friday'
    }
    
    current_day = None  # Track the current day for rowspan continuation rows

    # Skip header row (row 0)
    for row_idx in range(1, len(table)):
        row = table[row_idx]

        # First column should be the day
        day_cell = row[0].strip() if row[0] else ""
        
        # If this row has a day label, update current_day
        if day_cell:
            current_day = day_map.get(day_cell, day_cell)
        
        # Skip if no current day (no previous day label and no current one)
        if not current_day:
            continue

        # Process each time slot column (1-5)
        for col_idx in range(1, min(len(row), len(TIME_SLOTS) + 1)):
            cell_text = row[col_idx] if col_idx < len(row) else ""
            time_slot = TIME_SLOTS[col_idx - 1]

            if cell_text and cell_text.strip():
                for entry in parse_cell_entries(cell_text):
                    entries.append({
                        "semester": semester,
                        "day": current_day,
                        "time_slot": time_slot,
                        **entry
                    })

    return entries

# ─── REUSABLE EXTRACTOR ───────────────────────────────────────────────────────

def extract_entries(pdf_path, verbose=True, log=print):
    """
    Extract every timetable entry from a PDF with pdfplumber.

    This is the single source of truth used by BOTH the CLI below and
    pdf_bridge.py (the JSON bridge the Node upload server calls), so a PDF
    uploaded from the app is parsed exactly like one parsed on the command line.

    Returns (entries, stats) where entries is a list of dicts:
        {semester, day, time_slot, subject, teacher, room, is_repeater,
         is_lab, lab_group}
    """
    def say(msg):
        if verbose:
            log(msg)

    if not os.path.exists(pdf_path):
        raise FileNotFoundError(f"PDF not found at {pdf_path}")

    stats = {"page_count": 0, "pages_with_semester": 0, "errors": []}
    all_entries = []

    with pdfplumber.open(pdf_path) as pdf:
        stats["page_count"] = len(pdf.pages)

        # Pass 1 — which semester does each page belong to?
        page_semesters = {}
        for i, page in enumerate(pdf.pages):
            try:
                text = page.extract_text() or ""
            except Exception as e:
                stats["errors"].append(f"page {i + 1}: text extraction failed: {e}")
                continue
            semester = detect_semester_from_pdfplumber(text)
            if semester:
                page_semesters[i + 1] = semester

        stats["pages_with_semester"] = len(page_semesters)
        say(f"      Found {len(page_semesters)} pages with semesters")

        # Pass 2 — pull the timetable table out of each recognised page
        for i, page in enumerate(pdf.pages):
            page_num = i + 1
            if page_num not in page_semesters:
                say(f"      Page {page_num:2d}: No semester detected, skipping")
                continue

            semester = page_semesters[page_num]
            try:
                tables = page.extract_tables()
                if not tables:
                    say(f"      Page {page_num:2d}: No tables found")
                    continue

                # Process the main timetable table (usually the first/largest one)
                main_table = max(tables, key=lambda t: len(t) * len(t[0]) if t else 0)

                entries = parse_page_table(main_table, semester, page_num)
                say(f"      Page {page_num:2d} ({semester:20s}): {len(entries):3d} entries")
                all_entries.extend(entries)
            except Exception as e:
                stats["errors"].append(f"page {page_num}: {e}")
                say(f"      Page {page_num:2d}: Table extraction error: {e}")
                continue

    return all_entries, stats


# ─── MAIN ─────────────────────────────────────────────────────────────────────

def main():
    print("=" * 55)
    print("  PDF Timetable Extractor - Table-Based")
    print("=" * 55)

    if not os.path.exists(PDF_PATH):
        print(f"ERROR: PDF not found at {PDF_PATH}")
        return

    print("\n[1/3] Extracting semester info from PDF...")
    print("[2/3] Extracting tables from PDF...")
    all_entries, _stats = extract_entries(PDF_PATH)

    print(f"\n{'='*55}")
    print(f"  Total entries extracted: {len(all_entries)}")

    # Count by semester
    semesters = {}
    for e in all_entries:
        s = e["semester"]
        semesters[s] = semesters.get(s, 0) + 1

    print(f"  Semesters found: {len(semesters)}")
    for s, count in sorted(semesters.items()):
        print(f"    - {s}: {count} entries")

    # Save flat JSON
    with open(OUTPUT_FLAT, "w", encoding="utf-8") as f:
        json.dump(all_entries, f, indent=2, ensure_ascii=False)
    print(f"\n  Saved flat JSON -> timetable_flat.json")

    # Save structured JSON
    structured = {}
    for e in all_entries:
        sem = e["semester"]
        day = e["day"]
        slot = e["time_slot"]

        if sem not in structured:
            structured[sem] = {}
        if day not in structured[sem]:
            structured[sem][day] = {}
        if slot not in structured[sem][day]:
            structured[sem][day][slot] = []

        structured[sem][day][slot].append({
            "subject":      e["subject"],
            "teacher":      e["teacher"],
            "room":         e["room"],
            "time":         slot,
            "day":          day,
            "is_repeater":  e["is_repeater"],
            "is_lab":       e["is_lab"],
            "lab_group":    e["lab_group"]
        })

    with open(OUTPUT_JSON, "w", encoding="utf-8") as f:
        json.dump(structured, f, indent=2, ensure_ascii=False)
    print(f"  Saved structured JSON -> timetable_data.json")
    print("=" * 55)

if __name__ == "__main__":
    main()