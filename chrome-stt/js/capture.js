/**
 * Audio capture & Web Audio mixing for Chrome STT.
 *
 * Modes:
 * - 'mic': getUserMedia({ audio: true })
 * - 'system': getDisplayMedia({ video: true, audio: true, systemAudio: 'include' })
 * - 'mix': both mic and system mixed at 0.5 gain each into MediaStreamAudioDestinationNode
 *
 * Never connects to audioCtx.destination (prevents speaker feedback).
 */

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

/**
 * Acquire media streams for the given mode, checking `isCancelled()` after each
 * async permission prompt so late-arriving streams are immediately stopped.
 *
 * @param {{
 *   mode: 'mic' | 'system' | 'mix',
 *   isCancelled: () => boolean,
 *   onTrackEnded: (reason: string) => void,
 *   mediaDevices?: MediaDevices,
 *   AudioContextCtor?: typeof AudioContext,
 * }} options
 */
export async function acquireCapture({
  mode,
  isCancelled,
  onTrackEnded,
  mediaDevices = navigator.mediaDevices,
  AudioContextCtor = window.AudioContext || window.webkitAudioContext,
}) {
  if (!mediaDevices) {
    throw Object.assign(new Error('此瀏覽器不支援媒體擷取 API（navigator.mediaDevices）'), {
      code: 'not-supported',
    });
  }

  let micStream = null;
  let displayStream = null;
  let audioCtx = null;

  const cleanupAll = () => {
    stopStreamTracks(micStream);
    stopStreamTracks(displayStream);
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  };

  try {
    if (mode === 'mic' || mode === 'mix') {
      micStream = await mediaDevices.getUserMedia({ audio: true });
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      if (micStream.getAudioTracks().length === 0) {
        cleanupAll();
        throw Object.assign(new Error('未取得麥克風音訊軌'), { code: 'audio-capture' });
      }
    }

    if (mode === 'system' || mode === 'mix') {
      displayStream = await mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
        systemAudio: 'include',
      });
      if (isCancelled()) {
        cleanupAll();
        return null;
      }
      if (displayStream.getAudioTracks().length === 0) {
        cleanupAll();
        throw Object.assign(
          new Error('未取得系統或分頁音訊軌。請選「整個螢幕」並勾選「分享系統音訊」，或選擇包含音訊的分頁。'),
          { code: 'audio-capture' }
        );
      }
      // Stop video track immediately so screen-sharing video indicator turns off
      for (const videoTrack of displayStream.getVideoTracks?.() ?? []) {
        try {
          videoTrack.stop();
        } catch {
          // Ignore already-stopped tracks
        }
      }
    }

    // Route through Web Audio MediaStreamAudioDestinationNode (never to audioCtx.destination)
    audioCtx = new AudioContextCtor();
    const destination = audioCtx.createMediaStreamDestination();

    if (micStream) {
      const micSource = audioCtx.createMediaStreamSource(micStream);
      const micGain = audioCtx.createGain();
      micGain.gain.value = mode === 'mix' ? 0.5 : 1.0;
      micSource.connect(micGain).connect(destination);
    }

    if (displayStream) {
      const sysSource = audioCtx.createMediaStreamSource(displayStream);
      const sysGain = audioCtx.createGain();
      sysGain.gain.value = mode === 'mix' ? 0.5 : 1.0;
      sysSource.connect(sysGain).connect(destination);
    }

    const outputTrack = destination.stream.getAudioTracks()[0];
    if (!outputTrack) {
      cleanupAll();
      throw Object.assign(new Error('無法建立混音輸出音軌'), { code: 'audio-capture' });
    }

    // Monitor all required input tracks for unexpected ending (e.g. user clicks "Stop sharing")
    const requiredTracks = [
      ...(micStream ? micStream.getAudioTracks() : []),
      ...(displayStream ? displayStream.getAudioTracks() : []),
    ];

    let endedNotified = false;
    const handleEnded = () => {
      if (endedNotified) return;
      endedNotified = true;
      onTrackEnded('音訊來源已結束（可能已停止分享或裝置中斷）');
    };

    for (const track of requiredTracks) {
      track.addEventListener('ended', handleEnded, { once: true });
    }

    return {
      track: outputTrack,
      isTrackLive: () =>
        outputTrack.readyState === 'live' &&
        requiredTracks.every((t) => t.readyState === 'live'),
      cleanup: cleanupAll,
    };
  } catch (err) {
    cleanupAll();
    throw err;
  }
}
