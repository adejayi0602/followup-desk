import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, STATUS_LABEL, type Message, type RequestDetail } from '../api.ts';

function label(m: Message): string {
  if (m.kind === 'note') return m.author === 'system' ? 'System' : `Note · ${String(m.meta.agent ?? 'Agent')}`;
  if (m.author === 'customer') return 'Customer';
  if (m.author === 'agent') return String(m.meta.agent ?? 'Agent');
  return m.kind === 'followup' ? `AI follow-up #${String(m.meta.followup ?? '')}` : 'AI';
}

export function RequestPage() {
  const { id = '' } = useParams();
  const [r, setR] = useState<RequestDetail | null>(null);
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api.request(id).then(setR, (err) => setError(err instanceof ApiError ? err.message : 'Could not load.')), [id]);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- loading from the API is what this effect is for
    void load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  async function act(fn: () => Promise<RequestDetail>) {
    setBusy(true);
    setError(null);
    try {
      setR(await fn());
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function sendReply(e: FormEvent) {
    e.preventDefault();
    if (await act(() => api.reply(id, reply.trim()))) setReply('');
  }
  async function addNote(e: FormEvent) {
    e.preventDefault();
    if (await act(() => api.note(id, note.trim()))) setNote('');
  }

  if (!r) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;

  return (
    <div className="stack">
      <Link to="/agent" className="muted small">← Inbox</Link>
      <div className="request-head">
        <div>
          <h1>{r.subject}</h1>
          <span className="muted">
            {r.customer.name} · {r.customer.email} · {r.channel === 'email' ? 'Email' : 'Chat'}
          </span>
        </div>
        <span className={`pill ${r.status}`}>{STATUS_LABEL[r.status]}</span>
      </div>

      {r.status === 'escalated' && r.escalationReason && <p className="banner">⚑ {r.escalationReason}</p>}

      <div className="actions">
        {r.aiEnabled ? (
          <button className="secondary" disabled={busy} onClick={() => act(() => api.setAi(id, false))}>Take over (turn AI off)</button>
        ) : (
          <button className="secondary" disabled={busy} onClick={() => act(() => api.setAi(id, true))}>Hand back to AI</button>
        )}
        {r.status !== 'resolved' && <button className="secondary" disabled={busy} onClick={() => act(() => api.setStatus(id, 'resolved'))}>Mark resolved</button>}
        {r.status !== 'escalated' && r.status !== 'resolved' && (
          <button className="secondary" disabled={busy} onClick={() => act(() => api.setStatus(id, 'escalated'))}>Escalate</button>
        )}
        <span className="muted small">
          AI {r.aiEnabled ? 'on' : 'off'} · {r.aiReplies} AI replies · {r.followupsSent} follow-ups this spell
        </span>
      </div>

      <ol className="thread card">
        {r.messages.map((m) => (
          <li key={m.id} className={`msg ${m.kind === 'note' ? 'note' : m.author}`}>
            <div className="msg-head">
              <strong>{label(m)}</strong>
              <span className="muted small">{new Date(m.createdAt).toLocaleString()}</span>
            </div>
            <p>{m.body}</p>
            {m.author === 'ai' && typeof m.meta.reason === 'string' && m.meta.reason && (
              <p className="muted small">AI chose “{String(m.meta.action)}”: {m.meta.reason}</p>
            )}
          </li>
        ))}
      </ol>

      {error && <p className="error" role="alert">{error}</p>}

      <form onSubmit={sendReply} className="card stack">
        <label>
          Reply to {r.customer.name}
          <textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={4000} />
          <small className="muted">Sent by email{r.channel === 'chat' ? ' with a link back to the chat' : ''}. Replying turns the AI off for this request.</small>
        </label>
        <button className="primary" disabled={busy || !reply.trim()}>Send reply</button>
      </form>

      <form onSubmit={addNote} className="card stack">
        <label>
          Internal note (customer can't see this)
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} />
        </label>
        <button className="secondary" disabled={busy || !note.trim()}>Add note</button>
      </form>
    </div>
  );
}
