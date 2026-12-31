import { readSync } from 'node:fs';

const held = new Set();

export function holdSync(name) {
  if (process.env.REDPEN_TEST_HOLD !== name || held.has(name)) return;
  held.add(name);
  console.error(`redpen: hold ${name}`);
  const data = Buffer.alloc(1);
  process.stdin._handle?.setBlocking?.(true);
  readSync(0, data, 0, 1, null);
}

export async function hold(name) {
  if (process.env.REDPEN_TEST_HOLD !== name) return;
  console.error(`redpen: hold ${name}`);
  await new Promise(resolve => {
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const finish = () => {
      process.stdin.off('data', finish);
      process.stdin.off('end', finish);
      for (const signal of signals) process.off(signal, finish);
      resolve();
    };
    process.stdin.once('data', finish);
    process.stdin.once('end', finish);
    for (const signal of signals) process.once(signal, finish);
    process.stdin.resume();
  });
  process.stdin.pause();
}
