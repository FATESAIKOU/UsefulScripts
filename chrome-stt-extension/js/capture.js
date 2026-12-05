/**
 * Audio capture & Web Audio mixing for the extension.
 *
 * Modes: 'mic' | 'system' | 'mic+system'
 *
 * - system ("PC audio"): Chrome's share dialog via getDisplayMedia. The user may
 *   pick a tab, a window or the whole screen. Chrome insists on a video track,
 *   so it is requested but stopped immediately; only the audio track is kept.
 *   Sharing a tab gives audio on every OS; window sharing has none, and
 *   whole-screen audio depends on the OS. Shared audio is NOT routed back to
 *   the speakers (the source keeps playing by itself; routing would echo).
 * - Microphone and mixed output are NEVER connected to audioCtx.destination
 *   (prevents speaker feedback).
 */

export const MODES = Object.freeze(['mic', 'system', 'mic+system']);

export function modeUses(mode) {
  return {
    mic: mode === 'mic' || mode.startsWith('mic+'),
    system: mode === 'system' || mode === 'mic+system',
  };
}

export function stopStreamTracks(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks
    }
  }
}

/** Stop the (unwanted) video tracks of a stream, keeping its audio. */
export function dropVideoTracks(stream) {
  for (const track of stream.getVideoTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore
    }
  }
}

/** getDisplayMedia constraints for the share dialog (tab, window or screen). */
export function displayConstraints() {
  return {
    video: true,
    audio: true,
    systemAudio: 'include',
    selfBrowserSurface: 'exclude',
  };
}

const fail = (message, code) => Object.assign(new Error(message), { code });

/**
 * @param {{
 *   mode: string,
 *   isCancelled: () => boolean,
 *   onTrackEnded: (reason: string) => void,
 *   mediaDevices?: MediaDevices,
 *   AudioContextCtor?: typeof AudioContext,
 * }} options
 * @returns {Promise<null | { track, analyser, isTrackLive, setEnabled, cleanup }>}
 */
export async function acquireCapture({
  mode,
  isCancelled,
  onTrackEnded,
  mediaDevices = globalThis.navigator?.mediaDevices,
  AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
}) {
  if (!MODES.includes(mode)) throw fail(`unknown mode: ${mode}`, 'bad-mode');
  if (!mediaDevices) throw fail('mediaDevices is not available', 'not-supported');
  const uses = modeUses(mode);
  const mixed = [uses.mic, uses.system].filter(Boolean).length > 1;

  let micStream = null;
  let systemStream = null;
  let audioCtx = null;

  const cleanupAll = () => {
    stopStreamTracks(micStream);
    stopStreamTracks(systemStream);
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  };

  try {
    if (uses.system) {
      try {
        systemStream = await mediaDevices.getDisplayMedia(displayConstraints());
      } catch (err) {
        // Closing the dialog rejects with NotAllowedError: a cancel, not a failure.
        if (err?.name === 'NotAllowedError') throw Object.assign(err, { code: 'user-cancelled' });
        throw err;
      }
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      dropVideoTracks(systemStream);
      const audioTracks = systemStream.getAudioTracks();
      if (audioTracks.length === 0 || audioTracks.some((t) => t.readyState !== 'live')) {
        throw fail('no shared audio track', 'no-shared-audio');
      }
    }

    if (uses.mic) {
      micStream = await mediaDevices.getUserMedia({ audio: true });
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      if (micStream.getAudioTracks().length === 0) {
        throw fail('no microphone track', 'audio-capture');
      }
    }

    audioCtx = new AudioContextCtor();
    const destination = audioCtx.createMediaStreamDestination();
    const level = mixed ? 0.5 : 1.0;
    // Local level meter only: the analyser is never connected to any output.
    const analyser = audioCtx.createAnalyser ? audioCtx.createAnalyser() : null;
    if (analyser) analyser.fftSize = 1024;

    const route = (stream) => {
      const source = audioCtx.createMediaStreamSource(stream);
      const gain = audioCtx.createGain();
      gain.gain.value = level;
      source.connect(gain).connect(destination);
      if (analyser) gain.connect(analyser);
      return source;
    };

    if (micStream) route(micStream);
    if (systemStream) route(systemStream);

    const outputTrack = destination.stream.getAudioTracks()[0];
    if (!outputTrack) throw fail('no mixed output track', 'audio-capture');

    const requiredTracks = [micStream, systemStream]
      .filter(Boolean)
      .flatMap((s) => s.getAudioTracks());

    let endedNotified = false;
    const handleEnded = () => {
      if (endedNotified) return;
      endedNotified = true;
      onTrackEnded('source-ended');
    };
    for (const track of requiredTracks) {
      track.addEventListener('ended', handleEnded, { once: true });
    }

    return {
      track: outputTrack,
      analyser,
      isTrackLive: () =>
        outputTrack.readyState === 'live' && requiredTracks.every((t) => t.readyState === 'live'),
      setEnabled: (enabled) => {
        outputTrack.enabled = enabled;
      },
      cleanup: cleanupAll,
    };
  } catch (err) {
    cleanupAll();
    throw err;
  }
}
