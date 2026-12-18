import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, bootstrapTokenFromUrl, connectWebSocket, saveToken } from '../api';

describe('dashboard api.ts', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('bootstraps token from query string and scrubs it from browser URL', () => {
    window.history.replaceState({}, '', '/?token=secret_abc_123&inspect=https%3A%2F%2Fyoutu.be%2Fxyz');
    const tok = bootstrapTokenFromUrl();
    expect(tok).toBe('secret_abc_123');
    expect(window.localStorage.getItem('savekit_dashboard_token')).toBe('secret_abc_123');
    expect(window.location.search).not.toContain('secret_abc_123');
    expect(window.location.search).toContain('inspect=');
  });

  it('parses FastAPI 422 field errors into ApiError.fields', async () => {
    saveToken('tok_test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              detail: 'Ayar doğrulama hatası',
              fields: { maxConcurrent: '1 ile 8 arasında olmalı' },
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          ),
        ),
      ),
    );

    await expect(apiRequest('/api/settings', { method: 'PUT', body: '{}' })).rejects.toMatchObject({
      status: 422,
      message: 'Ayar doğrulama hatası',
      fields: { maxConcurrent: '1 ile 8 arasında olmalı' },
    });

    try {
      await apiRequest('/api/settings', { method: 'PUT', body: '{}' });
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).fields?.maxConcurrent).toBe('1 ile 8 arasında olmalı');
    }
  });

  it('connects WebSocket, receives events, and reconnects after close', () => {
    vi.useFakeTimers();
    const instances: FakeSocket[] = [];

    class FakeSocket {
      static OPEN = 1;
      readyState = 0;
      url: string;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(url: string) {
        this.url = url;
        instances.push(this);
      }

      send(msg: string) {
        this.sent.push(msg);
      }

      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    vi.stubGlobal('WebSocket', FakeSocket);

    const events: Array<Record<string, unknown>> = [];
    const states: boolean[] = [];
    const stop = connectWebSocket('tok_ws', (ev) => events.push(ev), (connected) => states.push(connected));

    expect(instances).toHaveLength(1);
    expect(instances[0].url).toContain('/ws?token=tok_ws');

    instances[0].readyState = FakeSocket.OPEN;
    instances[0].onopen?.();
    expect(states).toEqual([true]);
    expect(instances[0].sent.length).toBeGreaterThanOrEqual(1);

    instances[0].onmessage?.({ data: JSON.stringify({ type: 'job.created', id: 'j1' }) });
    expect(events).toEqual([{ type: 'job.created', id: 'j1' }]);

    // Simulate drop -> reconnect after 2500ms
    instances[0].close();
    expect(states).toEqual([true, false]);
    vi.advanceTimersByTime(2600);
    expect(instances).toHaveLength(2);

    stop();
  });
});
