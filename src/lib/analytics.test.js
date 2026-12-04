// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('first-party visitor measurement', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.useFakeTimers();
        vi.stubEnv('VITE_ANALYTICS_ENABLED', 'true');
        vi.stubEnv('VITE_API_URL', 'https://api.dhelenas.com');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
        localStorage.clear();
        sessionStorage.clear();
        window.history.replaceState({}, '', '/');
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it('records a fresh anonymous session without a login or product interaction', async () => {
        const { trackPageView } = await import('./analytics.js');
        trackPageView();
        trackPageView();
        await vi.advanceTimersByTimeAsync(3000);
        expect(fetch).toHaveBeenCalledTimes(1);
        const payload = JSON.parse(fetch.mock.calls[0][1].body);
        expect(payload.events).toHaveLength(1);
        expect(payload.events[0]).toMatchObject({ event_name: 'page_view', page: '/' });
        expect(payload.events[0].session_id).toMatch(/^s_/);
        expect(payload.events[0].session_id).toBe(sessionStorage.getItem('dh_session_id'));
    });

    it('does not send internal routes or events after opting out', async () => {
        const { trackPageView, setAnalyticsPreference } = await import('./analytics.js');
        window.history.replaceState({}, '', '/admin');
        trackPageView();
        window.history.replaceState({}, '', '/');
        trackPageView();
        setAnalyticsPreference(false);
        await vi.advanceTimersByTimeAsync(3000);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('continues delivering after an immediate ten-event batch', async () => {
        const { track } = await import('./analytics.js');
        for (let i = 0; i < 10; i++) track('page_view');
        track('page_view');
        await vi.advanceTimersByTimeAsync(3000);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(JSON.parse(fetch.mock.calls[0][1].body).events).toHaveLength(10);
        expect(JSON.parse(fetch.mock.calls[1][1].body).events).toHaveLength(1);
    });
});
