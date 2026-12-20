/**
 * Pre-meeting form for AI meeting support (DESIGN-meeting §5; d3c).
 *
 * The purpose (one line) and the background (free text) are typed before recording. They
 * live only in memory: nothing here touches storage. Empty input is valid and never blocks
 * recording; the first one-minute digest then fills in the topic's purpose and background.
 *
 * `normalizePreMeeting` and `applyPreMeetingContext` are pure. Lengths count code points
 * (so a Japanese character is one), and over-long input is cut and reported through
 * `truncated`, never rejected.
 */

import { CAPS, capList } from './ai-state.js';

export const PRE_MEETING_LIMITS = Object.freeze({ purpose: 100, background: 400 });

const cutToLength = (text, max) => {
  const chars = Array.from(text);
  return chars.length > max
    ? { text: chars.slice(0, max).join(''), truncated: true }
    : { text, truncated: false };
};

/**
 * Turns raw form values into the preMeetingContext shape.
 * - `purpose`: a single line (line breaks become spaces), trimmed, at most 100 characters.
 * - `background`: the free text trimmed and cut to 400 characters; `backgroundItems` splits it
 *   into non-empty lines (the state keeps at most CAPS.background of them).
 */
export function normalizePreMeeting({ purpose = '', background = '' } = {}) {
  const purposeCut = cutToLength(String(purpose ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim(), PRE_MEETING_LIMITS.purpose);
  const backgroundCut = cutToLength(String(background ?? '').trim(), PRE_MEETING_LIMITS.background);
  return {
    purpose: purposeCut.text,
    background: backgroundCut.text,
    backgroundItems: backgroundCut.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== ''),
    truncated: { purpose: purposeCut.truncated, background: backgroundCut.truncated },
  };
}

/** Japanese note for the form when something was cut, or `''` when nothing was. */
export function truncationNote(truncated) {
  const parts = [];
  if (truncated?.purpose) parts.push(`目的は ${PRE_MEETING_LIMITS.purpose} 字まで`);
  if (truncated?.background) parts.push(`背景は ${PRE_MEETING_LIMITS.background} 字まで`);
  return parts.length === 0 ? '' : `${parts.join('、')}です。超えた分は切り捨てました。`;
}

/**
 * Writes the form's context into a MeetingState and returns a new state (the input is not
 * mutated). Empty input leaves `preMeetingContext` empty, which is a valid start.
 */
export function applyPreMeetingContext(state, input = {}) {
  const normalized = normalizePreMeeting(input);
  return {
    ...state,
    preMeetingContext: {
      purpose: normalized.purpose,
      background: capList(normalized.backgroundItems, CAPS.background),
    },
  };
}
