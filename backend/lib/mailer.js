/**
 * mailer.js — sends email from the website (admin replies to feedback).
 *
 * Settings in backend/.env (never in Git):
 *   SMTP_HOST      mail server, e.g. smtp.gmail.com or the institute's mail server
 *   SMTP_PORT      587 (STARTTLS, default) or 465 (SSL)
 *   SMTP_SECURE    true for port 465; otherwise leave out
 *   SMTP_USER      the mailbox login, e.g. suvadi@cict.in
 *   SMTP_PASS      its password (for Gmail / Google Workspace: an App Password)
 *   MAIL_FROM      optional sender shown to people, default "Suvadi – CICT <SMTP_USER>"
 *   MAIL_REPLY_TO  optional address that receives the person's answers, default MAIL_FROM
 */
const nodemailer = require('nodemailer');

let transport = null;

const isConfigured = () => !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);

function getTransport() {
  if (!transport) {
    const port = parseInt(process.env.SMTP_PORT, 10) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE === 'true' || port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }
  return transport;
}

const fromAddress = () => process.env.MAIL_FROM || `"Suvadi – CICT" <${process.env.SMTP_USER}>`;

/** Sends one email. Throws with a readable message when sending fails. */
async function sendMail({ to, subject, text, html }) {
  if (!isConfigured()) {
    const e = new Error('Email is not set up on the server (SMTP_HOST, SMTP_USER and SMTP_PASS in backend/.env).');
    e.code = 'MAIL_NOT_CONFIGURED';
    throw e;
  }
  return getTransport().sendMail({
    from: fromAddress(),
    replyTo: process.env.MAIL_REPLY_TO || undefined,
    to, subject, text, html,
  });
}

module.exports = { sendMail, isConfigured };
