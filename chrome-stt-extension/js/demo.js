/**
 * Display-only demo page: `app.html?demo=offtopic|idle|locked&theme=light|dark` (d-ui-fix-480, #77).
 *
 * The demo renders one fictional MeetingState into the AI pane. It never creates the AI
 * controller, never reads storage or permissions, never starts recording, and sends nothing:
 * nothing here imports the client, the controller or the recognizer. Unknown query values are ignored.
 * Every fictional text is a fixed string; nothing from the page or a file is shown.
 */

import { createMeetingState, addTopic, setProposal, setOffTopicAlert } from './ai-state.js';
import { renderAiPane } from './ai-view.js';
import { PERMISSION_STATES } from './ai-permissions.js';

export const DEMO_NAMES = Object.freeze(['offtopic', 'idle', 'locked']);
export const DEMO_THEMES = Object.freeze(['light', 'dark']);

// Recording and language controls: they would start or change a session, so the demo disables them.
export const DEMO_FROZEN_IDS = Object.freeze([
  'start-btn',
  'pause-btn',
  'stop-btn',
  'download-btn',
  'install-btn',
  'mode-select',
  'lang-select',
]);

/** `{ demo, theme }`: each is the valid value or `null`. Unknown or missing values are ignored. */
export function parseDemoQuery(search = '') {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const demo = params.get('demo');
  const theme = params.get('theme');
  return {
    demo: DEMO_NAMES.includes(demo) ? demo : null,
    theme: DEMO_THEMES.includes(theme) ? theme : null,
  };
}

const OFF_TOPIC_ALERT = Object.freeze({
  isOffTopic: true,
  reason: '討論已從第 3 章轉到選店的話題。',
  suggestedLine: 'では、第 3 章の話に戻しましょうか。',
});
const ON_TOPIC_ALERT = Object.freeze({ isOffTopic: false, reason: '', suggestedLine: '' });

/** A fictional MeetingState for the named demo. Throws for an unknown name. */
export function buildDemoState(name) {
  if (!DEMO_NAMES.includes(name)) throw new RangeError(`unknown demo: ${name}`);
  let s = createMeetingState({
    meetingId: 'fictional-reading-group-demo',
    lang: 'ja-JP',
    preMeetingContext: {
      purpose: '虛構讀書會：讀完第 3 章並確認用語',
      background: ['上次讀到第 2 章', '分工還沒有決定'],
    },
  });
  s = addTopic(
    s,
    {
      id: 'demo-topic-1',
      title: '第 3 章的重點對齊',
      purpose: '用語的意思在組員間一致',
      background: ['第 2 章的結論是暫定的', '組員的讀法不同'],
      conditions: ['每人一分鐘內發言', '結論要寫下來'],
    },
    1000,
  );
  s = addTopic(
    s,
    {
      id: 'demo-topic-2',
      title: '下次的分工',
      purpose: '下次要讀的範圍與負責人',
      background: ['候選有兩位組員'],
      conditions: ['三週後再聚會'],
    },
    2000,
  );
  s = setProposal(s, { recommendedAction: '第 3 章的關鍵詞，先請兩位各說一個定義', mode: 'deep' }, 3000);
  s = setOffTopicAlert(s, name === 'offtopic' ? OFF_TOPIC_ALERT : ON_TOPIC_ALERT, 5, 3000);
  return s;
}

/** Switch and gate flags for the named demo: `locked` is closed by the gate, the others are on. */
export function demoFlagsOf(name) {
  if (!DEMO_NAMES.includes(name)) throw new RangeError(`unknown demo: ${name}`);
  if (name === 'locked') {
    return { gate: false, permission: PERMISSION_STATES.DENIED, hasSettings: false, switchOn: false };
  }
  return {
    gate: true,
    permission: PERMISSION_STATES.GRANTED,
    hasSettings: true,
    switchOn: true,
    sending: false,
    error: null,
  };
}

/** Sets `data-theme` on the root when a valid theme is given; otherwise the OS setting applies. */
export function applyDemoTheme(doc, theme) {
  if (DEMO_THEMES.includes(theme)) doc.documentElement.dataset.theme = theme;
}

/** Renders the named demo into the AI pane and disables the recording controls. Returns the view model. */
export function renderDemoPage(name, { doc, els }) {
  const vm = renderAiPane(buildDemoState(name), { els, flags: demoFlagsOf(name), doc });
  for (const id of DEMO_FROZEN_IDS) {
    const el = doc.getElementById(id);
    if (el) el.disabled = true;
  }
  return vm;
}
