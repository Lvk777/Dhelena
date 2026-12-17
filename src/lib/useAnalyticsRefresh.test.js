// @vitest-environment jsdom
import { act, renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnalyticsRefresh } from './useAnalyticsRefresh';

describe('analytics auto refresh', () => {
    let hidden;
    beforeEach(() => {
        hidden = false;
        vi.useFakeTimers();
        vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    });
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('loads full data initially, updates indicators every 30 seconds and details after two minutes', async () => {
        const load = vi.fn(async full => full ? { overview: 1, details: ['a'] } : { overview: 2 });
        const { result } = renderHook(() => useAnalyticsRefresh(load));
        await act(async () => {});
        expect(load).toHaveBeenCalledWith(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(load).toHaveBeenLastCalledWith(false);
        expect(result.current.snapshot.data).toEqual({ overview: 2, details: ['a'] });
        await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
        expect(load).toHaveBeenLastCalledWith(true);
        expect(load).toHaveBeenCalledTimes(5);
        await act(async () => { await result.current.refresh(); });
        expect(load).toHaveBeenLastCalledWith(true);
        expect(load).toHaveBeenCalledTimes(6);
    });

    it('pauses while hidden and resumes on visibility change', async () => {
        const load = vi.fn(async () => ({ overview: 1 }));
        const { unmount } = renderHook(() => useAnalyticsRefresh(load));
        await act(async () => {});
        hidden = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
        expect(load).toHaveBeenCalledTimes(1);
        hidden = false;
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(load).toHaveBeenCalledTimes(2);
        unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('keeps the previous snapshot when a request fails and retries', async () => {
        const load = vi.fn().mockResolvedValueOnce({ overview: 1 }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ overview: 2 });
        const { result } = renderHook(() => useAnalyticsRefresh(load));
        await act(async () => {});
        const previous = result.current.snapshot;
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(result.current.snapshot).toBe(previous);
        expect(result.current.error).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(result.current.snapshot.data.overview).toBe(2);
        expect(result.current.error).toBe(false);
    });

    it('avoids duplicate requests and ignores obsolete filter responses', async () => {
        let finish;
        const first = vi.fn(() => new Promise(resolve => { finish = resolve; }));
        const second = vi.fn(async () => ({ overview: 2 }));
        const { result, rerender } = renderHook(({ load }) => useAnalyticsRefresh(load), { initialProps: { load: first } });
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(first).toHaveBeenCalledTimes(1);
        rerender({ load: second });
        await act(async () => {});
        expect(result.current.snapshot.data.overview).toBe(2);
        await act(async () => { finish({ overview: 99 }); });
        expect(result.current.snapshot.data.overview).toBe(2);
    });

    it('does not request incomplete custom ranges', async () => {
        const load = vi.fn(async () => ({ overview: 1 }));
        const { result } = renderHook(() => useAnalyticsRefresh(load, false));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); await result.current.refresh(); });
        expect(load).not.toHaveBeenCalled();
    });
});
