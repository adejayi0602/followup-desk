import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type Settings } from '../api.ts';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.settings().then(setS, (err) => setError(err instanceof ApiError ? err.message : 'Could not load settings.'));
  }, []);

  if (!s) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    setSaved(false);
    setS({ ...s, [k]: v });
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      setS(await api.saveSettings(s!));
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
  }

  return (
    <form onSubmit={save} className="stack narrow-left">
      <h1>Settings</h1>

      <fieldset className="card stack">
        <legend>AI assistant</legend>
        <label className="check">
          <input type="checkbox" checked={s.aiEnabled} onChange={(e) => set('aiEnabled', e.target.checked)} />
          AI answers customers and sends follow-ups
        </label>
        <label>Business name<input value={s.businessName} onChange={(e) => set('businessName', e.target.value)} required maxLength={80} /></label>
        <label>Tone<input value={s.tone} onChange={(e) => set('tone', e.target.value)} required maxLength={200} /></label>
        <label>
          Hand over to a person after this many AI replies
          <input type="number" min={1} max={50} value={s.maxAiReplies} onChange={(e) => set('maxAiReplies', Number(e.target.value))} />
        </label>
      </fieldset>

      <fieldset className="card stack">
        <legend>Soft follow-ups</legend>
        <label>
          Follow up after this many hours without a reply
          <input type="number" min={0.25} step={0.25} max={336} value={s.followupAfterHours} onChange={(e) => set('followupAfterHours', Number(e.target.value))} />
        </label>
        <label>
          Maximum follow-ups (0 to turn off)
          <input type="number" min={0} max={5} value={s.maxFollowups} onChange={(e) => set('maxFollowups', Number(e.target.value))} />
        </label>
        <label className="check">
          <input type="checkbox" checked={s.closeAfterFollowups} onChange={(e) => set('closeAfterFollowups', e.target.checked)} />
          Close the request if there's still no reply after the last follow-up
        </label>
      </fieldset>

      <fieldset className="card stack">
        <legend>Business hours (follow-ups are only sent during these)</legend>
        <div className="row">
          <label>Opens<input type="number" min={0} max={23} value={s.businessHoursStart} onChange={(e) => set('businessHoursStart', Number(e.target.value))} /></label>
          <label>Closes<input type="number" min={1} max={24} value={s.businessHoursEnd} onChange={(e) => set('businessHoursEnd', Number(e.target.value))} /></label>
        </div>
        <div className="days" role="group" aria-label="Business days">
          {DAYS.map((d, i) => {
            const day = i + 1;
            const on = s.businessDays.includes(day);
            return (
              <label key={d} className={`day ${on ? 'on' : ''}`}>
                <input type="checkbox" checked={on} onChange={() => set('businessDays', on ? s.businessDays.filter((x) => x !== day) : [...s.businessDays, day].sort())} />
                {d}
              </label>
            );
          })}
        </div>
        <label>Time zone<input value={s.timezone} onChange={(e) => set('timezone', e.target.value)} placeholder="Africa/Lagos" /></label>
      </fieldset>

      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="success" role="status">Saved.</p>}
      <button className="primary">Save settings</button>
    </form>
  );
}
