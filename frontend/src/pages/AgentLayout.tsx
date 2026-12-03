import { useEffect, useState } from 'react';
import { Navigate, NavLink, Outlet, useNavigate } from 'react-router';
import { api, ApiError, hasToken, setToken, type Agent } from '../api.ts';

export function AgentLayout() {
  const navigate = useNavigate();
  const [agent, setAgent] = useState<Agent | null>(null);

  useEffect(() => {
    if (!hasToken()) return;
    api.me().then(setAgent, (err) => {
      if (err instanceof ApiError && err.status === 401) {
        setToken(null);
        navigate('/login');
      }
    });
  }, [navigate]);

  if (!hasToken()) return <Navigate to="/login" replace />;

  return (
    <div className="agent-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" aria-hidden="true" /> FollowUp Desk
        </div>
        <nav>
          <NavLink to="/agent" end>Inbox</NavLink>
          <NavLink to="/agent/new">Log a request</NavLink>
          <NavLink to="/agent/knowledge">Knowledge base</NavLink>
          <NavLink to="/agent/settings">Settings</NavLink>
          <a href="/support" target="_blank" rel="noreferrer">Customer page ↗</a>
        </nav>
        <div className="me">
          <span>{agent?.name ?? ''}</span>
          <button
            className="link"
            onClick={() => {
              setToken(null);
              navigate('/login');
            }}
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="agent-main">
        <Outlet />
      </main>
    </div>
  );
}
