/**
 * FeedbackReply — reply box inside the admin Feedback detail window.
 *
 * Shows the replies already sent for this feedback and a text box. "Send reply" has the
 * server email the reply to the address given in the feedback (POST /feedback/:id/reply);
 * it is listed here only after the email was sent.
 */
import { useEffect, useState } from 'react';
import axios from 'axios';
import { Send, Loader2, CheckCircle2, AlertTriangle, Mail } from 'lucide-react';

const when = d => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export default function FeedbackReply({ api, feedback, onSent }) {
  const [replies, setReplies] = useState(null);
  const [mailReady, setMailReady] = useState(true);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sentNote, setSentNote] = useState('');

  useEffect(() => {
    let live = true;
    axios.get(`${api}/feedback/${feedback.id}/replies`)
      .then(r => { if (live) { setReplies(r.data.rows || []); setMailReady(r.data.mail_configured !== false); } })
      .catch(() => { if (live) setReplies([]); });
    return () => { live = false; };
  }, [api, feedback.id]);

  const send = async () => {
    if (!message.trim() || sending) return;
    setSending(true); setError(''); setSentNote('');
    try {
      const { data } = await axios.post(`${api}/feedback/${feedback.id}/reply`, { message });
      setReplies(prev => [...(prev || []), data.reply]);
      setMessage('');
      setSentNote(`Sent to ${feedback.email}`);
      onSent?.();
    } catch (e) {
      setError(e?.response?.data?.error || (!e.response ? 'The server did not answer. Please try again.' : e.message));
      if (e?.response?.data?.mail_configured === false) setMailReady(false);
    } finally { setSending(false); }
  };

  return (
    <div className="space-y-3 border-t border-stone/10 pt-4">
      <p className="text-[10px] font-black text-stone/35 uppercase tracking-widest">பதில் / Reply</p>

      {replies && replies.length > 0 && (
        <div className="space-y-2">
          {replies.map(r => (
            <div key={r.id} className="rounded-xl bg-emerald-50/60 border border-emerald-100 p-3.5">
              <p className="text-[10px] text-emerald-800/70 font-bold mb-1.5 flex items-center gap-1.5">
                <CheckCircle2 className="w-3 h-3" /> Sent {when(r.sent_at)} to {r.sent_to}{r.sent_by ? ` · by ${r.sent_by}` : ''}
              </p>
              <p className="text-sm text-stone/75 whitespace-pre-wrap break-words leading-relaxed">{r.message}</p>
            </div>
          ))}
        </div>
      )}

      {!mailReady && (
        <p className="flex gap-2 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          Email sending is not set up on the server yet, so replies cannot be sent (SMTP settings in backend/.env).
        </p>
      )}

      <textarea rows={5} value={message} onChange={e => { setMessage(e.target.value); setSentNote(''); }}
        maxLength={10000} disabled={sending}
        placeholder={`Write your reply to ${feedback.name}… It will be emailed to ${feedback.email}`}
        className="w-full bg-stone/5 border border-stone/10 rounded-xl px-4 py-3 text-sm text-stone/80 focus:ring-2 focus:ring-maroon/20 focus:outline-none resize-y leading-relaxed" />

      {error && <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-bold">{error}</div>}
      {sentNote && <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-700"><CheckCircle2 className="w-3.5 h-3.5" /> {sentNote}</p>}

      <button type="button" onClick={send} disabled={sending || !message.trim() || !mailReady}
        className="w-full flex items-center justify-center gap-2 bg-maroon text-white py-3 rounded-xl font-black text-[11px] uppercase tracking-widest hover:bg-maroon-dark transition-all disabled:opacity-40 disabled:cursor-not-allowed">
        {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        {sending ? 'Sending…' : <>Send reply <Mail className="w-3.5 h-3.5 opacity-60" /> {feedback.email}</>}
      </button>
    </div>
  );
}
