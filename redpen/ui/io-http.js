// 電腦版的傳輸：連本機服務（DESIGN 第 6 節）。路徑、標頭與順序照舊；畫面只經這裡拿圖、存、送、取消。
let token = sessionStorage.getItem('redpen-token');
let alive = null;

const authHeaders = (extra = {}) => (token ? { 'X-Redpen-Token': token, ...extra } : { ...extra });

async function request(path, { method = 'GET', json, body, type } = {}) {
  const headers = authHeaders();
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (type) headers['Content-Type'] = type;
  const response = await fetch(path, { method, headers, body });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.message || `HTTP ${response.status}`), { code: detail.error || 'internal' });
  }
  return response.status === 204 ? null : response.json();
}

// 存活連線：一直讀到斷線，斷了 1 秒後重連；不通知畫面（現行畫面不顯示連線狀態）
function connectAlive() {
  if (alive || !token) return;
  const controller = new AbortController();
  alive = controller;
  (async () => {
    try {
      const response = await fetch('/api/alive', { headers: authHeaders(), signal: controller.signal });
      const reader = response.body.getReader();
      while (!(await reader.read()).done) { /* 只為了一直讀到斷線 */ }
    } catch {
      // 中止或斷線都走下面的重連
    }
    if (alive !== controller) return;
    alive = null;
    setTimeout(connectAlive, 1000);
  })();
}

// 服務回錯時丟 { code, message }（code 是服務的代碼；沒有代碼時是 internal）
export function createHttpIo() {
  return {
    // 換 token（網址帶 #c= 時）、讀文件、開存活連線
    async load() {
      const code = new URLSearchParams(location.hash.slice(1)).get('c');
      if (code) {
        const session = await request('/api/session', { method: 'POST', json: { code } });
        token = session.token;
        sessionStorage.setItem('redpen-token', token);
        history.replaceState(null, '', location.pathname);
      }
      const doc = await request('/api/doc');
      connectAlive();
      return doc;
    },
    async tile(f, p, t) {
      const response = await fetch(`/api/page/${f}/${p}/${t}`, { headers: authHeaders() });
      if (!response.ok) throw new Error('圖片載入失敗');
      return response.blob();
    },
    saveDraft(f, marks, baseRev) {
      return request(`/api/draft/${f}`, { method: 'PUT', json: { baseRev, marks } });
    },
    // plan → 逐張 renderShot 畫圖 → 上傳 → submit；renderShot(fi, shot, marks) 回 PNG 的 Blob
    async submit(revs, renderShot) {
      const plan = await request('/api/plan', { method: 'POST', json: { revs } });
      for (const [fi, planned] of plan.files.entries()) {
        for (const shot of planned.shots) {
          const blob = await renderShot(fi, shot, planned.marks);
          await request(`/api/shot/${encodeURIComponent(plan.planId)}/${encodeURIComponent(shot.name)}`, { method: 'PUT', body: blob, type: 'image/png' });
        }
      }
      await request('/api/submit', { method: 'POST', json: { planId: plan.planId } });
      return { state: 'sent' };
    },
    async cancel() {
      await request('/api/cancel', { method: 'POST', json: {} });
    },
    // 離頁：中止存活連線（不重連）
    close() {
      alive?.abort();
      alive = null;
    },
    // 回頁：沒有連線時再連
    resume() {
      connectAlive();
    },
  };
}
