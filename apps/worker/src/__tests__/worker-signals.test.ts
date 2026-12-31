import { describe, expect, it } from 'vitest';
import { createWorkerSignals } from '../runner.js';

describe('createWorkerSignals', () => {
  it('aborts both signals on SIGTERM', () => {
    for (const env of [{}, { WORKER_TASK_TIMEOUT_SECONDS: '900' }]) {
      const terminate = new AbortController();
      const { stop, cancel } = createWorkerSignals(terminate.signal, env);
      expect(stop.aborted || cancel.aborted).toBe(false);
      terminate.abort();
      expect(stop.aborted && cancel.aborted).toBe(true);
    }
  });

  it('stops new work before the task timeout, ahead of cancelling in-flight calls', async () => {
    const { stop, cancel } = createWorkerSignals(new AbortController().signal, {
      WORKER_TASK_TIMEOUT_SECONDS: '121',
    });
    await new Promise((resolve) => stop.addEventListener('abort', resolve, { once: true }));
    expect(cancel.aborted).toBe(false);
  });

  it.each(['abc', '120', '-1', '900.5', '86401'])('rejects a timeout of %s', (value) => {
    expect(() =>
      createWorkerSignals(new AbortController().signal, { WORKER_TASK_TIMEOUT_SECONDS: value }),
    ).toThrow(/WORKER_TASK_TIMEOUT_SECONDS/);
  });
});
