// 畫面各檔共用的接頭（deps）。app.js 在 mount 時填入：io（傳輸，由呼叫的人給）、sync（存檔）、
// render、refresh、dirty（畫面重畫與存檔）、afterDraw（畫完一輪後要做的事）。
// 各檔只在呼叫時讀，不在載入時讀，所以檔與檔之間不會循環載入。
export const deps = {
  io: null,
  sync: null,
  render: () => {},
  refresh: () => {},
  dirty: () => {},
  afterDraw: () => {},
};
