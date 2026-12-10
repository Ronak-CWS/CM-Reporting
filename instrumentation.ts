export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const managed = process.env.CM_MANAGED_NIGHTLY === '1';
    if (managed || process.env.NODE_ENV === 'development') {
      const { startWeeklyBlockedCallClosure } = await import('./server/blocked-call-week');
      startWeeklyBlockedCallClosure();
    }
    if (managed && process.env.CM_BLOCKED_CALL_NIGHTLY_ENABLED === 'true') {
      const { runNightlyIfDue } = await import('./lib/blocked-call-nightly');
      const { syncGeotabBlockedCalls } = await import('./lib/geotab-blocked-calls');
      const { fortMcMurrayGeotabClient } = await import('./server/fort-mcmurray-geotab');
      const tick = async () => {
        try {
          await runNightlyIfDue(new Date(), now => syncGeotabBlockedCalls(now, fortMcMurrayGeotabClient()));
        } catch {
          console.error('The Fort McMurray blocked-call sync will retry.');
        } finally {
          setTimeout(tick, 60_000).unref();
        }
      };
      setTimeout(tick, 0).unref();
    }
  }
}
