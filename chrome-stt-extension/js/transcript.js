/** Pure transcript formatting and download file name. */

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** `[hh:mm:ss]`, truncating (not rounding) to whole seconds. */
export function formatTimestamp(ms) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `[${pad(h)}:${pad(m)}:${pad(s)}]`;
}

export function formatLine(entry) {
  return `${formatTimestamp(entry.startMs)} ${entry.text}`;
}

/** One line per utterance, in start order. */
export function formatTranscript(entries) {
  return entries.map(formatLine).join('\n');
}

/** Text file body: lines joined with LF plus a trailing newline. */
export function formatDownloadText(entries) {
  return entries.length === 0 ? '' : `${formatTranscript(entries)}\n`;
}

/** 文字起こし_YYYYMMDD_HHMM.txt (local time) */
export function downloadFileName(date = new Date()) {
  const ymd = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  const hm = `${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `文字起こし_${ymd}_${hm}.txt`;
}
