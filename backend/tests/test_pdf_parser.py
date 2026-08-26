"""
Regression tests for the timetable PDF cell parser.

Every case here is a real cell shape found in the COMSATS timetable PDF that
the previous parser dropped silently — 136 of 797 cells (17%) never reached the
app, taking 10 teachers with them. Plus the split-cell case (two classes in one
cell), which the parser must support even though the current PDF has none.
"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from pdf_to_json import ROOM_PATTERN, TEACHER_PATTERN, parse_cell_entries  # noqa: E402

PDF_PATH = Path(__file__).resolve().parent.parent / "timetable.pdf"


def one(cell):
    entries = parse_cell_entries(cell)
    assert len(entries) == 1, f"expected 1 entry, got {len(entries)}: {entries}"
    return entries[0]


# ── Shapes that used to be dropped ─────────────────────────────────────────

def test_plain_cell():
    e = one("Software Engineering\nDr. Khalid Awan\nLT3")
    assert e["subject"] == "Software Engineering"
    assert e["teacher"] == "Dr. Khalid Awan"
    assert e["room"] == "LT3"


def test_teacher_name_with_initials():
    """'Dr. M. Yousaf Khan' — the old regex could not cross the full stop."""
    e = one("Classical Poetry\nDr. M. Yousaf Khan\nLH 6")
    assert e["teacher"] == "Dr. M. Yousaf Khan"
    assert e["subject"] == "Classical Poetry"


def test_subject_abbreviation_on_teacher_line():
    """'BT Dr. Asim Anwar' — subject code shares the line with the teacher."""
    e = one("BT Dr. Asim Anwar\nLH 4")
    assert e["subject"] == "BT"
    assert e["teacher"] == "Dr. Asim Anwar"
    assert e["room"] == "LH 4"


def test_title_glued_to_subject_code():
    """'SMCMr. Jameel Hussain' — no space between code and title."""
    e = one("SMCMr. Jameel Hussain (Visiting)\nCR 3")
    assert e["subject"] == "SMC"
    assert e["teacher"].startswith("Mr. Jameel Hussain")


def test_untitled_teacher():
    """Some teachers appear without Mr./Dr. at all."""
    e = one("Data Structures\nRaheel Zaman\nLH 5")
    assert e["teacher"] == "Raheel Zaman"
    assert e["subject"] == "Data Structures"


def test_room_and_teacher_on_one_line():
    e = one("Data Structures (Lab)\nEE C.Lab (G) Saad Rustam")
    assert e["teacher"] == "Saad Rustam"
    assert e["room"] == "EE C.Lab (G)"
    assert e["is_lab"] is True


def test_group_lettered_lab_room_is_recognised():
    """A trailing \\b could never match after ')', hiding these rooms."""
    assert ROOM_PATTERN.search("EE C.Lab (G)").group() == "EE C.Lab (G)"
    assert ROOM_PATTERN.search("CS C.Lab 2").group() == "CS C.Lab 2"


def test_repeater_flag():
    e = one("AIS(Lab)\nMr. M. Saqlain (Visiting)\nRepeater EE C.Lab (G)")
    assert e["is_repeater"] is True
    assert e["room"] == "EE C.Lab (G)"


# ── Split cells: two classes sharing one slot ──────────────────────────────

def test_split_cell_two_classes():
    entries = parse_cell_entries(
        "Maths Dr. Ali Imran\nLT1\nPhysics Dr. Noor Muhammad\nLT2"
    )
    assert len(entries) == 2
    assert [e["subject"] for e in entries] == ["Maths", "Physics"]
    assert [e["teacher"] for e in entries] == ["Dr. Ali Imran", "Dr. Noor Muhammad"]
    assert [e["room"] for e in entries] == ["LT1", "LT2"]


def test_split_cell_multiline_subjects():
    entries = parse_cell_entries(
        "Advanced Database\nSystems\nMr. Shahzad Rizwan\nCS C.Lab 1\n"
        "Compiler Construction\nMr. Armaghan Ali\nCS C.Lab 3"
    )
    assert len(entries) == 2
    assert entries[0]["subject"] == "Advanced Database Systems"
    assert entries[1]["teacher"] == "Mr. Armaghan Ali"


def test_lab_group_is_captured():
    entries = parse_cell_entries(
        "Operating Systems (Lab)\nLab Group 2\nMr. Usman Anwar\nCS C.Lab 4"
    )
    assert entries[0]["lab_group"] == "Group 2"


# ── Empty / noise cells must stay empty ────────────────────────────────────

@pytest.mark.parametrize("cell", ["", "   ", None, "AS", "\n\n"])
def test_empty_cells_yield_nothing(cell):
    assert parse_cell_entries(cell) == []


# ── Whole-PDF guarantee ────────────────────────────────────────────────────

@pytest.mark.skipif(not PDF_PATH.exists(), reason="timetable.pdf not present")
def test_no_cell_is_silently_dropped():
    """Every non-empty cell in the real PDF must produce at least one entry."""
    pdfplumber = pytest.importorskip("pdfplumber")

    dropped, total = [], 0
    with pdfplumber.open(str(PDF_PATH)) as pdf:
        for page_no, page in enumerate(pdf.pages, 1):
            for table in page.extract_tables():
                for row in table[1:]:
                    for cell in row[1:]:
                        if not cell or not cell.strip() or cell.strip().upper() == "AS":
                            continue
                        total += 1
                        if not parse_cell_entries(cell):
                            dropped.append((page_no, cell))

    assert total > 700, f"only {total} cells read from the PDF"
    assert not dropped, (
        f"{len(dropped)}/{total} cells dropped, e.g. "
        + "; ".join(f"p{p}:{c!r}" for p, c in dropped[:5])
    )
