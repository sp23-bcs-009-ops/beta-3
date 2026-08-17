/**
 * CampusAI timetable-upload server.
 *
 * Upload pipeline (the "PDF upload fix"):
 *
 *   PDF ──► [1] pdfplumber bridge  (backend/pdf_bridge.py, Python)
 *            │      fast, exact — reads the real table cells
 *            └──► [2] OCR fallback (pdf2pic + tesseract.js)
 *                     only when the PDF is a scanned image AND the
 *                     native tools (GraphicsMagick/Ghostscript) exist
 *
 * The old server went straight to OCR, which needs GraphicsMagick + Ghostscript
 * installed natively — they never are on a student laptop, so every upload
 * failed with a cryptic error. It also wrote `displayRows` in a shape the app
 * could not render, and wrote to Firestore unauthenticated (rules reject that).
 *
 * All three problems are fixed here:
 *   • pdfplumber bridge first, OCR only as a fallback,
 *   • per-semester documents in exactly the shape useTimetable() expects,
 *   • the caller's Firebase ID token is forwarded to Firestore.
 */
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const app = express();
const PORT = Number(process.env.PORT || 3000);

// ── Config ────────────────────────────────────────────────────────────────
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'universityassistentai';
// FIRESTORE_BASE_URL lets you point at the Firestore emulator (or a test stub).
const FS_BASE = process.env.FIRESTORE_BASE_URL
  || `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BRIDGE_SCRIPT = process.env.PDF_BRIDGE_SCRIPT
  || path.join(REPO_ROOT, 'backend', 'pdf_bridge.py');
const BRIDGE_TIMEOUT_MS = Number(process.env.PDF_BRIDGE_TIMEOUT_MS || 180000); // 3 min
const UPLOAD_DIR = path.join(__dirname, 'uploads');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Node 18+ has global fetch; fall back to node-fetch when running on Node 16.
const fetchFn = global.fetch
  ? global.fetch.bind(global)
  : (...args) => import('node-fetch').then(({ default: f }) => f(...args));

// ── Uploads: keep the .pdf extension (pdfplumber/pdf2pic need it) ─────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const safe = (file.originalname || 'timetable.pdf').replace(/[^\w.\-]+/g, '_');
    cb(null, `${Date.now()}_${safe.toLowerCase().endsWith('.pdf') ? safe : `${safe}.pdf`}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 32 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const isPdf = file.mimetype === 'application/pdf'
      || (file.originalname || '').toLowerCase().endsWith('.pdf');
    cb(isPdf ? null : new Error('Only PDF files are accepted.'), isPdf);
  },
});

// ── Python discovery (Windows-friendly) ───────────────────────────────────
function pythonCandidates() {
  const list = [];
  if (process.env.PYTHON_BIN) list.push([process.env.PYTHON_BIN, []]);
  const venvWin = path.join(REPO_ROOT, 'backend', '.venv', 'Scripts', 'python.exe');
  const venvNix = path.join(REPO_ROOT, 'backend', '.venv', 'bin', 'python');
  const legacyWin = path.join(REPO_ROOT, 'backend', 'venv', 'Scripts', 'python.exe');
  for (const p of [venvWin, venvNix, legacyWin]) {
    if (fs.existsSync(p)) list.push([p, []]);
  }
  if (process.platform === 'win32') list.push(['py', ['-3']]);
  list.push(['python3', []], ['python', []]);
  return list;
}

let cachedPython = null;
function resolvePython() {
  if (cachedPython) return cachedPython;
  for (const [bin, prefix] of pythonCandidates()) {
    try {
      execFileSync(bin, [...prefix, '--version'], { stdio: 'ignore', timeout: 10000 });
      cachedPython = { bin, prefix };
      return cachedPython;
    } catch { /* try next candidate */ }
  }
  return null;
}

// ── [1] pdfplumber bridge ─────────────────────────────────────────────────
function runPdfBridge(pdfPath, dept) {
  return new Promise((resolve) => {
    const py = resolvePython();
    if (!py) {
      return resolve({
        success: false,
        error: 'Python 3 was not found on PATH. Install Python 3.10+ (tick "Add to PATH") '
          + 'or run START_CAMPUS_AI.bat once to create backend/.venv.',
      });
    }
    if (!fs.existsSync(BRIDGE_SCRIPT)) {
      return resolve({ success: false, error: `pdf_bridge.py not found at ${BRIDGE_SCRIPT}` });
    }

    const args = [...py.prefix, BRIDGE_SCRIPT, pdfPath, '--dept', dept || 'cs'];
    execFile(py.bin, args, {
      timeout: BRIDGE_TIMEOUT_MS,
      maxBuffer: 128 * 1024 * 1024,
      cwd: path.join(REPO_ROOT, 'backend'),
      windowsHide: true,
    }, (err, stdout, stderr) => {
      const raw = String(stdout || '').trim();
      if (raw) {
        try {
          return resolve(JSON.parse(raw.slice(raw.indexOf('{'))));
        } catch { /* fall through to the error path below */ }
      }
      const detail = String(stderr || err?.message || 'unknown error').trim().split('\n').pop();
      resolve({
        success: false,
        error: /No module named ['"]?pdfplumber/i.test(String(stderr))
          ? 'pdfplumber is not installed. Run:  pip install -r backend/requirements.txt'
          : `pdfplumber bridge failed: ${detail}`,
      });
    });
  });
}

// ── [2] OCR fallback (only for scanned PDFs) ──────────────────────────────
async function runOcrFallback(pdfPath, log) {
  let fromPath;
  let Tesseract;
  try {
    ({ fromPath } = require('pdf2pic'));
    Tesseract = require('tesseract.js');
  } catch {
    throw new Error('OCR fallback unavailable (pdf2pic/tesseract.js not installed).');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campusai-ocr-'));
  try {
    const converter = fromPath(pdfPath, {
      density: 200, saveFilename: 'page', savePath: tmpDir, format: 'png', width: 2480,
    });

    const pageImages = [];
    for (let p = 1; p <= 20; p++) {
      try {
        const result = await converter(p);
        if (!result?.path) break;
        pageImages.push(result.path);
        log(`  OCR: page ${p} converted`);
      } catch {
        break;
      }
    }
    if (pageImages.length === 0) {
      throw new Error(
        'Could not rasterise the PDF for OCR. GraphicsMagick + Ghostscript must be '
        + 'installed for scanned PDFs.',
      );
    }

    const worker = await Tesseract.createWorker('eng');
    let fullText = '';
    for (let i = 0; i < pageImages.length; i++) {
      log(`  OCR: reading page ${i + 1}/${pageImages.length}`);
      const { data: { text } } = await worker.recognize(pageImages[i]);
      fullText += `\n=== PAGE ${i + 1} ===\n${text}`;
    }
    await worker.terminate();

    return { fullText, pageCount: pageImages.length };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Turn raw OCR text into ONE document in the same shape as the bridge output. */
function parseOcrText(fullText, dept) {
  const lines = fullText.split('\n').map(l => l.trim()).filter(Boolean);
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const timeRegex = /(\d{1,2}:\d{2})/g;
  const roomRegex = /\b(LT\s*\d|Lab\s*\d?)\b/i;

  const roomMap = {};
  const byDay = {};
  const subjects = new Map();
  let currentRoom = '';
  let currentDay = '';
  let sem = null;

  for (const line of lines) {
    const semMatch = line.match(/sem(?:ester)?\s*[-–]?\s*(\d)/i);
    if (semMatch) sem = Number(semMatch[1]);

    const roomMatch = line.match(roomRegex);
    if (roomMatch) currentRoom = roomMatch[0].replace(/\s+/g, '').toUpperCase().replace('LAB', 'Lab');

    const dayMatch = DAYS.find(d => line.toLowerCase().startsWith(d.toLowerCase()));
    if (dayMatch) currentDay = dayMatch;

    const times = line.match(timeRegex);
    if (!times || times.length < 2 || !currentDay) continue;

    const subject = line
      .replace(timeRegex, '').replace(roomRegex, '')
      .replace(/[^a-zA-Z\s()]/g, '').replace(/\s{2,}/g, ' ').trim();
    if (subject.length <= 2) continue;

    const entry = {
      day: currentDay, start: times[0], end: times[1], subject,
      prof: '', room: currentRoom, dept, sem, isLab: /\(lab\)/i.test(subject),
    };
    if (currentRoom) {
      (roomMap[currentRoom] ||= []).push({ ...entry, lectureNum: null, isMine: false });
    }
    (byDay[currentDay] ||= []).push({ n: null, ...entry, mine: false });
    if (!subjects.has(subject)) subjects.set(subject, { subject, prof: '', dept, sem, isLab: entry.isLab });
  }

  const displayRows = DAYS.filter(d => byDay[d]).map(d => ({ day: d, slots: byDay[d] }));
  const entryCount = displayRows.reduce((n, r) => n + r.slots.length, 0);

  return {
    docId: sem ? `${dept}_sem${sem}` : 'active',
    dept,
    semester: sem,
    roomMap,
    displayRows,
    subjectsList: [...subjects.values()],
    entryCount,
  };
}

const DEFAULT_LECTURE_SLOTS = {
  1: { label: 'Lecture 1', start: '08:30', end: '09:45' },
  2: { label: 'Lecture 2', start: '09:45', end: '11:00' },
  3: { label: 'Lecture 3', start: '11:00', end: '12:30' },
  4: { label: 'Lecture 4', start: '12:30', end: '13:45' },
  5: { label: 'Lecture 5', start: '14:00', end: '15:15' },
  6: { label: 'Lecture 6', start: '15:15', end: '16:30' },
};

// ── Firestore ─────────────────────────────────────────────────────────────
function serialise(data) {
  const fields = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined) fields[k] = { nullValue: null };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number') fields[k] = { doubleValue: v };
    else if (typeof v === 'string') fields[k] = { stringValue: v };
    else fields[k] = { stringValue: JSON.stringify(v) };
  }
  return fields;
}

/**
 * Write one timetable document. `idToken` is the caller's Firebase ID token —
 * firestore.rules only allows signed-in writes, so uploads used to be rejected
 * with PERMISSION_DENIED when the server called Firestore anonymously.
 */
async function saveToFirestore(docId, data, idToken) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  let res;
  try {
    res = await fetchFn(`${FS_BASE}/timetables/${encodeURIComponent(docId)}`, {
      method: 'PATCH', headers, body: JSON.stringify({ fields: serialise(data) }),
    });
  } catch (e) {
    throw new Error(
      `Could not reach Firestore (${e.message}). The PDF was parsed fine — check this `
      + 'computer\'s internet connection or firewall and upload again.',
    );
  }

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        'Firestore rejected the write (not signed in). Sign in again in the app and retry — '
        + 'the upload forwards your Firebase token to Firestore.',
      );
    }
    throw new Error(`Firestore ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

function bearerToken(req) {
  const header = req.get('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : (req.body?.idToken || null);
}

// ── Routes ────────────────────────────────────────────────────────────────
app.post('/upload-timetable', upload.single('pdf'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No PDF file received.' });
  }

  const pdfPath = req.file.path;
  const dept = (req.body.dept || 'cs').toLowerCase();
  const version = req.body.version || `v${new Date().toISOString().split('T')[0]}`;
  const effectiveDate = req.body.effectiveDate || new Date().toISOString().split('T')[0];
  const uploadedBy = req.body.uploadedBy || 'admin';
  const idToken = bearerToken(req);
  const log = (m) => console.log(m);

  console.log(`\n📄 PDF received: ${req.file.originalname} (${(req.file.size / 1024).toFixed(0)} KB)`);

  try {
    // [1] pdfplumber bridge
    console.log('🐍 Parsing with the pdfplumber bridge…');
    let result = await runPdfBridge(pdfPath, dept);
    let engine = 'pdfplumber';
    let lectureSlots = result.lectureSlots;
    let documents = result.documents || [];
    const warnings = [...(result.warnings || [])];

    // [2] OCR fallback (scanned PDFs only)
    if (!result.success || documents.length === 0) {
      console.log(`⚠️  Bridge found nothing (${result.error}) — trying OCR fallback…`);
      warnings.push(result.error || 'pdfplumber found no tables.');
      const ocr = await runOcrFallback(pdfPath, log);
      const doc = parseOcrText(ocr.fullText, dept);
      if (doc.entryCount === 0) throw new Error('Neither pdfplumber nor OCR could read this timetable.');
      engine = 'ocr';
      documents = [doc];
      lectureSlots = DEFAULT_LECTURE_SLOTS;
    }

    // Save one document per semester
    console.log(`💾 Saving ${documents.length} timetable document(s) to Firestore…`);
    const saved = [];
    for (const doc of documents) {
      await saveToFirestore(doc.docId, {
        dept: doc.dept,
        semester: doc.semester,
        version,
        effectiveDate,
        uploadedBy,
        updatedAt: new Date().toISOString(),
        status: 'active',
        engine,
        lectureSlots: JSON.stringify(lectureSlots || DEFAULT_LECTURE_SLOTS),
        roomMap: JSON.stringify(doc.roomMap),
        displayRows: JSON.stringify(doc.displayRows),
        subjectsList: JSON.stringify(doc.subjectsList),
      }, idToken);
      saved.push(doc.docId);
      console.log(`  ✓ timetables/${doc.docId} (${doc.entryCount} entries)`);
    }

    const totals = documents.reduce((acc, d) => ({
      rooms: acc.rooms + Object.keys(d.roomMap).length,
      subjects: acc.subjects + d.subjectsList.length,
      rows: acc.rows + d.entryCount,
    }), { rooms: 0, subjects: 0, rows: 0 });

    console.log('🎉 Done!\n');
    res.json({
      success: true,
      engine,
      message: `Timetable saved (${engine}) — ${saved.length} semester(s), ${totals.rows} classes.`,
      documents: saved,
      semesterCount: saved.length,
      roomCount: totals.rooms,
      subjectCount: totals.subjects,
      rowCount: totals.rows,
      pageCount: result.pageCount || null,
      warnings: warnings.slice(0, 5),
    });
  } catch (err) {
    console.error('❌ Upload failed:', err.message);
    res.status(500).json({ success: false, error: err.message });
  } finally {
    fs.rm(pdfPath, { force: true }, () => {});
  }
});

app.get('/health', (_req, res) => {
  const py = resolvePython();
  res.json({
    status: 'ok',
    service: 'campusai-timetable-server',
    port: PORT,
    pdfEngine: 'pdfplumber-bridge',
    python: py ? [py.bin, ...py.prefix].join(' ') : null,
    bridgeScript: fs.existsSync(BRIDGE_SCRIPT) ? BRIDGE_SCRIPT : null,
    ready: Boolean(py) && fs.existsSync(BRIDGE_SCRIPT),
    firebaseProject: PROJECT_ID,
  });
});

app.get('/', (_req, res) => res.json({ status: 'CampusAI Server running ✅', health: '/health' }));

// Multer/router errors must still return JSON (the app parses res.json()).
app.use((err, _req, res, _next) => {
  const tooBig = err?.code === 'LIMIT_FILE_SIZE';
  res.status(tooBig ? 413 : 400).json({
    success: false,
    error: tooBig ? 'PDF is larger than 32 MB.' : (err?.message || 'Upload failed.'),
  });
});

app.listen(PORT, '0.0.0.0', () => {
  const py = resolvePython();
  console.log(`\n🚀 CampusAI timetable server on http://localhost:${PORT}`);
  console.log(`📡 POST /upload-timetable   ·   GET /health`);
  console.log(py
    ? `🐍 Python for pdfplumber bridge: ${[py.bin, ...py.prefix].join(' ')}`
    : '⚠️  Python 3 not found — install it so PDFs can be parsed without OCR.');
  console.log('');
});
