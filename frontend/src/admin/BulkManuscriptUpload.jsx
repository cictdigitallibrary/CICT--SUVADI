/**
 * BulkManuscriptUpload — the Manuscripts tab's "Create New Entry" form.
 *
 * The admin has chosen Book → Main Category → Sub Category (in AdminPortal) and here picks
 *   • the folder of leaf images (each image has a red typed label at the top, e.g.
 *     "ஏலாதி - 1 - 5", "ஏலாதி - 9,10", naming the songs written on that leaf), and
 *   • the .docx with the song texts, numbered "1.", "2." …
 *
 * "Read files" then
 *   1. splits the .docx into songs (server: /manuscript-import/parse-docx),
 *   2. cuts the red label out of each image in the browser and has the server read it
 *      (OCR, /manuscript-import/read-label, three enlargements per label),
 *   3. picks, per image, the reading that continues the previous leaf (a leaf starts with
 *      the song the previous one ended with, or the next one) and flags any image whose
 *      numbers do not fit, so the admin can correct them in the table,
 *   4. gives every song to the first image whose label names it (a song running across two
 *      leaves is filed under the leaf where it starts — as in the existing records).
 *
 * Nothing is saved until "Upload". Each image is then saved with its songs through the
 * existing POST /api/admin/songs (one scan, several song rows sharing it), so the records
 * are exactly like manually created ones. Songs already in the sub-category are skipped,
 * so an interrupted upload can simply be run again.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { FolderOpen, FileText, ScanText, Upload, AlertTriangle, CheckCircle2, Loader2, XCircle, Image as ImageIcon } from 'lucide-react';

const SCAN_FILE = /\.(jpe?g|webp|gif|bmp|avif)$/i;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/* ── numbers ── */
// A label names one continuous run of songs ("1 - 5", "9,10", "59,60,61", "79, 80 - சிறப்புப் பாயிரம்").
// OCR often loses the "-" or ",", so the run is taken from the smallest to the largest number.
const toRange = nums => {
  const a = nums.filter(n => n > 0 && n < 10000);
  if (!a.length) return [];
  const lo = Math.min(...a), hi = Math.max(...a);
  if (hi - lo > 40) return [a[0]];
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
};
// What the admin types: "1-5", "9,10", "12, 14-16"; empty = skip this image
const parseTyped = s => {
  const out = new Set();
  for (const part of String(s || '').split(/[,،;]/)) {
    const m = part.match(/^\s*(\d+)\s*(?:[-–—]\s*(\d+))?\s*$/);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (b >= a && b - a <= 200) for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
};
const asText = list => {
  if (!list.length) return '';
  const parts = []; let s = list[0], p = list[0];
  for (const n of [...list.slice(1), null]) {
    if (n === p + 1) { p = n; continue; }
    parts.push(s === p ? `${s}` : `${s}-${p}`);
    s = p = n;
  }
  return parts.join(', ');
};

/* ── files from a dropped folder ── */
// Dragging a folder onto the page reads it without the browser's "Upload N files to this
// site?" question that a folder picker (webkitdirectory) always shows in Chrome / Edge.
const readEntry = entry => new Promise(resolve => {
  if (!entry) return resolve([]);
  if (entry.isFile) return entry.file(f => resolve([f]), () => resolve([]));
  if (!entry.isDirectory) return resolve([]);
  const reader = entry.createReader(), all = [];
  const next = () => reader.readEntries(async batch => {
    if (!batch.length) { const nested = await Promise.all(all.map(readEntry)); return resolve(nested.flat()); }
    all.push(...batch); next();
  }, () => resolve([]));
  next();
});
const filesFromDrop = async dt => {
  const entries = [...(dt.items || [])].map(it => it.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) return (await Promise.all(entries.map(readEntry))).flat();
  return [...(dt.files || [])];
};

/* ── label cut-out (browser) ── */
const redness = (r, g, b) => Math.max(0, Math.min(255, (r - (g + b) / 2 - 60) * 3));
const toBlob = c => new Promise(res => c.toBlob(res, 'image/png'));

// Finds the red typed label in the top 30 % of the image: the first band of rows with red
// text (stopping at the leaf), and its first cluster of red columns. Returns the label as
// black-on-white at 2×, 3× and 4× (for OCR) and in colour (shown in the table).
async function cutLabel(file) {
  const bmp = await createImageBitmap(file);
  const W = bmp.width, top = Math.max(1, Math.round(bmp.height * 0.3));
  const c = document.createElement('canvas'); c.width = W; c.height = top;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  bmp.close?.();
  const d = g.getImageData(0, 0, W, top).data;
  const red = (x, y) => { const i = (y * W + x) * 4; return redness(d[i], d[i + 1], d[i + 2]); };

  let y0 = -1, y1 = -1, gap = 0;
  for (let y = 0; y < top; y++) {
    let n = 0; for (let x = 0; x < W && n < 3; x++) if (red(x, y) > 120) n++;
    if (n > 2) { if (y0 < 0) y0 = y; y1 = y; gap = 0; } else if (y0 >= 0 && ++gap > 2) break;
  }
  if (y0 < 0 || y1 - y0 < 6) return null;
  const col = new Uint8Array(W);
  for (let y = y0; y <= y1; y++) for (let x = 0; x < W; x++) if (red(x, y) > 120) col[x] = 1;
  let x0 = col.indexOf(1), x1 = x0, run = 0;
  for (let x = x0; x < W; x++) { if (col[x]) { x1 = x; run = 0; } else if (++run > 80) break; }
  const pad = 10;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(top - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;

  const mask = document.createElement('canvas'); mask.width = cw; mask.height = ch;
  const mg = mask.getContext('2d'); const id = mg.createImageData(cw, ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const v = 255 - red(x + x0, y + y0), i = (y * cw + x) * 4;
    id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255;
  }
  mg.putImageData(id, 0, 0);
  const crops = [];
  for (const s of [2, 3, 4]) {
    const o = document.createElement('canvas'); o.width = cw * s + 40; o.height = ch * s + 40;
    const og = o.getContext('2d'); og.fillStyle = '#fff'; og.fillRect(0, 0, o.width, o.height);
    og.imageSmoothingQuality = 'high'; og.drawImage(mask, 20, 20, cw * s, ch * s);
    crops.push(await toBlob(o));
  }
  const view = document.createElement('canvas'); view.width = cw; view.height = ch;
  view.getContext('2d').drawImage(c, x0, y0, cw, ch, 0, 0, cw, ch);
  return { crops, preview: view.toDataURL('image/jpeg', 0.85) };
}

/* ── choosing a reading and giving songs to images ── */
// For each image, among its readings prefer one that continues the previous leaf, then the
// most frequent one. Then two corrections from the neighbouring leaves (both stay highlighted
// for the admin to check against the label):
//  • a run reaching past the next leaf's first song is cut back to end there;
//  • a reading that does not continue the previous leaf, between two readable leaves, is
//    replaced by the songs between them.
// Finally every image whose numbers still do not fit the order of the leaves is highlighted.
const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
function chooseRanges(items) {
  let prevEnd = null;
  const val = items.map(it => {
    const cands = (it.readings || []).map(r => toRange(r.numbers)).filter(c => c.length && c.length <= 12);
    const fits = c => prevEnd == null || c[0] === prevEnd || c[0] === prevEnd + 1;
    const count = c => cands.filter(v => v.join() === c.join()).length;
    const best = [...cands].sort((a, b) => (fits(b) - fits(a)) || (count(b) - count(a)))[0] || [];
    if (best.length) prevEnd = best[best.length - 1];
    return best;
  });
  const last = v => v[v.length - 1];
  const prevEndOf = i => { for (let k = i - 1; k >= 0; k--) if (val[k].length) return last(val[k]); return null; };
  const nextStartOf = i => { for (let k = i + 1; k < val.length; k++) if (val[k].length) return val[k][0]; return null; };
  const notes = items.map(() => '');
  for (let i = 0; i < val.length; i++) {
    const v = val[i]; if (!v.length) continue;
    const pe = prevEndOf(i), ns = nextStartOf(i);
    const continues = pe == null || v[0] === pe || v[0] === pe + 1;
    if (!continues && pe != null && ns != null && ns - 1 >= pe && ns - pe <= 12) {
      val[i] = span(pe, ns - 1);
      notes[i] = 'Label not read clearly: numbers suggested from the images before and after — please check';
    } else if (ns != null && ns < last(v) && ns >= v[0]) {
      val[i] = span(v[0], ns);
      notes[i] = `Read as ${asText(v)}, which runs past the next image — shortened, please check`;
    }
  }
  return items.map((it, i) => {
    const v = val[i], pe = prevEndOf(i), ns = nextStartOf(i);
    let flag = notes[i];
    if (!flag && v.length && pe != null && !(v[0] === pe || v[0] === pe + 1)) flag = 'Does not continue the previous image — please check';
    if (!flag && v.length && ns != null && ns < last(v)) flag = 'Runs past the next image — please check';
    return { ...it, typed: asText(v), flag };
  });
}

export default function BulkManuscriptUpload({ api, cid, status, footer, onUploaded, onClose }) {
  const [images, setImages] = useState([]);       // File[]
  const [docx, setDocx] = useState(null);
  const [songs, setSongs] = useState(null);       // Map no → text
  const [docWarnings, setDocWarnings] = useState([]);
  const [items, setItems] = useState([]);         // per image: { name, file, preview, readings, typed, flag, state, error }
  const [existing, setExisting] = useState(new Set());
  const [phase, setPhase] = useState('');         // '', 'reading', 'ready', 'uploading', 'done'
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const abort = useRef(null);
  const busy = phase === 'reading' || phase === 'uploading';
  useEffect(() => () => abort.current?.abort(), []);

  const reset = () => { setItems([]); setSongs(null); setDocWarnings([]); setPhase(''); setProgress(''); setError(''); };

  const [dragOver, setDragOver] = useState(false);
  const takeImages = all => {
    const seen = new Set();   // the same file name twice (e.g. in two sub-folders) is used once
    setImages(all.filter(f => SCAN_FILE.test(f.name) && !seen.has(f.name.toLowerCase()) && seen.add(f.name.toLowerCase())).sort(byName));
    reset();
  };
  const pickImages = e => { takeImages([...(e.target.files || [])]); e.target.value = ''; };
  const dropImages = async e => {
    e.preventDefault(); setDragOver(false);
    if (busy) return;
    takeImages(await filesFromDrop(e.dataTransfer));
  };
  const readFiles = async () => {
    setError('');
    if (!cid) return setError('Please choose the Book, Main Category and Sub Category first.');
    if (!images.length) return setError('Please choose the folder of manuscript images.');
    if (!docx) return setError('Please choose the .docx file with the song texts.');
    const ctl = new AbortController(); abort.current = ctl;
    setPhase('reading');
    try {
      setProgress('Reading the document…');
      const fd = new FormData(); fd.append('docx', docx);
      const { data: doc } = await axios.post(`${api}/manuscript-import/parse-docx`, fd, { signal: ctl.signal });
      const map = new Map(doc.songs.map(s => [s.no, s.text]));
      setSongs(map); setDocWarnings(doc.warnings || []);

      setProgress('Checking songs already in this sub-category…');
      const { data: ex } = await axios.get(`${api}/songs`, { params: { cid, trash: '0', page: 1, limit: 100000 }, signal: ctl.signal });
      setExisting(new Set((ex.rows || []).map(r => Number(r.fid))));

      const read = [];
      for (let i = 0; i < images.length; i++) {
        const f = images[i];
        setProgress(`Reading the song numbers on the images… ${i + 1} / ${images.length}`);
        let label = null, readings = [], err = '';
        try {
          label = await cutLabel(f);
          if (label) {
            const lf = new FormData(); label.crops.forEach((b, k) => lf.append('crop', b, `crop${k}.png`));
            const { data } = await axios.post(`${api}/manuscript-import/read-label`, lf, { signal: ctl.signal });
            readings = data.readings || [];
          }
        } catch (e2) {
          if (axios.isCancel(e2)) throw e2;
          err = e2?.response?.data?.error || e2.message;
        }
        read.push({ name: f.name, file: f, preview: label?.preview || '', readings, error: err, state: '' });
      }
      setItems(chooseRanges(read));
      setPhase('ready'); setProgress('');
    } catch (e) {
      if (axios.isCancel(e)) return;
      setError(e?.response?.data?.error || e.message); setPhase(''); setProgress('');
    } finally { if (abort.current === ctl) abort.current = null; }
  };

  // Song numbers → images (first image naming a song gets it), with everything to report
  const plan = useMemo(() => {
    if (!songs) return null;
    const taken = new Set();
    const rows = items.map(it => {
      const named = parseTyped(it.typed);
      const mine = named.filter(n => !taken.has(n));
      mine.forEach(n => taken.add(n));
      const upload = mine.filter(n => songs.has(n) && !existing.has(n));
      return { ...it, named, mine, upload,
        noText: mine.filter(n => !songs.has(n)), already: mine.filter(n => existing.has(n)) };
    });
    const withoutImage = [...songs.keys()].filter(n => !taken.has(n) && !existing.has(n)).sort((a, b) => a - b);
    const toSave = rows.filter(r => r.upload.length && r.state !== 'done');
    return { rows, withoutImage, toSave,
      songCount: toSave.reduce((s, r) => s + r.upload.length, 0),
      alreadyCount: rows.reduce((s, r) => s + r.already.length, 0),
      noTextAll: rows.flatMap(r => r.noText),
      unlabeled: rows.filter(r => !r.named.length).map(r => r.name) };
  }, [items, songs, existing]);

  const setTyped = (i, v) => setItems(prev => prev.map((r, k) => k === i ? { ...r, typed: v, flag: '' } : r));

  const upload = async () => {
    if (!plan || !plan.toSave.length) return;
    const ctl = new AbortController(); abort.current = ctl;
    setPhase('uploading'); setError('');
    let done = 0, failed = 0;
    for (const r of plan.toSave) {
      setProgress(`Uploading ${done + failed + 1} / ${plan.toSave.length} — ${r.name}`);
      setItems(prev => prev.map(x => x.name === r.name ? { ...x, state: 'saving', error: '' } : x));
      try {
        const fd = new FormData();
        fd.append('cid', cid);                    // before the file: the server needs it first
        fd.append('status', status ?? 1);
        fd.append('bulk', '1');                   // server: never add a song number or image twice
        fd.append('image', r.file);
        for (const n of r.upload) { fd.append('fid', String(n)); fd.append('fname', songs.get(n)); }
        const { data } = await axios.post(`${api}/songs`, fd, { signal: ctl.signal });
        done++;
        const note = !data?.ids?.length ? 'already there — nothing added'
          : data.reused_image ? 'image already stored — new songs added to it'
          : data.skipped?.length ? `already there, skipped: ${asText(data.skipped)}` : '';
        setItems(prev => prev.map(x => x.name === r.name ? { ...x, state: 'done', note } : x));
        setExisting(prev => new Set([...prev, ...r.upload]));
      } catch (e) {
        if (axios.isCancel(e)) break;
        failed++;
        const msg = e?.response?.data?.error || (!e.response ? 'Network connection lost or the server did not answer' : e.message);
        setItems(prev => prev.map(x => x.name === r.name ? { ...x, state: 'error', error: msg } : x));
      }
    }
    if (abort.current === ctl) abort.current = null;
    setProgress(''); setPhase(failed ? 'ready' : 'done');
    if (failed) setError(`${failed} image(s) could not be saved (see the table). Press Upload again to retry them — saved songs are skipped.`);
    onUploaded?.();
  };

  const fileCls = 'flex items-center gap-2 px-4 py-2.5 rounded-xl bg-maroon/8 text-maroon text-xs font-black uppercase tracking-wide cursor-pointer hover:bg-maroon/15 transition-all';

  return (
    <div className="space-y-5">
      {/* Files */}
      <div className="border border-stone/10 rounded-xl p-5 space-y-4 bg-stone/[0.015]">
        <p className="text-[10px] font-black text-maroon/50 uppercase tracking-[0.2em]">கோப்புகள் / Files</p>

        <div>
          <p className="text-[10px] font-black text-stone/40 uppercase tracking-widest mb-2">சுவடிப் படங்கள் / Manuscript images</p>
          <div
            onDragOver={e => { e.preventDefault(); if (!busy) setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={dropImages}
            className={`rounded-xl border-2 border-dashed px-4 py-5 text-center transition-all ${dragOver ? 'border-maroon bg-maroon/5' : 'border-stone/15 bg-white'} ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
            <FolderOpen className="w-6 h-6 mx-auto text-maroon/50 mb-1.5" />
            <p className="text-xs font-bold text-maroon">படங்கள் உள்ள கோப்புறையை இங்கே இழுத்து விடவும் / Drag the image folder here</p>
            <p className="text-[10px] text-stone/40 my-1.5">அல்லது / or</p>
            <label className={fileCls + ' inline-flex'}>
              <ImageIcon className="w-4 h-4" /> படங்களைத் தேர்வு செய் / Choose images
              <input type="file" className="hidden" multiple accept="image/jpeg,image/webp,image/gif,image/bmp,image/avif,.jpg,.jpeg,.webp,.gif,.bmp,.avif" onChange={pickImages} />
            </label>
            <p className="text-[10px] text-stone/35 mt-1.5">In the window, open the folder and press Ctrl + A to select all images</p>
          </div>
          {images.length > 0 && (
            <p className="text-[11px] text-stone/50 mt-2">{images.length} images: {images.slice(0, 6).map(f => f.name).join(', ')}{images.length > 6 ? ' …' : ''}</p>
          )}
        </div>

        <div>
          <p className="text-[10px] font-black text-stone/40 uppercase tracking-widest mb-2">பாடல் உரை (.docx) / Song texts (.docx)</p>
          <label className={fileCls + (busy ? ' pointer-events-none opacity-50' : '')}>
            <FileText className="w-4 h-4" /> ஆவணத்தைத் தேர்வு செய் / Choose .docx
            <input type="file" className="hidden" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={e => { setDocx(e.target.files[0] || null); reset(); e.target.value = ''; }} />
          </label>
          {docx && <p className="text-[11px] text-stone/50 mt-2">{docx.name}</p>}
        </div>

        <button type="button" onClick={readFiles} disabled={busy}
          className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-gold/20 text-maroon font-black text-xs uppercase tracking-widest hover:bg-gold/35 transition-all disabled:opacity-50">
          {phase === 'reading' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanText className="w-4 h-4" />}
          கோப்புகளைப் படி / Read files
        </button>
        {progress && <p className="text-[11px] font-bold text-maroon/70">{progress}</p>}
      </div>

      {/* Review */}
      {plan && phase !== 'reading' && (
        <div className="space-y-3">
          <div className="text-[11px] text-stone/60 space-y-1">
            <p><b className="text-maroon">{songs.size}</b> songs in the document · <b className="text-maroon">{items.length}</b> images ·
              {' '}<b className="text-maroon">{plan.songCount}</b> songs on <b className="text-maroon">{plan.toSave.length}</b> images will be uploaded</p>
            <p className="text-stone/40">Check the song numbers against each label and correct them if needed (e.g. <span className="font-mono">1-5</span> or <span className="font-mono">9, 10</span>; leave empty to skip an image).
              A song on two leaves is filed under the leaf where it starts.</p>
          </div>

          {[
            ...docWarnings,
            plan.rows.some(r => r.flag) ? `${plan.rows.filter(r => r.flag).length} image(s) are highlighted: their numbers do not fit the order of the leaves — please compare them with the label and correct them.` : '',
            plan.alreadyCount ? `${plan.alreadyCount} songs are already in this sub-category and will be skipped.` : '',
            plan.unlabeled.length ? `No song numbers found on ${plan.unlabeled.length} image(s) (${plan.unlabeled.slice(0, 8).join(', ')}${plan.unlabeled.length > 8 ? ' …' : ''}): they are skipped unless you type their numbers.` : '',
            plan.withoutImage.length ? `Songs in the document with no image: ${asText(plan.withoutImage)} — they are not uploaded.` : '',
            plan.noTextAll.length ? `Numbers on images with no text in the document: ${asText(plan.noTextAll)} — not uploaded.` : '',
          ].filter(w => w && phase !== 'done').map((w, i) => (
            <p key={i} className="flex gap-2 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {w}
            </p>
          ))}

          <div className="border border-stone/10 rounded-xl overflow-hidden">
            <div className="max-h-[45vh] overflow-y-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-stone/5 sticky top-0">
                  <tr className="text-[9px] font-black text-stone/45 uppercase tracking-widest">
                    <th className="px-3 py-2">Image</th><th className="px-3 py-2">Label on the image</th>
                    <th className="px-3 py-2 w-28">Song numbers</th><th className="px-3 py-2">Will upload</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.rows.map((r, i) => (
                    <tr key={r.name} className={`border-t border-stone/8 align-top ${r.flag ? 'bg-amber-50/70' : !r.named.length ? 'bg-stone/[0.03]' : ''}`}>
                      <td className="px-3 py-2 font-mono text-maroon/70 whitespace-nowrap">{r.name}</td>
                      <td className="px-3 py-2">
                        {r.preview ? <img src={r.preview} alt={`Label of ${r.name}`} className="max-h-7 max-w-[260px] object-contain object-left" />
                          : <span className="text-stone/35">{r.error || 'no red label found'}</span>}
                        {r.flag && <p className="text-amber-700 font-bold mt-1">{r.flag}</p>}
                      </td>
                      <td className="px-3 py-2">
                        <input value={r.typed} onChange={e => setTyped(i, e.target.value)} disabled={busy || r.state === 'done'}
                          className="w-full bg-white border border-stone/15 rounded-md px-2 py-1 font-mono text-maroon focus:outline-none focus:ring-2 focus:ring-maroon/20" placeholder="skip" />
                      </td>
                      <td className="px-3 py-2">
                        {r.state === 'done' ? <>
                              <span className="flex items-center gap-1 text-emerald-700 font-bold"><CheckCircle2 className="w-3.5 h-3.5" /> saved</span>
                              {r.note && <p className="text-stone/45">{r.note}</p>}
                            </>
                          : r.state === 'saving' ? <span className="flex items-center gap-1 text-maroon"><Loader2 className="w-3.5 h-3.5 animate-spin" /> saving</span>
                          : <>
                              {r.upload.length ? <span className="font-bold text-maroon">{asText(r.upload)}</span> : <span className="text-stone/35">—</span>}
                              {r.already.length > 0 && <p className="text-stone/40">already there: {asText(r.already)}</p>}
                              {r.named.length > 0 && !r.mine.length && <p className="text-stone/40">its songs are on the previous image</p>}
                              {r.state === 'error' && <p className="flex items-center gap-1 text-red-600 font-bold"><XCircle className="w-3.5 h-3.5" /> {r.error}</p>}
                            </>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {phase === 'done' && (
        <p className="flex gap-2 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" /> Uploaded. The manuscripts now appear on the search page under this sub-category.
        </p>
      )}
      {error && <div role="alert" className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">{error}</div>}

      {/* Status + actions */}
      <div className="pt-2 border-t border-stone/8 flex items-center gap-4">
        {footer}
        <div className="flex gap-3 flex-1">
          <button type="button" onClick={upload} disabled={busy || !plan || !plan.toSave.length}
            className="flex-1 bg-maroon text-white py-3.5 rounded-xl font-black uppercase tracking-widest hover:bg-maroon-dark transition-all shadow-lg shadow-maroon/20 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
            {phase === 'uploading' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {phase === 'uploading' ? 'Uploading…' : plan && plan.toSave.length ? `Upload ${plan.toSave.length} images` : 'Upload'}
          </button>
          <button type="button" onClick={onClose}
            className="flex-1 bg-stone/5 text-stone/40 py-3.5 rounded-xl font-black uppercase tracking-widest hover:bg-stone/10 transition-all">
            {phase === 'done' ? 'Close' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}
