import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError } from '../api.ts';

/** For requests that arrive another way (a phone call, a walk-in): the AI answers by email and follows up. */
export function NewRequestPage() {
  const navigate = useNavigate();
  const [f, setF] = useState({ customerName: '', customerEmail: '', subject: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.createRequest(f);
      navigate(`/agent/requests/${r.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the request.');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card stack narrow-left">
      <h1>Log a request</h1>
      <p className="muted">For a request that came in by phone or in person. The AI emails the customer an answer and follows up if they go quiet.</p>
      <label>Customer name<input value={f.customerName} onChange={set('customerName')} required /></label>
      <label>Customer email<input type="email" value={f.customerEmail} onChange={set('customerEmail')} required /></label>
      <label>Subject<input value={f.subject} onChange={set('subject')} required maxLength={200} /></label>
      <label>What the customer asked<textarea rows={4} value={f.message} onChange={set('message')} required maxLength={4000} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create and let the AI answer'}</button>
    </form>
  );
}
