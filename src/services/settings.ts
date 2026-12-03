import type { Queryable } from '../db.js';

export type Settings = {
  businessName: string;
  tone: string;
  aiEnabled: boolean;
  followupAfterHours: number;
  maxFollowups: number;
  closeAfterFollowups: boolean;
  maxAiReplies: number;
  businessHoursStart: number;
  businessHoursEnd: number;
  businessDays: number[];
  timezone: string;
};

const COLUMNS: Record<keyof Settings, string> = {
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

function fromRow(r: Record<string, unknown>): Settings {
  const s = {} as Record<string, unknown>;
  for (const [key, col] of Object.entries(COLUMNS)) s[key] = r[col];
  s.followupAfterHours = Number(s.followupAfterHours);
  return s as Settings;
}

export async function getSettings(db: Queryable): Promise<Settings> {
  const { rows } = await db.query('SELECT * FROM settings WHERE id = 1');
  return fromRow(rows[0]!);
}

export async function updateSettings(db: Queryable, patch: Partial<Settings>): Promise<Settings> {
  const entries = Object.entries(patch).filter(([k, v]) => k in COLUMNS && v !== undefined);
  if (entries.length) {
    const sets = entries.map(([k], i) => `${COLUMNS[k as keyof Settings]} = $${i + 1}`);
    await db.query(`UPDATE settings SET ${sets.join(', ')}, updated_at = now() WHERE id = 1`, entries.map(([, v]) => v));
  }
  return getSettings(db);
}
