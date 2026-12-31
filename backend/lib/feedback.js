/**
 * feedback.js — the website's own feedback form (Contact page and /feedback), which
 * replaces the embedded Google Form, and the admin Feedback tab.
 *
 * Fields are those of the Google Form it replaces:
 *   பெயர் / Name *, மின்னஞ்சல் முகவரி / Email id *, அலைபேசி எண் / Cell No,
 *   பணி நிலை / Designation *, நிறுவனம் / Institute/Organisation *, கருத்து / Comment *
 *
 * Its own table (`feedback`); nothing else is read or written.
 *
 * Public:  POST /api/feedback
 * Admin:   GET /api/admin/feedback, GET /api/admin/feedback/export (CSV),
 *          PUT /api/admin/feedback/:id/read, DELETE /api/admin/feedback/:id,
 *          GET /api/admin/feedback/:id/replies, POST /api/admin/feedback/:id/reply
 *          (the reply is emailed to the address given in the feedback — lib/mailer.js —
 *          and kept in `feedback_replies`)
 *          (registered after the /api/admin sign-in check in index.js)
 */
const { extractIp } = require('../analytics');
const { sendMail, isConfigured: mailConfigured } = require('./mailer');

const REPLY_LIMIT = 10000;
const escHtml = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const LIMITS = { name: 200, email: 254, phone: 20, designation: 200, institution: 300, comment: 5000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Per-visitor limit against floods: at most 5 submissions in 10 minutes from one address
const WINDOW_MS = 10 * 60 * 1000, MAX_PER_WINDOW = 5;
const recent = new Map();   // ip → [timestamps]
function overLimit(ip) {
  const now = Date.now();
  const list = (recent.get(ip) || []).filter(t => now - t < WINDOW_MS);
  if (list.length >= MAX_PER_WINDOW) { recent.set(ip, list); return true; }
  list.push(now); recent.set(ip, list);
  if (recent.size > 5000) {   // keep memory bounded
    for (const [k, v] of recent) if (!v.some(t => now - t < WINDOW_MS)) recent.delete(k);
  }
  return false;
}

/** Trimmed text with control characters removed (line breaks kept for the comment) */
function clean(v, keepNewlines = false) {
  if (typeof v !== 'string') return '';
  const s = keepNewlines
    ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    : v.replace(/[\u0000-\u001F\u007F]/g, ' ');
  return s.trim();
}

/** Returns { values } or { error: { ta, en } } */
function validate(body) {
  const b = body || {};
  const v = {
    name: clean(b.name),
    email: clean(b.email),
    phone: clean(b.phone).replace(/[\s\-()]/g, ''),
    designation: clean(b.designation),
    institution: clean(b.institution),
    comment: clean(b.comment, true),
  };
  const missing = ['name', 'email', 'designation', 'institution', 'comment'].filter(k => !v[k]);
  if (missing.length) return { error: { ta: 'அனைத்துக் கட்டாயப் புலங்களையும் நிரப்பவும்.', en: 'Please fill in all required fields.' }, fields: missing };
  for (const k of Object.keys(LIMITS)) {
    if (v[k].length > LIMITS[k]) return { error: { ta: 'உள்ளீடு மிக நீளமாக உள்ளது.', en: 'An entry is too long.' }, fields: [k] };
  }
  if (!EMAIL.test(v.email)) return { error: { ta: 'சரியான மின்னஞ்சல் முகவரியை உள்ளிடவும்.', en: 'Please enter a valid email address.' }, fields: ['email'] };
  if (v.phone && !/^\+?\d{6,15}$/.test(v.phone)) return { error: { ta: 'அலைபேசி எண்ணில் எண்கள் மட்டும் இருக்க வேண்டும்.', en: 'The cell number should contain digits only.' }, fields: ['phone'] };
  return { values: v };
}

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;   // stop spreadsheet formulas
  return '"' + s.replace(/"/g, '""') + '"';
}

module.exports = function registerFeedback(app, { db }) {
  db.query(`CREATE TABLE IF NOT EXISTS feedback (
      id          SERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      email       TEXT NOT NULL,
      phone       TEXT,
      designation TEXT NOT NULL,
      institution TEXT NOT NULL,
      comment     TEXT NOT NULL,
      language    TEXT,
      is_read     BOOLEAN NOT NULL DEFAULT FALSE,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`)
    .then(() => db.query('CREATE INDEX IF NOT EXISTS feedback_created_at_idx ON feedback (created_at DESC)'))
    // Replies sent from the admin Feedback tab (several per feedback possible)
    .then(() => db.query(`CREATE TABLE IF NOT EXISTS feedback_replies (
      id           SERIAL PRIMARY KEY,
      feedback_id  INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
      message      TEXT NOT NULL,
      sent_to      TEXT NOT NULL,
      sent_by      TEXT,
      sent_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`))
    .then(() => db.query('CREATE INDEX IF NOT EXISTS feedback_replies_feedback_idx ON feedback_replies (feedback_id, sent_at)'))
    .catch(e => console.error('Feedback table ensure error:', e.message));

  // ── Public: submit ──────────────────────────────────────────────────────────
  app.post('/api/feedback', async (req, res) => {
    try {
      const body = req.body || {};
      // Hidden field that people never see or fill; automated form-fillers do
      if (typeof body.website === 'string' && body.website.trim()) return res.json({ success: true });

      const r = validate(body);
      if (r.error) return res.status(400).json({ error: r.error.en, error_ta: r.error.ta, fields: r.fields });

      if (overLimit(extractIp(req) || 'unknown')) {
        return res.status(429).json({
          error: 'Too many submissions. Please try again in a few minutes.',
          error_ta: 'பல முறை அனுப்பப்பட்டுள்ளது. சில நிமிடங்கள் கழித்து மீண்டும் முயலவும்.',
        });
      }
      const v = r.values;
      const language = body.language === 'ta' || body.language === 'en' ? body.language : null;
      await db.query(
        `INSERT INTO feedback (name, email, phone, designation, institution, comment, language)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [v.name, v.email, v.phone || null, v.designation, v.institution, v.comment, language]
      );
      res.json({ success: true });
    } catch (e) {
      console.error('[feedback] save failed:', e.message);
      res.status(500).json({ error: 'Could not save your feedback. Please try again.', error_ta: 'உங்கள் கருத்தைச் சேமிக்க இயலவில்லை. மீண்டும் முயலவும்.' });
    }
  });

  // ── Admin ───────────────────────────────────────────────────────────────────
  function whereClause(q) {
    const params = [], cond = [];
    const search = typeof q.search === 'string' ? q.search.trim() : '';
    if (search) {
      params.push(`%${search}%`);
      const p = `$${params.length}`;
      cond.push(`(name ILIKE ${p} OR email ILIKE ${p} OR phone ILIKE ${p} OR designation ILIKE ${p} OR institution ILIKE ${p} OR comment ILIKE ${p})`);
    }
    if (q.unread === '1') cond.push('is_read = false');
    return { where: cond.length ? `WHERE ${cond.join(' AND ')}` : '', params };
  }

  app.get('/api/admin/feedback', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
      const { where, params } = whereClause(req.query);
      const [rows, count, unread] = await Promise.all([
        db.query(`SELECT f.*,
                    (SELECT COUNT(*)::int FROM feedback_replies r WHERE r.feedback_id = f.id) AS reply_count,
                    (SELECT MAX(r.sent_at) FROM feedback_replies r WHERE r.feedback_id = f.id) AS last_reply_at
                     FROM feedback f ${where} ORDER BY f.created_at DESC, f.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, (page - 1) * limit]),
        db.query(`SELECT COUNT(*)::int AS c FROM feedback ${where}`, params),
        db.query('SELECT COUNT(*)::int AS c FROM feedback WHERE is_read = false'),
      ]);
      res.json({ rows: rows.rows, total: count.rows[0].c, unread: unread.rows[0].c, mail_configured: mailConfigured() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // All matching feedback as a CSV file (opens in Excel with Tamil intact)
  app.get('/api/admin/feedback/export', async (req, res) => {
    try {
      const { where, params } = whereClause(req.query);
      const { rows } = await db.query(`SELECT * FROM feedback ${where} ORDER BY created_at DESC, id DESC`, params);
      const head = ['Date', 'Name', 'Email', 'Cell No', 'Designation', 'Institute/Organisation', 'Comment', 'Read'];
      const lines = [head.map(csvCell).join(',')].concat(rows.map(r => [
        new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        r.name, r.email, r.phone, r.designation, r.institution, r.comment, r.is_read ? 'Yes' : 'No',
      ].map(csvCell).join(',')));
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="suvadi-feedback-${stamp}.csv"`);
      res.send('﻿' + lines.join('\r\n'));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.put('/api/admin/feedback/:id/read', async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id) return res.status(400).json({ error: 'Invalid id' });
      const read = !(req.body && req.body.read === false);
      const r = await db.query('UPDATE feedback SET is_read = $1 WHERE id = $2', [read, id]);
      if (!r.rowCount) return res.status(404).json({ error: 'Feedback not found' });
      res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Replies already sent for one feedback, oldest first
  app.get('/api/admin/feedback/:id/replies', async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id) return res.status(400).json({ error: 'Invalid id' });
      const { rows } = await db.query(
        'SELECT id, message, sent_to, sent_by, sent_at FROM feedback_replies WHERE feedback_id = $1 ORDER BY sent_at, id', [id]);
      res.json({ rows, mail_configured: mailConfigured() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Email a reply to the address given in the feedback; it is recorded only once it was sent
  app.post('/api/admin/feedback/:id/reply', async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id) return res.status(400).json({ error: 'Invalid id' });
      const message = clean(req.body && req.body.message, true);
      if (!message) return res.status(400).json({ error: 'Please write the reply first.' });
      if (message.length > REPLY_LIMIT) return res.status(400).json({ error: `The reply is too long (at most ${REPLY_LIMIT} characters).` });
      const { rows: [fb] } = await db.query('SELECT * FROM feedback WHERE id = $1', [id]);
      if (!fb) return res.status(404).json({ error: 'Feedback not found' });
      if (!EMAIL.test(fb.email)) return res.status(400).json({ error: 'This feedback has no valid email address to reply to.' });

      const sentOn = new Date(fb.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
      const subject = 'சுவடி – உங்கள் கருத்துக்குப் பதில் / Reply to your feedback – Suvadi, CICT';
      const signature = 'சுவடியியல் புலம் / Faculty of Manuscriptology\nசெம்மொழித் தமிழாய்வு மத்திய நிறுவனம் / Central Institute of Classical Tamil, Chennai\nhttps://suvadi.cict.in';
      const text = `${fb.name},\n\n${message}\n\n—\n${signature}\n\n` +
        `உங்கள் கருத்து / Your feedback (${sentOn}):\n> ${fb.comment.split('\n').join('\n> ')}`;
      const html = `<div style="font-family:Arial,'Noto Sans Tamil',sans-serif;font-size:15px;line-height:1.6;color:#2b2420">
        <p>${escHtml(fb.name)},</p>
        <div style="white-space:pre-wrap">${escHtml(message)}</div>
        <p style="margin-top:24px;color:#5c0a0a;font-size:13px">—<br>${signature.split('\n').map(escHtml).join('<br>')}</p>
        <div style="margin-top:24px;padding:12px 16px;border-left:3px solid #c9973b;background:#faf6ee;color:#6b6058;font-size:13px">
          <div style="font-weight:bold;margin-bottom:6px">உங்கள் கருத்து / Your feedback (${escHtml(sentOn)}):</div>
          <div style="white-space:pre-wrap">${escHtml(fb.comment)}</div>
        </div></div>`;

      try {
        await sendMail({ to: fb.email, subject, text, html });
      } catch (err) {
        console.error('[feedback] reply email failed:', err.message);
        const notSet = err.code === 'MAIL_NOT_CONFIGURED';
        return res.status(notSet ? 503 : 502).json({
          error: notSet ? err.message : `The email could not be sent: ${err.message}`,
          mail_configured: !notSet,
        });
      }
      const by = (req.user && (req.user.username || req.user.email)) || null;
      const { rows: [saved] } = await db.query(
        `INSERT INTO feedback_replies (feedback_id, message, sent_to, sent_by) VALUES ($1, $2, $3, $4)
         RETURNING id, message, sent_to, sent_by, sent_at`, [id, message, fb.email, by]);
      await db.query('UPDATE feedback SET is_read = true WHERE id = $1', [id]);
      res.json({ success: true, reply: saved });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.delete('/api/admin/feedback/:id', async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id) return res.status(400).json({ error: 'Invalid id' });
      const r = await db.query('DELETE FROM feedback WHERE id = $1', [id]);
      if (!r.rowCount) return res.status(404).json({ error: 'Feedback not found' });
      res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};

module.exports.validate = validate;
