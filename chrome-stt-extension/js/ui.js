/** Pure helpers for the recorder-style UI. */

const pad = (n) => String(n).padStart(2, '0');

/** Big timer / row time: `hh:mm:ss`, truncating to whole seconds (no brackets). */
export function formatClock(ms) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${pad(h)}:${pad(m)}:${pad(total % 60)}`;
}

/** True when the list is scrolled to (near) the bottom, so auto-scroll may follow new rows. */
export function isNearBottom({ scrollHeight, scrollTop, clientHeight }, threshold = 40) {
  return scrollHeight - scrollTop - clientHeight < threshold;
}

/** Root-mean-square level (0..1) of byte time-domain data (128 = silence). */
export function rmsLevel(bytes) {
  if (!bytes || bytes.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const v = (bytes[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / bytes.length));
}

/** Map an RMS level to a bar fill 0..1 (speech sits low, so boost and clamp). */
export function meterFill(level) {
  return Math.min(1, Math.max(0, level) * 3);
}

/** Smooth the meter: rise fast, fall slowly. */
export function smoothLevel(prev, next, fall = 0.85) {
  return next >= prev ? next : prev * fall + next * (1 - fall);
}

/** Raw error as `name: message` for the small detail line; '' when there is nothing to show. */
export function formatErrorDetail(err) {
  if (!err) return '';
  if (typeof err === 'string') return err;
  const name = err.name || 'Error';
  const message = err.message ? String(err.message) : '';
  return message ? `${name}: ${message}` : name;
}
