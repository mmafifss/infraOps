export interface MonitorStateSnapshot {
  currentState: 'up' | 'down' | 'degraded' | 'unknown';
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  failureThreshold: number;
  recoveryThreshold: number;
  degradedLatencyMs: number | null;
}

export interface MonitorTransition {
  checkStatus: 'up' | 'down' | 'degraded';
  nextState: 'up' | 'down' | 'degraded' | 'unknown';
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  stateChanged: boolean;
}

export function computeNextMonitorState(
  current: MonitorStateSnapshot,
  probeStatus: 'up' | 'down',
  latencyMs: number,
): MonitorTransition {
  if (probeStatus === 'down') {
    const consecutiveFailures = current.consecutiveFailures + 1;
    const consecutiveSuccesses = 0;
    const nextState =
      consecutiveFailures >= current.failureThreshold ? 'down' : current.currentState;
    return {
      checkStatus: 'down',
      nextState,
      consecutiveFailures,
      consecutiveSuccesses,
      stateChanged: nextState !== current.currentState,
    };
  }

  const isDegraded =
    current.degradedLatencyMs !== null && latencyMs > current.degradedLatencyMs;
  const checkStatus: 'up' | 'degraded' = isDegraded ? 'degraded' : 'up';
  const consecutiveFailures = 0;
  const consecutiveSuccesses = current.consecutiveSuccesses + 1;

  let nextState = current.currentState;
  if (current.currentState === 'down') {
    if (consecutiveSuccesses >= current.recoveryThreshold) {
      nextState = checkStatus;
    }
  } else {
    nextState = checkStatus;
  }

  return {
    checkStatus,
    nextState,
    consecutiveFailures,
    consecutiveSuccesses,
    stateChanged: nextState !== current.currentState,
  };
}
