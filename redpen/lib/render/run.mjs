import { spawn } from 'node:child_process';

// 起外部工具（DESIGN 第 8 節 PDF）。不經 shell；detached 讓工具自成行程群組，收群組就是對這個 pgid 送 SIGKILL。
// 解析成 {code}（工具正常結束，不論結束碼）；拒絕時 .code 是：TOOL_TIMEOUT、TOOL_ABORTED，或 spawn 的錯誤碼（ENOENT、EACCES…）。
// 工具的 stdin、stdout、stderr 一律 ignore：工具的輸出不進錯誤訊息，結果只從它寫出的檔讀。
// env 併在 process.env 之上（同名以 env 為準）；cwd 不給就沿用父行程。兩者都不給時與原本完全相同。
export function runTool(bin, args, { timeoutMs, signal, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const fail = code => Object.assign(new Error(code), { code });
    if (signal?.aborted) return reject(fail('TOOL_ABORTED'));
    if (timeoutMs !== undefined && timeoutMs <= 0) return reject(fail('TOOL_TIMEOUT'));
    const options = { detached: true, stdio: ['ignore', 'ignore', 'ignore'] };
    if (env) options.env = { ...process.env, ...env };
    if (cwd) options.cwd = cwd;
    let child;
    try { child = spawn(bin, args, options); }
    catch (error) { return reject(error); }
    // pgid 就是 leader 的 pid；leader 被 reap 之前這個 id 不會被別的群組拿去用。
    const pgid = child.pid;
    const killGroup = () => { if (pgid) try { process.kill(-pgid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
    let settled = false;
    let timer;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle(value);
    };
    // 中止：監聽是同步跑的，群組當場收掉（C-105）。
    const onAbort = () => { killGroup(); finish(reject, fail('TOOL_ABORTED')); };
    child.on('error', error => finish(reject, error));
    // leader 結束後不論結果再收一次：它留下的背景子行程不能在工作資料夾刪掉後繼續寫。
    child.on('exit', code => { killGroup(); finish(resolve, { code }); });
    if (timeoutMs !== undefined) timer = setTimeout(() => { killGroup(); finish(reject, fail('TOOL_TIMEOUT')); }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
