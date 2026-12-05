/**
 * Pure state machine for Chrome STT capture and recognition lifecycle.
 *
 * States:
 * - idle
 * - requesting (waiting for user media/display permission)
 * - running
 * - paused (user pause; recognition stopped, audio source kept)
 * - restarting
 * - stopping
 * - error
 */

export const STATES = Object.freeze({
  IDLE: 'idle',
  REQUESTING: 'requesting',
  RUNNING: 'running',
  PAUSED: 'paused',
  RESTARTING: 'restarting',
  STOPPING: 'stopping',
  ERROR: 'error',
});

export function createInitialState() {
  return {
    status: STATES.IDLE,
    errorCode: null,
    errorMessage: '',
    userWantsRecording: false,
  };
}

/**
 * Transition the state machine given an action.
 * @param {ReturnType<typeof createInitialState>} state
 * @param {{ type: string, errorCode?: string, errorMessage?: string }} action
 */
export function transition(state, action) {
  switch (action.type) {
    case 'REQUEST_START': {
      if (state.status !== STATES.IDLE && state.status !== STATES.ERROR) {
        return state;
      }
      return {
        status: STATES.REQUESTING,
        errorCode: null,
        errorMessage: '',
        userWantsRecording: true,
      };
    }

    case 'STREAM_READY': {
      if (state.status !== STATES.REQUESTING) {
        return state;
      }
      return {
        ...state,
        status: STATES.RUNNING,
      };
    }

    case 'REQUEST_STOP': {
      if (
        state.status !== STATES.REQUESTING &&
        state.status !== STATES.RUNNING &&
        state.status !== STATES.PAUSED &&
        state.status !== STATES.RESTARTING
      ) {
        return state;
      }
      return {
        ...state,
        status: STATES.STOPPING,
        userWantsRecording: false,
      };
    }

    case 'PAUSE': {
      // Pausing is allowed while recognition is running or between restarts.
      if (
        (state.status !== STATES.RUNNING && state.status !== STATES.RESTARTING) ||
        !state.userWantsRecording
      ) {
        return state;
      }
      return {
        ...state,
        status: STATES.PAUSED,
      };
    }

    case 'RESUME': {
      if (state.status !== STATES.PAUSED || !state.userWantsRecording) {
        return state;
      }
      return {
        ...state,
        status: STATES.RUNNING,
      };
    }

    case 'RECOGNITION_END_RETRY': {
      if (state.status !== STATES.RUNNING || !state.userWantsRecording) {
        return state;
      }
      return {
        ...state,
        status: STATES.RESTARTING,
      };
    }

    case 'RECOGNITION_RESTARTED': {
      if (state.status !== STATES.RESTARTING || !state.userWantsRecording) {
        return state;
      }
      return {
        ...state,
        status: STATES.RUNNING,
      };
    }

    case 'STOPPED': {
      if (state.status !== STATES.STOPPING) {
        return state;
      }
      return {
        status: STATES.IDLE,
        errorCode: null,
        errorMessage: '',
        userWantsRecording: false,
      };
    }

    case 'FAIL': {
      return {
        status: STATES.ERROR,
        errorCode: action.errorCode ?? 'unknown',
        errorMessage: action.errorMessage ?? '',
        userWantsRecording: false,
      };
    }

    case 'RESET': {
      if (state.status !== STATES.ERROR) {
        return state;
      }
      return createInitialState();
    }

    default:
      return state;
  }
}

/**
 * Returns true if a newly acquired media stream arrived after the user
 * already cancelled/stopped the request, meaning it must be disposed immediately.
 */
export function shouldDisposeLateStream(state) {
  return state.status !== STATES.REQUESTING;
}
