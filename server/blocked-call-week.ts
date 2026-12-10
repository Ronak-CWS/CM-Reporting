import type { DatabaseSync } from 'node:sqlite';
import { edmontonDateKey, edmontonTimestamp } from '../lib/report-time';

export const WEEKLY_RESOLUTION = 'Automatically resolved at the start of a new reporting week.';
export const BLOCKED_RECORD = `r.record_type='daily' AND (lower(trim(r.category))='blocked call' OR EXISTS
  (SELECT 1 FROM report_blockages b WHERE b.record_id=r.id))
  AND date(substr(r.occurred_at,1,10))=substr(r.occurred_at,1,10)`;

// Work in service dates. UTC midnight here is only a calendar representation;
// the Edmonton offset may change between Sunday and Monday.
export function blockedCallWeekStart(now: Date) {
  const monday = new Date(edmontonDateKey(now) + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0, 10);
}

// A savepoint lets the nightly maintenance transaction and the standalone
// weekly timer share one atomic claim. Restarts do not reclose dispatch edits.
export function closePreviousWeeks(db: DatabaseSync, now: Date) {
  const week = blockedCallWeekStart(now);
  const timestamp = edmontonTimestamp(now);
  db.exec('SAVEPOINT blocked_call_weekly_close');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS blocked_call_weekly_close (
      id INTEGER PRIMARY KEY CHECK(id=1), week_start TEXT NOT NULL, checked_at TEXT NOT NULL, resolved_count INTEGER NOT NULL)`);
    const claimed = db.prepare(`INSERT INTO blocked_call_weekly_close (id,week_start,checked_at,resolved_count) VALUES (1,?,?,0)
      ON CONFLICT(id) DO UPDATE SET week_start=excluded.week_start, checked_at=excluded.checked_at, resolved_count=0
      WHERE blocked_call_weekly_close.week_start < excluded.week_start`).run(week, timestamp);
    let resolved = 0;
    if (claimed.changes) {
      resolved = Number(db.prepare(`UPDATE report_records AS r SET status='Resolved', resolved_at=?,
        resolution_description=CASE WHEN trim(resolution_description)='' THEN ? ELSE resolution_description END,
        updated_at=? WHERE ${BLOCKED_RECORD} AND r.status IN ('Open','In progress') AND r.occurred_at < ?`)
        .run(timestamp, WEEKLY_RESOLUTION, now.toISOString(), week).changes);
      db.prepare('UPDATE blocked_call_weekly_close SET resolved_count=? WHERE id=1').run(resolved);
    }
    db.exec('RELEASE blocked_call_weekly_close');
    return resolved;
  } catch (error) {
    db.exec('ROLLBACK TO blocked_call_weekly_close; RELEASE blocked_call_weekly_close');
    throw error;
  }
}

export function startWeeklyBlockedCallClosure() {
  let checkedWeek = '';
  const tick = async () => {
    try {
      const now = new Date();
      const week = blockedCallWeekStart(now);
      if (week !== checkedWeek) {
        const { ensureSchema } = await import('../lib/reporting-store');
        const { getLocalStorage } = await import('../lib/local-storage');
        await ensureSchema();
        const resolved = closePreviousWeeks(getLocalStorage().sqlite, now);
        checkedWeek = week;
        if (resolved) console.info(`Weekly blocked-call closure resolved ${resolved} tickets dated before ${week}.`);
      }
    } catch {
      console.error('Weekly blocked-call closure will retry in one minute.');
    } finally {
      setTimeout(tick, 60_000).unref();
    }
  };
  setTimeout(tick, 0).unref();
}
