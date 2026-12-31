// 測試用的假 Chrome：只講 redpen 用到的 CDP，從 fd 3 讀、往 fd 4 寫（\0 分隔）。
// FAKE_PID_FILE：寫下自己的 pid。FAKE_HOLD_FILE：設了就起一個握著 stderr 的孫行程（sleep），並把它的 pid 寫進去，模擬 Chrome 留下的孫行程。
import fs from 'node:fs';
import { spawn } from 'node:child_process';

if (process.env.FAKE_PID_FILE) fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid));
if (process.env.FAKE_ARGV_FILE) fs.writeFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_HOLD_FILE) {
  const grandchild = spawn('sleep', ['600'], { stdio: ['ignore', 'ignore', 'inherit'] });
  fs.writeFileSync(process.env.FAKE_HOLD_FILE, String(grandchild.pid));
  grandchild.unref();
}

const input = fs.createReadStream('', { fd: 3 });
let buffer = '';
const send = message => fs.writeSync(4, JSON.stringify(message) + '\0');
const reply = (id, result) => send({ id, result });
input.setEncoding('utf8');
input.on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    // 測試用：收到指定的方法就寫標記檔；指定的方法永遠不回覆（模擬拍圖卡住）
    if (process.env.FAKE_MARK_FILE && message.method === process.env.FAKE_MARK_ON) fs.writeFileSync(process.env.FAKE_MARK_FILE, 'x');
    if (process.env.FAKE_HANG_ON && message.method === process.env.FAKE_HANG_ON) break;
    switch (message.method) {
      case 'Browser.getVersion': reply(message.id, { product: 'Fake/1' }); break;
      case 'Target.createTarget': reply(message.id, { targetId: 't1' }); break;
      case 'Target.attachToTarget': reply(message.id, { sessionId: 's1' }); break;
      case 'Target.closeTarget': reply(message.id, { success: true }); break;
      case 'Runtime.evaluate':
        // 模擬 Ctrl-C：整個行程群組收到訊號，Chrome 也一起死（錯誤可能比訊號先到）。
        // 收到 SIGINT 但 Chrome 不退出、回錯誤：模擬收尾時 Chrome 還沒關完
        if (process.env.FAKE_SIGINT_KEEP) { process.kill(process.ppid, 'SIGINT'); send({ id: message.id, error: { message: 'interrupted' } }); break; }
        if (process.env.FAKE_SIGINT_PARENT) { process.kill(process.ppid, 'SIGINT'); process.exit(1); }
        reply(message.id, { result: { value: { width: 1, height: 1 } } }); break;
      case 'Browser.close':
        // 不理會關閉要求：要靠 redpen 強制結束。
        if (process.env.FAKE_IGNORE_CLOSE) break;
        // 模擬收尾關瀏覽器的時候，使用者按了 Ctrl-C。
        if (process.env.FAKE_SIGINT_ON_CLOSE) process.kill(process.ppid, 'SIGINT');
        send({ id: message.id, result: {} }); process.exit(0);
      default: reply(message.id, {});
    }
  }
});
