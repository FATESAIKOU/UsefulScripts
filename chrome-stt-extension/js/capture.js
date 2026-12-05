/**
 * Audio capture & Web Audio mixing for the extension.
 *
 * Modes: 'mic' | 'tab' | 'system' | 'mic+tab' | 'mic+system'
 *
 * - tab (default, tabMethod 'display'): Chrome's tab picker via getDisplayMedia.
 *   Video is required by Chrome, so it is requested and stopped at once; only
 *   the audio is kept. The shared tab keeps playing on its own, so the audio
 *   is NOT routed back to the speakers (that would echo).
 * - tab (tabMethod 'tabCapture', kept but not used by the UI): stream id comes
 *   from the service worker (getTabStreamId), consumed with
 *   getUserMedia({ chromeMediaSource: 'tab' }). Capturing mutes the tab, so the
 *   tab audio is also routed back to the speakers.
 * - system: stream id from chrome.desktopCapture (getDesktopStreamId), consumed
 *   with getUserMedia({ chromeMediaSource: 'desktop' }). Needs "share audio".
 *   Chrome insists on a video track for desktop capture, so it is requested
 *   but stopped immediately; only the audio track is kept and used.
 * - Microphone and mixed output are NEVER connected to audioCtx.destination
 *   (prevents speaker feedback).
 */

export const MODES = Object.freeze(['mic', 'tab', 'system', 'mic+tab', 'mic+system']);

export function modeUses(mode) {
  return {
    mic: mode === 'mic' || mode.startsWith('mic+'),
    tab: mode === 'tab' || mode === 'mic+tab',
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

export const TAB_PICKER_OPTIONS = Object.freeze({
  video: true,
  audio: true,
  preferCurrentTab: false,
  selfBrowserSurface: 'exclude',
  surfaceSwitching: 'exclude',
  video_displaySurface: 'browser',
});

/** getDisplayMedia constraints for the tab picker (opens on the Chrome tab list). */
export function tabPickerConstraints() {
  const { video_displaySurface, ...rest } = TAB_PICKER_OPTIONS;
  return { ...rest, video: { displaySurface: video_displaySurface } };
}

const fail = (message, code) => Object.assign(new Error(message), { code });

/**
 * @param {{
 *   mode: string,
 *   isCancelled: () => boolean,
 *   onTrackEnded: (reason: string) => void,
 *   tabMethod?: 'display' | 'tabCapture',
 *   getTabStreamId?: () => Promise<string>,
 *   getDesktopStreamId?: () => Promise<string | null>,
 *   mediaDevices?: MediaDevices,
 *   AudioContextCtor?: typeof AudioContext,
 * }} options
 * @returns {Promise<null | { track, analyser, isTrackLive, setEnabled, cleanup }>}
 */
export async function acquireCapture({
  mode,
  isCancelled,
  onTrackEnded,
  tabMethod = 'display',
  getTabStreamId,
  getDesktopStreamId,
  mediaDevices = globalThis.navigator?.mediaDevices,
  AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
}) {
  if (!MODES.includes(mode)) throw fail(`unknown mode: ${mode}`, 'bad-mode');
  if (!mediaDevices) throw fail('mediaDevices is not available', 'not-supported');
  const uses = modeUses(mode);
  const mixed = [uses.mic, uses.tab, uses.system].filter(Boolean).length > 1;

  let micStream = null;
  let tabStream = null;
  let systemStream = null;
  let audioCtx = null;

  const cleanupAll = () => {
    stopStreamTracks(micStream);
    stopStreamTracks(tabStream);
    stopStreamTracks(systemStream);
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  };

  try {
    if (uses.tab && tabMethod === 'display') {
      try {
        tabStream = await mediaDevices.getDisplayMedia(tabPickerConstraints());
      } catch (err) {
        // Closing the picker rejects with NotAllowedError: a cancel, not a failure.
        if (err?.name === 'NotAllowedError') throw Object.assign(err, { code: 'user-cancelled' });
        throw err;
      }
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      dropVideoTracks(tabStream);
      const audioTracks = tabStream.getAudioTracks();
      if (audioTracks.length === 0 || audioTracks.some((t) => t.readyState !== 'live')) {
        throw fail('no tab audio track', 'no-tab-audio');
      }
    } else if (uses.tab) {
      const streamId = await getTabStreamId();
      if (isCancelled()) return null;
      tabStream = await mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
        video: false,
      });
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      if (tabStream.getAudioTracks().length === 0) {
        throw fail('no tab audio track', 'no-audio-track');
      }
    }

    if (uses.system) {
      const streamId = await getDesktopStreamId();
      if (isCancelled()) return null;
      if (!streamId) throw fail('desktop picker cancelled', 'user-cancelled');
      // Use the id immediately: it is single-use and expires after a few seconds.
      const desktop = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: streamId } };
      systemStream = await mediaDevices.getUserMedia({ audio: desktop, video: desktop });
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      dropVideoTracks(systemStream);
      const audioTracks = systemStream.getAudioTracks();
      if (audioTracks.length === 0 || audioTracks.some((t) => t.readyState !== 'live')) {
        throw fail('no system audio track', 'no-audio-track');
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
    if (tabStream) {
      const tabSource = route(tabStream);
      // Only tabCapture silences the tab; play it back (tab audio only).
      // getDisplayMedia leaves the tab audible, so routing it back would echo.
      if (tabMethod === 'tabCapture') tabSource.connect(audioCtx.destination);
    }

    const outputTrack = destination.stream.getAudioTracks()[0];
    if (!outputTrack) throw fail('no mixed output track', 'audio-capture');

    const requiredTracks = [micStream, tabStream, systemStream]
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
