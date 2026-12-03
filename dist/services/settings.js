const COLUMNS = {
    businessName: 'business_name',
    tone: 'tone',
    aiEnabled: 'ai_enabled',
    followupAfterHours: 'followup_after_hours',
    maxFollowups: 'max_followups',
    closeAfterFollowups: 'close_after_followups',
    maxAiReplies: 'max_ai_replies',
    businessHoursStart: 'business_hours_start',
    businessHoursEnd: 'business_hours_end',
    businessDays: 'business_days',
    timezone: 'timezone',
};
function fromRow(r) {
    const s = {};
    for (const [key, col] of Object.entries(COLUMNS))
        s[key] = r[col];
    s.followupAfterHours = Number(s.followupAfterHours);
    return s;
}
export async function getSettings(db) {
    const { rows } = await db.query('SELECT * FROM settings WHERE id = 1');
    return fromRow(rows[0]);
}
export async function updateSettings(db, patch) {
    const entries = Object.entries(patch).filter(([k, v]) => k in COLUMNS && v !== undefined);
    if (entries.length) {
        const sets = entries.map(([k], i) => `${COLUMNS[k]} = $${i + 1}`);
        await db.query(`UPDATE settings SET ${sets.join(', ')}, updated_at = now() WHERE id = 1`, entries.map(([, v]) => v));
    }
    return getSettings(db);
}
