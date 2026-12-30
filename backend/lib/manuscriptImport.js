/**
 * manuscriptImport.js — the admin's bulk manuscript upload (Manuscripts tab → "Create New Entry").
 *
 * The admin chooses Book → Main Category → Sub Category, a folder of leaf images and a .docx
 * with the song texts. The browser does the heavy lifting and calls two helpers here:
 *
 *   POST /api/admin/manuscript-import/read-label   (field "crop": 1–3 PNG images)
 *        The browser cuts out the red typed label at the top of a leaf image
 *        (e.g. "ஏலாதி - 1 - 5") and sends it, enlarged at different sizes. Each is read
 *        with Tesseract (Tamil + English); the texts and the numbers found are returned.
 *
 *   POST /api/admin/manuscript-import/parse-docx   (field "docx")
 *        Splits the document into songs at the lines that start with the next song
 *        number ("1.", "2. ", "8.உ…") and returns [{ no, text }], text in the format of
 *        the existing records: lines joined by "<br/>\r\n".
 *
 * Nothing is saved here: after the admin has checked the image ↔ song table, each image
 * is saved with its songs through the existing POST /api/admin/songs (one scan, several
 * fid/fname rows sharing it through group_id), exactly as a manual entry.
 *
 * The OCR language files are in backend/ocr-data (no download at run time).
 * Registered after the /api/admin sign-in check in index.js.
 */
const path = require('path');
const mammoth = require('mammoth');

const OCR_DATA = path.join(__dirname, '..', 'ocr-data');

// One Tesseract worker for the process, created on first use; it runs jobs one at a time.
let workerPromise = null;
function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = require('tesseract.js');
      const w = await createWorker(['tam', 'eng'], 1, { langPath: OCR_DATA, cachePath: OCR_DATA, gzip: false });
      await w.setParameters({ tessedit_pageseg_mode: '7' });   // a single line of text
      return w;
    })().catch(err => { workerPromise = null; throw err; });
  }
  return workerPromise;
}

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Split the document's text into songs. A line starting with "<n>." or "<n>)" begins song n
// when n follows the previous song (up to 3 ahead, so one missing song does not merge two);
// any other line belongs to the current song. Literal "<br/>" typed in the document is dropped.
function splitSongs(raw) {
  const songs = [];
  const warnings = [];
  let cur = null;
  for (let line of raw.replace(/\r/g, '').split('\n')) {
    line = line.replace(/<br\s*\/?>/gi, ' ').replace(/[\u00a0\s]+/g, ' ').trim();
    if (!line) continue;
    const m = line.match(/^(\d{1,4})\s*[.)]\s*(.*)$/);
    const n = m ? parseInt(m[1], 10) : NaN;
    if (m && (!cur ? true : n > cur.no && n <= cur.no + 3)) {
      if (cur && n > cur.no + 1) warnings.push(`Song ${cur.no + 1}${n > cur.no + 2 ? `–${n - 1}` : ''} is missing in the document`);
      cur = { no: n, lines: [] };
      songs.push(cur);
      if (m[2]) cur.lines.push(m[2]);
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  return {
    songs: songs.filter(s => s.lines.length).map(s => ({ no: s.no, text: s.lines.map(esc).join('<br/>\r\n') })),
    warnings: warnings.concat(songs.filter(s => !s.lines.length).map(s => `Song ${s.no} has no text in the document`)),
  };
}

module.exports = function registerManuscriptImport(app, { multer }) {
  const memory = (limitMb, maxFiles) => multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limitMb * 1024 * 1024, files: maxFiles },
    defParamCharset: 'utf8',
  });
  const run = mw => (req, res, next) => mw(req, res, err => err ? res.status(400).json({ error: err.message }) : next());

  app.post('/api/admin/manuscript-import/read-label', run(memory(5, 3).array('crop', 3)), async (req, res) => {
    try {
      const files = req.files || [];
      if (!files.length) return res.status(400).json({ error: 'No label image received' });
      const worker = await getWorker();
      const readings = [];
      for (const f of files) {
        const { data } = await worker.recognize(f.buffer);
        const text = (data.text || '').trim();
        readings.push({ text, numbers: (text.match(/\d+/g) || []).map(Number) });
      }
      res.json({ readings });
    } catch (e) {
      console.error('[manuscript-import] label OCR failed:', e.message);
      res.status(500).json({ error: 'The label could not be read: ' + e.message });
    }
  });

  app.post('/api/admin/manuscript-import/parse-docx', run(memory(50, 1).single('docx')), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No .docx file received' });
      if (!/\.docx$/i.test(req.file.originalname) || req.file.buffer.toString('latin1', 0, 2) !== 'PK') {
        return res.status(400).json({ error: 'Please choose a Word .docx file' });
      }
      const { value } = await mammoth.extractRawText({ buffer: req.file.buffer });
      const result = splitSongs(value || '');
      if (!result.songs.length) return res.status(400).json({ error: 'No numbered songs ("1.", "2." …) were found in the document' });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: 'The document could not be read: ' + e.message });
    }
  });
};

module.exports.splitSongs = splitSongs;
