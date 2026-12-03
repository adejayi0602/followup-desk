import { notFound } from '../errors.js';
const map = (r) => ({
    id: r.id,
    title: r.title,
    content: r.content,
    updatedAt: r.updated_at.toISOString(),
});
export async function listKnowledge(db) {
    const { rows } = await db.query('SELECT * FROM knowledge ORDER BY title');
    return rows.map(map);
}
export async function createKnowledge(db, input) {
    const { rows } = await db.query('INSERT INTO knowledge (title, content) VALUES ($1, $2) RETURNING *', [input.title, input.content]);
    return map(rows[0]);
}
export async function updateKnowledge(db, id, input) {
    const { rows } = await db.query('UPDATE knowledge SET title = $2, content = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, input.title, input.content]);
    if (!rows[0])
        throw notFound('Knowledge entry not found.');
    return map(rows[0]);
}
export async function deleteKnowledge(db, id) {
    const { rowCount } = await db.query('DELETE FROM knowledge WHERE id = $1', [id]);
    if (!rowCount)
        throw notFound('Knowledge entry not found.');
}
