import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError } from '../api.ts';

export function SupportPage() {
  const navigate = useNavigate();
  const [business, setBusiness] = useState('Support');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.info().then((i) => setBusiness(i.businessName), () => {});
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const chat = await api.startChat(name, email, message);
      navigate(`/c/${chat.token}`, { state: chat });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
      setBusy(false);
    }
  }

  return (
    <div className="customer-shell">
      <header className="customer-head">
        <span className="logo" aria-hidden="true" />
        <strong>{business}</strong>
      </header>
      <main className="card narrow">
        <h1>How can we help?</h1>
        <p className="muted">Ask anything. You'll get an answer straight away, and a person will step in if needed.</p>
        <form onSubmit={submit} className="stack">
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={80} />
          </label>
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            <small className="muted">We'll email you if we need to follow up.</small>
          </label>
          <label>
            Your question
            <textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={4000} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>
            {busy ? 'Getting you an answer…' : 'Start chat'}
          </button>
        </form>
      </main>
    </div>
  );
}
