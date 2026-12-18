import { describe, expect, it } from 'vitest';
import { computeNextMonitorState } from './monitor-state.js';

describe('computeNextMonitorState (T-108)', () => {
  it('requires 3 consecutive failures before transitioning to down, and 2 successes to recover', () => {
    let state = {
      currentState: 'up' as 'up' | 'down' | 'degraded' | 'unknown',
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      failureThreshold: 3,
      recoveryThreshold: 2,
      degradedLatencyMs: null as number | null,
    };

    // 1st fail -> still up
    let t = computeNextMonitorState(state, 'down', 0);
    expect(t.nextState).toBe('up');
    expect(t.consecutiveFailures).toBe(1);
    state = { ...state, currentState: t.nextState, consecutiveFailures: t.consecutiveFailures, consecutiveSuccesses: t.consecutiveSuccesses };

    // 2nd fail -> still up
    t = computeNextMonitorState(state, 'down', 0);
    expect(t.nextState).toBe('up');
    expect(t.consecutiveFailures).toBe(2);
    state = { ...state, currentState: t.nextState, consecutiveFailures: t.consecutiveFailures, consecutiveSuccesses: t.consecutiveSuccesses };

    // 3rd fail -> DOWN
    t = computeNextMonitorState(state, 'down', 0);
    expect(t.nextState).toBe('down');
    expect(t.stateChanged).toBe(true);
    state = { ...state, currentState: t.nextState, consecutiveFailures: t.consecutiveFailures, consecutiveSuccesses: t.consecutiveSuccesses };

    // 1st success -> still DOWN
    t = computeNextMonitorState(state, 'up', 15);
    expect(t.nextState).toBe('down');
    expect(t.consecutiveSuccesses).toBe(1);
    state = { ...state, currentState: t.nextState, consecutiveFailures: t.consecutiveFailures, consecutiveSuccesses: t.consecutiveSuccesses };

    // 2nd success -> UP
    t = computeNextMonitorState(state, 'up', 12);
    expect(t.nextState).toBe('up');
    expect(t.stateChanged).toBe(true);
  });

  it('marks high latency as degraded when threshold configured', () => {
    const t = computeNextMonitorState(
      {
        currentState: 'up',
        consecutiveFailures: 0,
        consecutiveSuccesses: 1,
        failureThreshold: 3,
        recoveryThreshold: 2,
        degradedLatencyMs: 200,
      },
      'up',
      350,
    );
    expect(t.checkStatus).toBe('degraded');
    expect(t.nextState).toBe('degraded');
  });
});
