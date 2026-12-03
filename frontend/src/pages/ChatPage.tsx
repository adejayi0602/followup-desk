import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useParams } from 'react-router';
import { api, ApiError, type ChatView } from '../api.ts';

const WHO = { customer: 'You', ai: 'Assistant', agent: 'Support team', system: '' } as const;

export function ChatPage() {
  const { token = '' } = useParams();
  const location = useLocation();
  const [chat, setChat] = useState<ChatView | null>((location.state as ChatView | null) ?? null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // Load, then poll so replies from the team (or follow-ups) appear without a refresh.
  useEffect(() => {
    let alive = true;
    const load = () =>
      api.chat(token).then(
        (c) => alive && setChat(c),
        (err) => alive && setError(err instanceof ApiError ? err.message : 'Could not load the conversation.'),
      );
    void load();
    const id = setInterval(load, 8000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token]);

  const count = chat?.messages.length ?? 0;
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [count, busy]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const message = text.trim();
    if (!message || !chat) return;
    setBusy(true);
    setError(null);
    // Show the customer's message straight away while the reply is on its way.
    setChat({ ...chat, messages: [...chat.messages, { id: -Date.now(), author: 'customer', body: message, createdAt: new Date().toISOString() }] });
    setText('');
    try {
      setChat(await api.sendChat(token, message));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Your message could not be sent.');
      setText(message);
      setChat(chat);
    } finally {
      setBusy(false);
    }
  }

  if (!chat) {
    return <div className="customer-shell"><main className="card narrow">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</main></div>;
  }

  return (
    <div className="customer-shell">
      <header className="customer-head">
        <span className="logo" aria-hidden="true" />
        <strong>{chat.businessName}</strong>
      </header>
      <main className="card chat">
        <div className="chat-head">
          <div>
            <h1>{chat.subject}</h1>
            <span className="muted small">Bookmark this page to come back to the conversation.</span>
          </div>
          {chat.status === 'escalated' && <span className="pill escalated">A person will reply</span>}
          {chat.status === 'resolved' && <span className="pill resolved">Resolved</span>}
        </div>
        <ol className="bubbles" aria-live="polite">
          {chat.messages.map((m) => (
            <li key={m.id} className={`bubble ${m.author}`}>
              <span className="who">{WHO[m.author]}</span>
              <p>{m.body}</p>
            </li>
          ))}
          {busy && (
            <li className="bubble ai typing">
              <span className="who">Assistant</span>
              <p>Typing…</p>
            </li>
          )}
        </ol>
        <div ref={endRef} />
        {error && <p className="error" role="alert">{error}</p>}
        <form onSubmit={send} className="composer">
          <label className="sr-only" htmlFor="chat-input">Your message</label>
          <textarea
            id="chat-input"
            rows={2}
            placeholder={chat.status === 'resolved' ? 'Write to reopen the conversation' : 'Write a message'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            maxLength={4000}
          />
          <button className="primary" disabled={busy || !text.trim()}>Send</button>
        </form>
      </main>
    </div>
  );
}
