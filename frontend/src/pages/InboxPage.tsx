import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, STATUS_LABEL, timeAgo, type RequestSummary, type Stats, type Status } from '../api.ts';

const TABS: { status?: Status; label: string }[] = [
  { label: 'All' },
  { status: 'escalated', label: 'Escalated' },
  { status: 'open', label: 'Needs reply' },
  { status: 'waiting_on_customer', label: 'Waiting on customer' },
  { status: 'resolved', label: 'Resolved' },
];

export function InboxPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as Status | null) ?? undefined;
  const [q, setQ] = useState('');
  const [items, setItems] = useState<RequestSummary[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      Promise.all([api.requests(status, q.trim() || undefined), api.stats()]).then(
        ([r, s]) => {
          if (!alive) return;
          setItems(r.items);
          setStats(s);
          setError(null);
        },
        (err) => alive && setError(err instanceof ApiError ? err.message : 'Could not load requests.'),
      );
    const first = setTimeout(load, q ? 250 : 0); // small delay while typing a search
    const id = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(id);
    };
  }, [status, q]);

  return (
    <div className="stack">
      <h1>Inbox</h1>
      {stats && (
        <div className="stats">
          <Stat label="Escalated" value={stats.escalated} tone="bad" />
          <Stat label="Needs reply" value={stats.open} />
          <Stat label="Waiting on customer" value={stats.waitingOnCustomer} />
          <Stat label="AI replies (7 days)" value={stats.last7Days.aiReplies} />
          <Stat label="Follow-ups sent (7 days)" value={stats.last7Days.followupsSent} />
          <Stat label="Auto-closed (7 days)" value={stats.last7Days.autoClosed} />
        </div>
      )}
      <div className="toolbar">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.label}
              role="tab"
              aria-selected={status === t.status}
              className={status === t.status ? 'active' : ''}
              onClick={() => setParams(t.status ? { status: t.status } : {})}
            >
              {t.label}
            </button>
          ))}
        </div>
        <input type="search" placeholder="Search customer or subject" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
      </div>
      {error && <p className="error">{error}</p>}
      {items === null ? (
        <p className="muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="muted card">Nothing here.</p>
      ) : (
        <ul className="requests card">
          {items.map((r) => (
            <li key={r.id}>
              <Link to={`/agent/requests/${r.id}`}>
                <div className="row-main">
                  <strong>{r.customer.name}</strong>
                  <span className="subject">{r.subject}</span>
                  {r.lastMessage && <span className="muted small clamp">{r.lastMessage}</span>}
                  {r.status === 'escalated' && r.escalationReason && <span className="small reason">⚑ {r.escalationReason}</span>}
                </div>
                <div className="row-side">
                  <span className={`pill ${r.status}`}>{STATUS_LABEL[r.status]}</span>
                  <span className="muted small">
                    {r.channel === 'email' ? '✉ Email' : '💬 Chat'} · {timeAgo(r.updatedAt)}
                  </span>
                  {!r.aiEnabled && <span className="muted small">AI off</span>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'bad' }) {
  return (
    <div className={`stat card ${tone === 'bad' && value > 0 ? 'bad' : ''}`}>
      <span className="muted small">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
