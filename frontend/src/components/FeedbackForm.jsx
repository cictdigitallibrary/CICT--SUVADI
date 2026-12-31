import { useState } from 'react';
import axios from 'axios';
import { useLanguage } from '../context/LanguageContext';

const API = import.meta.env.VITE_API_URL || 'http://localhost:3001';

// The fields of the Google Form this replaces (same order, same required fields)
const FIELDS = [
  { key: 'name',        ta: 'பெயர்',             en: 'Name',                   required: true,  type: 'text',  autoComplete: 'name', max: 200 },
  { key: 'email',       ta: 'மின்னஞ்சல் முகவரி', en: 'Email id',               required: true,  type: 'email', autoComplete: 'email', max: 254 },
  { key: 'phone',       ta: 'அலைபேசி எண்',       en: 'Cell No',                required: false, type: 'tel',   autoComplete: 'tel', max: 20, inputMode: 'tel' },
  { key: 'designation', ta: 'பணி நிலை',          en: 'Designation',            required: true,  type: 'text',  autoComplete: 'organization-title', max: 200 },
  { key: 'institution', ta: 'நிறுவனம்',          en: 'Institute/Organisation', required: true,  type: 'text',  autoComplete: 'organization', max: 300 },
  { key: 'comment',     ta: 'கருத்து',            en: 'Comment',                required: true,  type: 'textarea', max: 5000 },
];
const EMPTY = { name: '', email: '', phone: '', designation: '', institution: '', comment: '', website: '' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * The website's feedback form. Submissions are stored on the SUVADI server and shown
 * in the admin panel's Feedback tab.
 */
export default function FeedbackForm() {
  const { t, language } = useLanguage();
  const [values, setValues] = useState(EMPTY);
  const [invalid, setInvalid] = useState({});
  const [status, setStatus] = useState('idle');   // idle | sending | sent
  const [error, setError] = useState('');

  const set = (k, v) => {
    setValues(p => ({ ...p, [k]: v }));
    if (invalid[k]) setInvalid(p => ({ ...p, [k]: false }));
  };

  const check = () => {
    const bad = {};
    for (const f of FIELDS) {
      const v = values[f.key].trim();
      if (f.required && !v) bad[f.key] = t('இப்புலம் கட்டாயம்', 'This field is required');
    }
    if (!bad.email && !EMAIL.test(values.email.trim())) bad.email = t('சரியான மின்னஞ்சல் முகவரியை உள்ளிடவும்', 'Enter a valid email address');
    const phone = values.phone.replace(/[\s\-()]/g, '');
    if (phone && !/^\+?\d{6,15}$/.test(phone)) bad.phone = t('எண்கள் மட்டும் உள்ளிடவும்', 'Enter digits only');
    return bad;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (status === 'sending') return;
    const bad = check();
    setInvalid(bad);
    if (Object.keys(bad).length) {
      setError(t('குறிக்கப்பட்ட புலங்களைச் சரிசெய்யவும்.', 'Please correct the marked fields.'));
      document.getElementById(`fb-${Object.keys(bad)[0]}`)?.focus();
      return;
    }
    setStatus('sending'); setError('');
    try {
      await axios.post(`${API}/api/feedback`, { ...values, language });
      setStatus('sent');
      setValues(EMPTY);
    } catch (err) {
      const d = err.response?.data;
      setError(d ? (language === 'ta' ? d.error_ta || d.error : d.error)
        : t('அனுப்ப இயலவில்லை. இணைய இணைப்பைச் சரிபார்த்து மீண்டும் முயலவும்.', 'Could not send. Please check your connection and try again.'));
      if (d?.fields) setInvalid(Object.fromEntries(d.fields.map(k => [k, true])));
      setStatus('idle');
    }
  };

  if (status === 'sent') {
    return (
      <div className="text-center py-12 px-4" role="status">
        <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-gold/15 flex items-center justify-center text-3xl text-maroon">✓</div>
        <p className="tamil-heading text-2xl text-maroon mb-3">{t('நன்றி!', 'Thank you!')}</p>
        <p className="tamil-body text-stone/70 mb-8">
          {t('உங்கள் கருத்து பதிவு செய்யப்பட்டது.', 'Your feedback has been recorded.')}
        </p>
        <button type="button" onClick={() => setStatus('idle')}
          className="px-6 py-2.5 rounded-lg border border-maroon/20 text-maroon text-sm font-bold hover:bg-maroon hover:text-white transition-all">
          {t('மற்றொரு கருத்தை அனுப்ப', 'Send another response')}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      {FIELDS.map(f => {
        const id = `fb-${f.key}`;
        const bad = invalid[f.key];
        const common = {
          id, name: f.key, value: values[f.key], maxLength: f.max,
          onChange: e => set(f.key, e.target.value),
          'aria-invalid': bad ? 'true' : undefined,
          'aria-required': f.required ? 'true' : undefined,
          'aria-describedby': typeof bad === 'string' ? `${id}-err` : undefined,
          className: `contact-input w-full px-4 py-3 text-stone text-base outline-none ${bad ? '!border-red-500' : ''}`,
        };
        return (
          <div key={f.key}>
            <label htmlFor={id} className="block tamil-text text-sm font-bold text-maroon mb-2">
              {t(f.ta, f.en)}
              {f.required && <span className="text-red-600 ml-1" aria-hidden="true">*</span>}
            </label>
            {f.type === 'textarea'
              ? <textarea {...common} rows={5} className={`${common.className} resize-y min-h-[120px]`} />
              : <input {...common} type={f.type} autoComplete={f.autoComplete} inputMode={f.inputMode} />}
            {typeof bad === 'string' && <p id={`${id}-err`} className="mt-1.5 text-xs text-red-600">{bad}</p>}
          </div>
        );
      })}

      {/* Hidden from people; filled only by automated form-fillers */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="fb-website">Website</label>
        <input id="fb-website" name="website" type="text" tabIndex={-1} autoComplete="off"
          value={values.website} onChange={e => set('website', e.target.value)} />
      </div>

      <p className="text-xs text-stone/50">
        <span className="text-red-600">*</span> {t('கட்டாயப் புலங்கள்', 'Required fields')}
      </p>

      {error && <p className="text-sm text-red-600 font-medium" role="alert">{error}</p>}

      <button type="submit" disabled={status === 'sending'}
        className="w-full bg-maroon text-white py-3.5 rounded-xl font-bold tracking-wide hover:bg-gold hover:text-maroon transition-all shadow-lg disabled:opacity-60 disabled:cursor-wait">
        {status === 'sending' ? t('அனுப்பப்படுகிறது…', 'Sending…') : t('சமர்ப்பிக்க', 'Submit')}
      </button>
    </form>
  );
}
