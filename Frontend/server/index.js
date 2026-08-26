/**
 * CampusAI timetable-upload server.
 *
 * Upload strategy — three tiers, best first:
 *
 *   1. pdfplumber  → backend/scripts/extract_for_upload.py (Python)
 *                    reads the real table cells: exact, a few seconds
 *   2. pdf-parse   → text layer of the PDF, parsed with regexes
 *                    no native tools needed, works when tables aren't ruled
 *   3. OCR         → pdf2pic + tesseract.js (scanned PDFs only; needs
 *                    GraphicsMagick + Ghostscript installed natively)
 *
 * The old server went straight to tier 3, so on a normal Windows machine every
 * upload failed with "No pages could be converted".
 *
 * If parsing succeeds but Firestore refuses the write, the upload is still
 * reported as a success: the parsed JSON is kept in uploads/parsed_<ts>.json
 * and the response carries firestore:false plus the error, so the work is
 * never lost to a network hiccup or an expired login.
 */
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const app = express();
const PORT = Number(process.env.PORT || 3000);

// ── Config ────────────────────────────────────────────────────────────────
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'universityassistentai';
// FIRESTORE_BASE_URL lets you point at the Firestore emulator (or a test stub).
const FS_BASE = process.env.FIRESTORE_BASE_URL
  || `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EXTRACT_SCRIPT = process.env.PDF_EXTRACT_SCRIPT
  || path.join(REPO_ROOT, 'backend', 'scripts', 'extract_for_upload.py');
const EXTRACT_TIMEOUT_MS = Number(process.env.PDF_EXTRACT_TIMEOUT_MS || 180000);
const UPLOAD_DIR = path.join(__dirname, 'uploads');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Node 18+ has global fetch; fall back to node-fetch on Node 16.
const fetchFn = global.fetch
  ? global.fetch.bind(global)
  : (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const DEFAULT_LECTURE_SLOTS = {
  1: { label: 'Lecture 1', start: '08:30', end: '10:00' },
  2: { label: 'Lecture 2', start: '10:00', end: '11:30' },
  3: { label: 'Lecture 3', start: '11:30', end: '13:15' },
  4: { label: 'Lecture 4', start: '13:35', end: '15:00' },
  5: { label: 'Lecture 5', start: '15:00', end: '16:30' },
};

// ── Uploads: keep the .pdf extension (the parsers need it) ────────────────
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
  for (const p of [venvWin, venvNix]) if (fs.existsSync(p)) list.push([p, []]);
  list.push(['python3', []], ['python', []]);
  if (process.platform === 'win32') list.push(['py', ['-3']]);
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
    } catch { /* try the next candidate */ }
  }
  return null;
}

// ── Tier 1: pdfplumber via the Python extractor ───────────────────────────
function parseWithPdfplumber(pdfPath) {
  const py = resolvePython();
  if (!py) throw new Error('Python 3 not found on PATH (install Python 3.10+ and tick "Add to PATH").');
  if (!fs.existsSync(EXTRACT_SCRIPT)) throw new Error(`extract_for_upload.py not found at ${EXTRACT_SCRIPT}`);

  const stdout = execFileSync(py.bin, [...py.prefix, EXTRACT_SCRIPT, pdfPath], {
    timeout: EXTRACT_TIMEOUT_MS,
    maxBuffer: 128 * 1024 * 1024,
    cwd: path.join(REPO_ROOT, 'backend'),
    windowsHide: true,
    encoding: 'utf8',
  });

  const raw = String(stdout || '').trim();
  const parsed = JSON.parse(raw.slice(raw.indexOf('{')));
  if (parsed.error) throw new Error(parsed.error);
  if (!parsed.entryCount) throw new Error('pdfplumber found no timetable rows.');
  return parsed;
}

// ── Tier 2: pdf-parse text layer ──────────────────────────────────────────
async function parseWithPdfParse(pdfPath) {
  let pdfParse;
  try {
    pdfParse = require('pdf-parse');
  } catch {
    throw new Error('pdf-parse is not installed (run npm install in Frontend/server).');
  }

  const data = await pdfParse(fs.readFileSync(pdfPath));
  const payload = parseCellStream(String(data.text || ''));
  if (!payload.entryCount) throw new Error('No timetable rows in the PDF text layer.');
  payload.pageCount = data.numpages || null;
  return payload;
}

/**
 * Parse the flat text layer produced by aSc Timetables exports.
 *
 * The text layer streams table cells with no geometry: subject line(s), then
 * the teacher, then the room — the day/lecture headers appear once per page
 * and cannot be tied back to individual cells. So this tier recovers what is
 * genuinely there (subject, teacher, room, semester) and marks the result
 * `partial`, rather than inventing days and times that would be wrong.
 * Tier 1 (pdfplumber) reads the real cells and is always preferred.
 */
function parseCellStream(fullText) {
  const lines = fullText.split('\n').map(l => l.trim()).filter(Boolean);

  const TEACHER_RE = /^(Mr\.|Ms\.|Mrs\.|Dr\.|Prof\.)\s+\S/;
  const ROOM_RE = /^((?:CR|LH|LT)\s*\d+|(?:[A-Za-z]+\s+)?(?:C\.?\s*)?Lab\s*\d*|EE\s*Hall|APL)$/i;
  const SEM_RE = /^(BS|BA)\s*\(([A-Za-z&]+)\)\s*[-–]\s*([IVX]+|\d)$/i;
  const NOISE_RE = /^(CUI|AS|Lecture\s*\d+|\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Timetable.*|Room|Teacher|Subject)$/i;
  const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };

  const normRoom = (r) => String(r || '').replace(/\s+/g, ' ').trim()
    .replace(/^(CR|LH|LT)\s*(\d+)$/i, (_m, a, b) => a.toUpperCase() + b)
    .replace(/.*?(?:C\.?\s*)?Lab\s*(\d+)/i, 'Lab$1');

  const roomMap = {};
  const subjects = [];
  const seen = new Set();
  let sem = null;
  let buffer = [];
  let pendingTeacher = null;
  let entryCount = 0;

  const flush = (room) => {
    const subject = buffer.join(' ').replace(/\s{2,}/g, ' ').trim();
    buffer = [];
    if (!subject || !pendingTeacher) { pendingTeacher = null; return; }
    const entry = { day: null, start: '', end: '', subject, prof: pendingTeacher, sem };
    const key = normRoom(room) || 'Unassigned';
    (roomMap[key] ||= []).push(entry);
    if (!seen.has(subject)) { seen.add(subject); subjects.push(subject); }
    entryCount++;
    pendingTeacher = null;
  };

  for (const line of lines) {
    const semMatch = line.match(SEM_RE);
    if (semMatch) {
      sem = ROMAN[semMatch[3].toUpperCase()] ?? Number(semMatch[3]) ?? null;
      buffer = []; pendingTeacher = null;
      continue;
    }
    if (NOISE_RE.test(line)) { continue; }
    if (TEACHER_RE.test(line)) { pendingTeacher = line; continue; }
    if (pendingTeacher && ROOM_RE.test(line)) { flush(line); continue; }
    if (pendingTeacher) { pendingTeacher = null; }   // teacher with no room → drop
    buffer.push(line);
    if (buffer.length > 4) buffer.shift();           // subjects span 1-3 lines
  }

  return {
    roomMap,
    displayRows: [],          // no reliable day/slot information in this tier
    subjectsList: subjects,
    lectureSlots: DEFAULT_LECTURE_SLOTS,
    entryCount,
    partial: true,
  };
}

// ── Tier 3: OCR (scanned PDFs) ────────────────────────────────────────────
async function parseWithOcr(pdfPath, log) {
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

    const pages = [];
    for (let p = 1; p <= 20; p++) {
      try {
        const res = await converter(p);
        if (!res?.path) break;
        pages.push(res.path);
        log(`  OCR: page ${p} rasterised`);
      } catch { break; }
    }
    if (!pages.length) {
      throw new Error('Could not rasterise the PDF (GraphicsMagick + Ghostscript required for scanned PDFs).');
    }

    const worker = await Tesseract.createWorker('eng');
    let text = '';
    for (let i = 0; i < pages.length; i++) {
      log(`  OCR: reading page ${i + 1}/${pages.length}`);
      const { data } = await worker.recognize(pages[i]);
      text += `\n${data.text}`;
    }
    await worker.terminate();

    const payload = parseCellStream(text);
    if (!payload.entryCount) throw new Error('OCR produced no timetable rows.');
    payload.pageCount = pages.length;
    return payload;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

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

/** firestore.rules only allows signed-in writes, so forward the caller's token. */
async function saveToFirestore(docId, data, idToken) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  let res;
  try {
    res = await fetchFn(`${FS_BASE}/timetables/${encodeURIComponent(docId)}`, {
      method: 'PATCH', headers, body: JSON.stringify({ fields: serialise(data) }),
    });
  } catch (e) {
    throw new Error(`could not reach Firestore (${e.message})`);
  }

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw new Error('Firestore rejected the write (sign in again in the app, then retry)');
    }
    throw new Error(`Firestore ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

function bearerToken(req) {
  const m = (req.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : (req.body?.idToken || null);
}

// ── Routes ────────────────────────────────────────────────────────────────
app.post('/upload-timetable', upload.single('pdf'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, error: 'No PDF file received.' });

  const pdfPath = req.file.path;
  const version = req.body.version || `v${new Date().toISOString().split('T')[0]}`;
  const effectiveDate = req.body.effectiveDate || new Date().toISOString().split('T')[0];
  const uploadedBy = req.body.uploadedBy || 'admin';
  const idToken = bearerToken(req);
  const log = (m) => console.log(m);
  const attempts = [];

  console.log(`\n📄 PDF received: ${req.file.originalname} (${(req.file.size / 1024).toFixed(0)} KB)`);

  try {
    let parsed = null;
    let engine = null;

    // Tier 1 — pdfplumber
    try {
      console.log('🐍 [1/3] pdfplumber extractor…');
      parsed = parseWithPdfplumber(pdfPath);
      engine = 'pdfplumber';
    } catch (e) {
      attempts.push(`pdfplumber: ${e.message}`);
      console.log(`   ↳ ${e.message}`);
    }

    // Tier 2 — pdf-parse text layer
    if (!parsed) {
      try {
        console.log('📝 [2/3] pdf-parse text layer…');
        parsed = await parseWithPdfParse(pdfPath);
        engine = 'pdf-parse';
      } catch (e) {
        attempts.push(`pdf-parse: ${e.message}`);
        console.log(`   ↳ ${e.message}`);
      }
    }

    // Tier 3 — OCR
    if (!parsed) {
      try {
        console.log('🔍 [3/3] OCR (scanned PDF)…');
        parsed = await parseWithOcr(pdfPath, log);
        engine = 'ocr';
      } catch (e) {
        attempts.push(`ocr: ${e.message}`);
        console.log(`   ↳ ${e.message}`);
      }
    }

    if (!parsed) {
      return res.status(422).json({
        success: false,
        error: 'Could not read this timetable PDF.',
        attempts,
      });
    }

    console.log(`✅ parsed with ${engine}: ${parsed.entryCount} rows, ${Object.keys(parsed.roomMap).length} rooms`);

    const doc = {
      version,
      effectiveDate,
      uploadedBy,
      updatedAt: new Date().toISOString(),
      status: 'active',
      engine,
      lectureSlots: JSON.stringify(parsed.lectureSlots || DEFAULT_LECTURE_SLOTS),
      roomMap: JSON.stringify(parsed.roomMap),
      displayRows: JSON.stringify(parsed.displayRows),
      subjectsList: JSON.stringify(parsed.subjectsList),
    };

    // Save to Firestore — but never lose the parse if the write fails.
    let firestoreOk = true;
    let firestoreError = null;
    let savedFile = null;
    try {
      await saveToFirestore('active', doc, idToken);
      console.log('💾 saved to Firestore: timetables/active');
    } catch (e) {
      firestoreOk = false;
      firestoreError = e.message;
      savedFile = path.join(UPLOAD_DIR, `parsed_${Date.now()}.json`);
      fs.writeFileSync(savedFile, JSON.stringify({ ...parsed, meta: { version, effectiveDate, uploadedBy, engine } }, null, 2), 'utf8');
      console.log(`⚠️  Firestore write failed (${e.message}) — parsed JSON kept at ${savedFile}`);
    }

    res.json({
      success: true,
      engine,
      partial: Boolean(parsed.partial),
      firestore: firestoreOk,
      firestoreError,
      savedFile: savedFile ? path.basename(savedFile) : null,
      message: firestoreOk
        ? `Timetable saved (${engine}) — ${parsed.entryCount} classes.`
          + (parsed.partial
            ? ' Note: this PDF had no readable table grid, so subjects/teachers/rooms were imported without day and time. Install Python 3 for a full import.'
            : '')
        : `Parsed ${parsed.entryCount} classes (${engine}), but the database write failed. The data is saved on the server as ${savedFile ? path.basename(savedFile) : 'a JSON file'}.`,
      roomCount: Object.keys(parsed.roomMap).length,
      subjectCount: parsed.subjectsList.length,
      rowCount: parsed.entryCount,
      pageCount: parsed.pageCount || null,
      attempts,
    });
  } catch (err) {
    console.error('❌ Upload failed:', err.message);
    res.status(500).json({ success: false, error: err.message, attempts });
  } finally {
    fs.rm(pdfPath, { force: true }, () => {});
  }
});

app.get('/health', (_req, res) => {
  const py = resolvePython();
  let pdfParseAvailable = true;
  try { require.resolve('pdf-parse'); } catch { pdfParseAvailable = false; }

  res.json({
    status: 'ok',
    service: 'campusai-timetable-server',
    port: PORT,
    engines: {
      pdfplumber: Boolean(py) && fs.existsSync(EXTRACT_SCRIPT),
      pdfParse: pdfParseAvailable,
      ocr: (() => { try { require.resolve('pdf2pic'); return true; } catch { return false; } })(),
    },
    python: py ? [py.bin, ...py.prefix].join(' ') : null,
    extractScript: fs.existsSync(EXTRACT_SCRIPT) ? EXTRACT_SCRIPT : null,
    ready: (Boolean(py) && fs.existsSync(EXTRACT_SCRIPT)) || pdfParseAvailable,
    firebaseProject: PROJECT_ID,
  });
});

app.get('/', (_req, res) => res.json({ status: 'CampusAI Server running ✅', health: '/health' }));

// Multer/router errors must still be JSON (the app calls res.json()).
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
  console.log('📡 POST /upload-timetable   ·   GET /health');
  console.log(py
    ? `🐍 pdfplumber extractor via: ${[py.bin, ...py.prefix].join(' ')}`
    : '⚠️  Python 3 not found — will fall back to pdf-parse / OCR.');
  console.log('');
});
