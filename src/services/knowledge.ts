import type { Queryable } from '../db.js';
import { notFound } from '../errors.js';

export type KnowledgeEntry = { id: string; title: string; content: string; updatedAt: string };

const map = (r: { id: string; title: string; content: string; updated_at: Date }): KnowledgeEntry => ({
  id: r.id,
  title: r.title,
  content: r.content,
  updatedAt: r.updated_at.toISOString(),
});

export async function listKnowledge(db: Queryable): Promise<KnowledgeEntry[]> {
  const { rows } = await db.query('SELECT * FROM knowledge ORDER BY title');
  return rows.map(map);
}

export async function createKnowledge(db: Queryable, input: { title: string; content: string }): Promise<KnowledgeEntry> {
  const { rows } = await db.query('INSERT INTO knowledge (title, content) VALUES ($1, $2) RETURNING *', [input.title, input.content]);
  return map(rows[0]);
}

export async function updateKnowledge(db: Queryable, id: string, input: { title: string; content: string }): Promise<KnowledgeEntry> {
  const { rows } = await db.query('UPDATE knowledge SET title = $2, content = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, input.title, input.content]);
  if (!rows[0]) throw notFound('Knowledge entry not found.');
  return map(rows[0]);
}

export async function deleteKnowledge(db: Queryable, id: string): Promise<void> {
  const { rowCount } = await db.query('DELETE FROM knowledge WHERE id = $1', [id]);
  if (!rowCount) throw notFound('Knowledge entry not found.');
}
