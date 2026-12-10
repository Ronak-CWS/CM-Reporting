export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const managed = process.env.CM_MANAGED_NIGHTLY === '1';
    if (managed || process.env.NODE_ENV === 'development') {
      const { startWeeklyBlockedCallClosure } = await import('./server/blocked-call-week');
      startWeeklyBlockedCallClosure();
      const { startBlockedCallNightly } = await import('./lib/blocked-call-nightly');
      startBlockedCallNightly(managed && process.env.CM_BLOCKED_CALL_NIGHTLY_ENABLED === 'true');
    }
  }
}
