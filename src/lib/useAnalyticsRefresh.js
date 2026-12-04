import { useCallback, useEffect, useRef, useState } from 'react';

export const ANALYTICS_REFRESH_MS = 30_000;
export const ANALYTICS_DETAILS_MS = 120_000;

// Each filter selection owns its requests. Old responses cannot overwrite a
// newer selection, and the last successful snapshot stays visible on refresh.
export function useAnalyticsRefresh(load, ready = true) {
    const [snapshot, setSnapshot] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(false);
    const refreshRef = useRef(null);
    const refresh = useCallback(() => refreshRef.current?.(true), []);

    useEffect(() => {
        let active = true;
        let inFlight = false;
        let lastFull = null;
        setSnapshot(null);
        setError(false);
        setRefreshing(false);

        async function run(forceFull = false) {
            if (!active || !ready || inFlight || document.hidden) return;
            inFlight = true;
            setRefreshing(true);
            try {
                const full = forceFull || lastFull === null || Date.now() - lastFull >= ANALYTICS_DETAILS_MS;
                const data = await load(full);
                const now = new Date();
                if (active) {
                    if (full) lastFull = now.getTime();
                    setSnapshot(previous => ({ data: { ...previous?.data, ...data }, updatedAt: now,
                        detailsUpdatedAt: full ? now : previous?.detailsUpdatedAt }));
                    setError(false);
                }
            } catch {
                if (active) setError(true);
            } finally {
                inFlight = false;
                if (active) setRefreshing(false);
            }
        }

        refreshRef.current = run;
        if (!ready) return () => { active = false; refreshRef.current = null; };

        run(true);
        const timer = window.setInterval(() => run(), ANALYTICS_REFRESH_MS);
        const onVisibility = () => { if (!document.hidden) run(); };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            active = false;
            refreshRef.current = null;
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [load, ready]);

    return { snapshot, refreshing, error, refresh };
}
