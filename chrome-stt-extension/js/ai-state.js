/**
 * Pure MeetingState helpers for AI meeting support (DESIGN-meeting §4.3).
 *
 * Every helper returns a new state and never mutates its input. Field caps
 * (5 / 1 / 5): background at most 5 items, purpose is one line, conditions at
 * most 5 items. A merged topic keeps its own data and is not capped.
 */

export const LANGS = Object.freeze(['ja-JP', 'en-US']);
export const TOPIC_STATUS = Object.freeze({ ACTIVE: 'active', CLOSED: 'closed', MERGED: 'merged' });
export const PROPOSAL_MODES = Object.freeze(['deep', 'expand', 'converge']);
export const CAPS = Object.freeze({ background: 5, conditions: 5 });

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Purpose is a single line: if a list is given, keep its first non-empty entry.
function cleanPurpose(value) {
  if (Array.isArray(value)) return cleanText(value.find((v) => cleanText(v) !== ''));
  return cleanText(value);
}

export function capList(items, max) {
  const out = [];
  if (!Array.isArray(items)) return out;
  for (const item of items) {
    const text = cleanText(item);
    if (text && !out.includes(text)) out.push(text);
    if (out.length === max) break;
  }
  return out;
}

function makeTopic(input, status, nowMs) {
  return {
    id: input.id,
    title: cleanText(input.title),
    status,
    mergedInto: null,
    purpose: cleanPurpose(input.purpose),
    background: capList(input.background, CAPS.background),
    conditions: capList(input.conditions, CAPS.conditions),
    conclusion: cleanText(input.conclusion) || null,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

function replaceTopic(state, next) {
  return { ...state, topics: state.topics.map((t) => (t.id === next.id ? next : t)) };
}

export function findTopic(state, topicId) {
  return state.topics.find((t) => t.id === topicId) ?? null;
}

export function activeTopic(state) {
  return state.activeTopicId ? findTopic(state, state.activeTopicId) : null;
}

export function createMeetingState({ meetingId, lang, preMeetingContext = {} }) {
  if (!LANGS.includes(lang)) throw new TypeError(`unsupported lang: ${lang}`);
  return {
    meetingId: cleanText(meetingId),
    lang,
    preMeetingContext: {
      purpose: cleanPurpose(preMeetingContext.purpose),
      background: capList(preMeetingContext.background, CAPS.background),
    },
    rollingSummary: { text: '', summarizedUpToSeq: 0, updatedAtMs: 0 },
    activeTopicId: null,
    topics: [],
    proposal: { recommendedAction: '', mode: null, updatedAtMs: 0 },
    offTopicAlert: { isOffTopic: false, reason: '', suggestedLine: '', checkedUpToSeq: 0, updatedAtMs: 0 },
  };
}

/** Adds a topic as the active one; the previously active topic becomes closed. */
export function addTopic(state, input, nowMs) {
  const id = cleanText(input?.id);
  if (!id || findTopic(state, id)) return state;
  const topics = state.topics.map((t) =>
    t.status === TOPIC_STATUS.ACTIVE ? { ...t, status: TOPIC_STATUS.CLOSED, updatedAtMs: nowMs } : t,
  );
  return {
    ...state,
    topics: [...topics, makeTopic({ ...input, id }, TOPIC_STATUS.ACTIVE, nowMs)],
    activeTopicId: id,
  };
}

/** Makes an existing, non-merged topic the active one. */
export function switchTopic(state, topicId, nowMs) {
  const target = findTopic(state, topicId);
  if (!target || target.status === TOPIC_STATUS.MERGED || state.activeTopicId === topicId) return state;
  const topics = state.topics.map((t) => {
    if (t.id === topicId) return { ...t, status: TOPIC_STATUS.ACTIVE, updatedAtMs: nowMs };
    if (t.status === TOPIC_STATUS.ACTIVE) return { ...t, status: TOPIC_STATUS.CLOSED, updatedAtMs: nowMs };
    return t;
  });
  return { ...state, topics, activeTopicId: topicId };
}

/**
 * Merges topic `fromId` into `intoId`. The source is marked merged and keeps
 * its own fields. The target receives the source's background and conditions
 * (appended, de-duplicated, capped). Its purpose and conclusion are untouched.
 */
export function mergeTopics(state, fromId, intoId, nowMs) {
  const from = findTopic(state, fromId);
  const into = findTopic(state, intoId);
  if (!from || !into || fromId === intoId) return state;
  if (from.status === TOPIC_STATUS.MERGED || into.status === TOPIC_STATUS.MERGED) return state;
  const topics = state.topics.map((t) => {
    if (t.id === intoId) {
      return {
        ...t,
        status: from.status === TOPIC_STATUS.ACTIVE ? TOPIC_STATUS.ACTIVE : t.status,
        background: capList([...t.background, ...from.background], CAPS.background),
        conditions: capList([...t.conditions, ...from.conditions], CAPS.conditions),
        updatedAtMs: nowMs,
      };
    }
    if (t.id === fromId) return { ...t, status: TOPIC_STATUS.MERGED, mergedInto: intoId, updatedAtMs: nowMs };
    return t;
  });
  return {
    ...state,
    topics,
    activeTopicId: from.status === TOPIC_STATUS.ACTIVE ? intoId : state.activeTopicId,
  };
}

/** Updates content fields of a non-merged topic. Status and id cannot change here. */
export function updateTopic(state, topicId, patch, nowMs) {
  const target = findTopic(state, topicId);
  if (!target || target.status === TOPIC_STATUS.MERGED || !patch || typeof patch !== 'object') return state;
  const next = { ...target, updatedAtMs: nowMs };
  if ('title' in patch) next.title = cleanText(patch.title) || target.title;
  if ('purpose' in patch) next.purpose = cleanPurpose(patch.purpose);
  if ('background' in patch) next.background = capList(patch.background, CAPS.background);
  if ('conditions' in patch) next.conditions = capList(patch.conditions, CAPS.conditions);
  if ('conclusion' in patch) next.conclusion = cleanText(patch.conclusion) || null;
  return replaceTopic(state, next);
}

/** Keeps the previous recommendation when the new one is empty. */
export function setProposal(state, { recommendedAction, mode } = {}, nowMs) {
  return {
    ...state,
    proposal: {
      recommendedAction: cleanText(recommendedAction) || state.proposal.recommendedAction,
      mode: PROPOSAL_MODES.includes(mode) ? mode : null,
      updatedAtMs: nowMs,
    },
  };
}

/** `checkedUpToSeq` never moves backwards. */
export function setOffTopicAlert(state, { isOffTopic, reason, suggestedLine } = {}, checkedUpToSeq, nowMs) {
  return {
    ...state,
    offTopicAlert: {
      isOffTopic: isOffTopic === true,
      reason: cleanText(reason),
      suggestedLine: cleanText(suggestedLine),
      checkedUpToSeq: Math.max(state.offTopicAlert.checkedUpToSeq, checkedUpToSeq),
      updatedAtMs: nowMs,
    },
  };
}
