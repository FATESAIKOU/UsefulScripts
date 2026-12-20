import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMeetingState,
  addTopic,
  switchTopic,
  mergeTopics,
  updateTopic,
  setProposal,
  setOffTopicAlert,
  activeTopic,
  findTopic,
  CAPS,
} from '../js/ai-state.js';

const fresh = () => createMeetingState({ meetingId: 'mtg-1', lang: 'ja-JP', preMeetingContext: { purpose: ' 決定範圍 ' } });
const seven = (p) => Array.from({ length: 7 }, (_, i) => `${p}${i + 1}`);

test('init: empty topics, no active topic, purpose trimmed, lang kept', () => {
  const s = fresh();
  assert.equal(s.topics.length, 0);
  assert.equal(s.activeTopicId, null);
  assert.equal(s.preMeetingContext.purpose, '決定範圍');
  assert.equal(s.lang, 'ja-JP');
  assert.equal(s.rollingSummary.summarizedUpToSeq, 0);
});

test('init rejects languages outside ja-JP / en-US (contract: only two languages)', () => {
  assert.throws(() => createMeetingState({ meetingId: 'x', lang: 'zh-TW' }), TypeError);
  assert.doesNotThrow(() => createMeetingState({ meetingId: 'x', lang: 'en-US' }));
});

test('addTopic makes the new topic active and closes the previous active one', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B' }, 2000);
  assert.equal(s.activeTopicId, 'topic-2');
  assert.equal(findTopic(s, 'topic-1').status, 'closed');
  assert.equal(findTopic(s, 'topic-2').status, 'active');
  assert.equal(activeTopic(s).id, 'topic-2');
});

test('addTopic refuses a duplicate id and returns the same state', () => {
  const s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  assert.equal(addTopic(s, { id: 'topic-1', title: 'again' }, 2000), s);
});

test('switchTopic reactivates a closed topic and closes the current one', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B' }, 2000);
  s = switchTopic(s, 'topic-1', 3000);
  assert.equal(s.activeTopicId, 'topic-1');
  assert.equal(findTopic(s, 'topic-1').status, 'active');
  assert.equal(findTopic(s, 'topic-2').status, 'closed');
});

test('switchTopic ignores unknown topics and merged topics', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B' }, 2000);
  s = mergeTopics(s, 'topic-1', 'topic-2', 3000);
  assert.equal(switchTopic(s, 'nope', 4000), s);
  assert.equal(switchTopic(s, 'topic-1', 4000), s, 'merged topic must not be reactivated');
});

test('topic fields are capped to 1 purpose, 5 background, 5 conditions', () => {
  const s = addTopic(fresh(), { id: 't', title: 'T', purpose: ['第一', '第二'], background: seven('b'), conditions: seven('c') }, 0);
  const t = findTopic(s, 't');
  assert.equal(CAPS.background, 5);
  assert.equal(t.purpose, '第一', 'purpose list keeps only the first entry');
  assert.equal(t.background.length, 5);
  assert.equal(t.conditions.length, 5);
  assert.deepEqual(t.background, seven('b').slice(0, 5));
});

test('list cap removes blanks and duplicates before counting', () => {
  const s = addTopic(fresh(), { id: 't', title: 'T', background: ['', ' x ', 'x', 'y', 5, null] }, 0);
  assert.deepEqual(findTopic(s, 't').background, ['x', 'y']);
});

test('mergeTopics marks the source merged with mergedInto and keeps its own fields', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A', background: ['a1'], conditions: ['ca'], conclusion: '結論A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B', purpose: '目的B', background: ['b1'], conditions: ['cb'], conclusion: '結論B' }, 2000);
  const merged = mergeTopics(s, 'topic-1', 'topic-2', 3000);
  const a = findTopic(merged, 'topic-1');
  assert.equal(a.status, 'merged');
  assert.equal(a.mergedInto, 'topic-2');
  assert.deepEqual(a.background, ['a1'], 'source keeps its own background');
  assert.equal(a.conclusion, '結論A');
});

test('mergeTopics folds background and conditions into the target under the caps, and keeps target purpose and conclusion', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A', background: ['a1', 'a2', 'a3'], conditions: ['ca1', 'ca2', 'ca3'] }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B', purpose: '目的B', background: ['b1', 'b2', 'b3', 'b4'], conditions: ['cb1', 'cb2', 'cb3', 'cb4'], conclusion: '結論B' }, 2000);
  const merged = mergeTopics(s, 'topic-1', 'topic-2', 3000);
  const b = findTopic(merged, 'topic-2');
  assert.equal(b.background.length, 5, 'background capped at 5 after merge');
  assert.deepEqual(b.background, ['b1', 'b2', 'b3', 'b4', 'a1']);
  assert.equal(b.conditions.length, 5, 'conditions capped at 5 after merge');
  assert.equal(b.purpose, '目的B', 'purpose stays the target’s single line');
  assert.equal(b.conclusion, '結論B', 'target conclusion is not overwritten');
});

test('mergeTopics refuses self-merge and merging an already merged topic', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B' }, 2000);
  assert.equal(mergeTopics(s, 'topic-1', 'topic-1', 3000), s);
  const once = mergeTopics(s, 'topic-1', 'topic-2', 3000);
  assert.equal(mergeTopics(once, 'topic-1', 'topic-2', 4000), once);
});

test('merging the active topic moves the active id to the target', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B' }, 2000);
  const merged = mergeTopics(s, 'topic-2', 'topic-1', 3000);
  assert.equal(merged.activeTopicId, 'topic-1');
  assert.equal(findTopic(merged, 'topic-1').status, 'active');
});

test('updateTopic changes content but cannot change status, mergedInto or id', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = updateTopic(s, 'topic-1', { title: 'A2', status: 'merged', mergedInto: 'x', id: 'hacked', conditions: seven('c') }, 2000);
  const t = findTopic(s, 'topic-1');
  assert.equal(t.title, 'A2');
  assert.equal(t.status, 'active');
  assert.equal(t.mergedInto, null);
  assert.equal(t.id, 'topic-1');
  assert.equal(t.conditions.length, 5);
});

test('updateTopic does not edit a merged topic', () => {
  let s = addTopic(fresh(), { id: 'topic-1', title: 'A' }, 1000);
  s = addTopic(s, { id: 'topic-2', title: 'B' }, 2000);
  s = mergeTopics(s, 'topic-1', 'topic-2', 3000);
  assert.equal(updateTopic(s, 'topic-1', { title: 'changed' }, 4000), s);
});

test('setProposal keeps the previous recommendation when the new one is empty; mode must be known', () => {
  let s = setProposal(fresh(), { recommendedAction: '確認負責人', mode: 'deep' }, 1000);
  assert.equal(s.proposal.recommendedAction, '確認負責人');
  assert.equal(s.proposal.mode, 'deep');
  s = setProposal(s, { recommendedAction: '  ', mode: 'bogus' }, 2000);
  assert.equal(s.proposal.recommendedAction, '確認負責人');
  assert.equal(s.proposal.mode, null);
});

test('setOffTopicAlert coerces isOffTopic to a boolean and never moves checkedUpToSeq backwards', () => {
  let s = setOffTopicAlert(fresh(), { isOffTopic: true, reason: '離題', suggestedLine: '回到主題' }, 68, 1000);
  assert.equal(s.offTopicAlert.isOffTopic, true);
  s = setOffTopicAlert(s, { isOffTopic: 'yes' }, 50, 2000);
  assert.equal(s.offTopicAlert.isOffTopic, false, 'non-true value is not an alert');
  assert.equal(s.offTopicAlert.checkedUpToSeq, 68);
});
