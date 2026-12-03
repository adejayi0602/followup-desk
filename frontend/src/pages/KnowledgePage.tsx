import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type KnowledgeEntry } from '../api.ts';

export function KnowledgePage() {
  const [items, setItems] = useState<KnowledgeEntry[] | null>(null);
  const [editing, setEditing] = useState<{ id?: string; title: string; content: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => api.knowledge().then((r) => setItems(r.items), (err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  useEffect(() => {
    void load();
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    try {
      if (editing.id) await api.saveKnowledge(editing.id, editing.title, editing.content);
      else await api.addKnowledge(editing.title, editing.content);
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
  }

  async function remove(k: KnowledgeEntry) {
    if (!window.confirm(`Delete “${k.title}”?`)) return;
    await api.deleteKnowledge(k.id).catch(() => {});
    await load();
  }

  return (
    <div className="stack">
      <div className="request-head">
        <div>
          <h1>Knowledge base</h1>
          <p className="muted">The AI answers only from these entries. Keep them short, factual and current.</p>
        </div>
        <button className="primary" onClick={() => setEditing({ title: '', content: '' })}>Add entry</button>
      </div>
      {error && <p className="error">{error}</p>}
      {editing && (
        <form onSubmit={save} className="card stack">
          <label>Title<input value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} required maxLength={120} /></label>
          <label>Content<textarea rows={5} value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} required maxLength={5000} /></label>
          <div className="actions">
            <button className="primary">Save</button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}
      {items?.map((k) => (
        <article key={k.id} className="card kb">
          <div className="request-head">
            <h2>{k.title}</h2>
            <div className="actions">
              <button className="link" onClick={() => setEditing({ id: k.id, title: k.title, content: k.content })}>Edit</button>
              <button className="link danger" onClick={() => remove(k)}>Delete</button>
            </div>
          </div>
          <p>{k.content}</p>
        </article>
      ))}
    </div>
  );
}
