// The live view of a running sync: speed history, ETA, the chart's paths and finished files.

import { bytes, count, duration } from './format.js';

/** Append a speed sample ({ at ms, bytes, rate, held? }) keeping at most `max`; returns the array. */
export function pushSample(history, sample, max = 600) {
  history.push(sample);
  if (history.length > max) history.splice(0, history.length - max);
  return history;
}

/** Seconds left at `rate` bytes/s, or null when it can't be told. */
export function etaSeconds(job, rate) {
  const left = (Number(job?.total_size_bytes) || 0) - (Number(job?.bytes_uploaded) || 0);
  if (!(rate > 0) || !(left > 0)) return null;
  return Math.round(left / rate);
}

export function peakRate(history) {
  return history.reduce((max, s) => Math.max(max, s.rate || 0), 0);
}

/** Average bytes/s over the samples (from first to last byte count). */
export function averageRate(history) {
  if (history.length < 2) return history[0]?.rate || 0;
  const first = history[0];
  const last = history[history.length - 1];
  const seconds = (last.at - first.at) / 1000;
  return seconds > 0 ? Math.max(0, (last.bytes - first.bytes) / seconds) : 0;
}

/** A round axis top at or above `max` (1, 2 or 5 times a power of ten). */
export function niceCeil(max) {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= max);
}

/**
 * SVG paths for the speed chart: { line, area, top, holds } in a width x height box with
 * padding { top, right, bottom, left }. `holds` are x ranges ({ x0, x1 }) where it was
 * paused or offline. The x axis spans the samples' time range.
 */
export function areaPath(history, width, height, pad) {
  const plotW = Math.max(1, width - pad.left - pad.right);
  const plotH = Math.max(1, height - pad.top - pad.bottom);
  const top = niceCeil(peakRate(history));
  const empty = { line: '', area: '', top, holds: [] };
  if (history.length < 2) return empty;
  const t0 = history[0].at;
  const span = Math.max(1, history[history.length - 1].at - t0);
  const x = (s) => pad.left + ((s.at - t0) / span) * plotW;
  const y = (s) => pad.top + plotH - (Math.min(s.rate || 0, top) / top) * plotH;
  const points = history.map((s) => `${x(s).toFixed(1)},${y(s).toFixed(1)}`);
  const line = `M${points.join(' L')}`;
  const base = (pad.top + plotH).toFixed(1);
  const area = `${line} L${x(history[history.length - 1]).toFixed(1)},${base} L${x(history[0]).toFixed(1)},${base} Z`;
  const holds = [];
  let open = null;
  for (const s of history) {
    if (s.held && open === null) open = x(s);
    else if (!s.held && open !== null) {
      holds.push({ x0: open, x1: x(s) });
      open = null;
    }
  }
  if (open !== null) holds.push({ x0: open, x1: x(history[history.length - 1]) });
  return { line, area, top, holds };
}

/** A second line over the same time axis: `key` (e.g. fileRate) against its own round top. */
export function seriesPath(history, key, width, height, pad) {
  const top = niceCeil(history.reduce((max, s) => Math.max(max, s[key] || 0), 0));
  if (history.length < 2) return { line: '', top };
  const plotW = Math.max(1, width - pad.left - pad.right);
  const plotH = Math.max(1, height - pad.top - pad.bottom);
  const t0 = history[0].at;
  const span = Math.max(1, history[history.length - 1].at - t0);
  const points = history.map((s) => `${(pad.left + ((s.at - t0) / span) * plotW).toFixed(1)},${(pad.top + plotH - (Math.min(s[key] || 0, top) / top) * plotH).toFixed(1)}`);
  return { line: `M${points.join(' L')}`, top };
}

const EVENT_LABELS = { offline: 'Connection dropped', online: 'Connection back', retry: 'Retrying', paused: 'Paused', resumed: 'Resumed' };

/** Timeline events (server `at` in seconds) placed on the chart's x axis; outside the samples' time range they're left out. */
export function eventMarkers(events, history, width, pad) {
  if (!events?.length || history.length < 2) return [];
  const t0 = history[0].at;
  const t1 = history[history.length - 1].at;
  const plotW = Math.max(1, width - pad.left - pad.right);
  return events
    .map((e) => ({ ...e, ms: e.at * 1000 }))
    .filter((e) => e.ms >= t0 && e.ms <= t1)
    .map((e) => ({ kind: e.kind, label: EVENT_LABELS[e.kind] || e.kind, detail: e.detail || '', x: pad.left + ((e.ms - t0) / Math.max(1, t1 - t0)) * plotW }));
}

/** The biggest `max - 1` entries and the rest summed as "other", each with its share of bytes (0–1). */
export function topShares(items, max = 6) {
  const list = (items || []).filter((i) => i.files || i.bytes);
  const kept = list.length > max ? list.filter((i) => i.key !== 'other').slice(0, max - 1) : list.slice();
  const rest = list.filter((i) => !kept.includes(i));
  if (rest.length) kept.push({ key: 'other', files: rest.reduce((n, i) => n + i.files, 0), bytes: rest.reduce((n, i) => n + i.bytes, 0) });
  const total = kept.reduce((n, i) => n + i.bytes, 0);
  const totalFiles = kept.reduce((n, i) => n + i.files, 0);
  // Without byte counts (gcloud), shares follow file counts.
  return kept.map((i) => ({ ...i, share: total ? i.bytes / total : totalFiles ? i.files / totalFiles : 0 }));
}

/** SVG path of a donut slice from `start` to `end` (fractions of a turn), centred on 0,0. */
export function donutArc(start, end, r, inner) {
  if (end - start >= 0.9999) end = start + 0.9999;
  const point = (f, radius) => {
    const a = f * 2 * Math.PI - Math.PI / 2;
    return `${(Math.cos(a) * radius).toFixed(2)},${(Math.sin(a) * radius).toFixed(2)}`;
  };
  const large = end - start > 0.5 ? 1 : 0;
  return `M${point(start, r)} A${r},${r} 0 ${large} 1 ${point(end, r)} L${point(end, inner)} A${inner},${inner} 0 ${large} 0 ${point(start, inner)} Z`;
}

/** One line for an email or ticket: "Kona survey: uploaded 12,480 files · 84.2 GB in 1h 12m · avg 19.5 MB/s · all files verified". */
export function summaryText({ name, files, size, seconds, average, verified, problems, dryRun }) {
  const parts = [dryRun ? `${name}: preview of ${count(files)} files` : files ? `${name}: uploaded ${count(files)} ${files === 1 ? 'file' : 'files'} · ${bytes(size)}${seconds ? ` in ${duration(seconds)}` : ''}` : `${name}: already up to date`];
  if (average > 0 && files) parts.push(`avg ${bytes(average)}/s`);
  if (problems) parts.push(`${count(problems)} not verified`);
  else if (verified) parts.push(`all ${count(verified)} files verified`);
  return parts.join(' · ');
}

/** Finished files in `recent` that weren't in the previous poll (newest first). */
export function newlyFinished(previous, recent) {
  const key = (f) => `${f.path}\u0000${f.at}`;
  if (!previous) return [];
  const seen = new Set(previous.map(key));
  return recent.filter((f) => !seen.has(key(f)));
}

/** Percent done (0–100, whole) across running jobs, by bytes; null when nothing runs. */
export function overallProgress(jobs) {
  const running = jobs.filter((j) => j.status === 'running');
  if (!running.length) return null;
  const total = running.reduce((n, j) => n + (Number(j.total_size_bytes) || 0), 0);
  const done = running.reduce((n, j) => n + Math.min(Number(j.bytes_uploaded) || 0, Number(j.total_size_bytes) || 0), 0);
  const pct = total > 0 ? (done / total) * 100 : running.reduce((n, j) => n + (Number(j.progress_percent) || 0), 0) / running.length;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/** What the engine is doing, for the parts of a sync that aren't uploading yet. */
export function phaseText(activity) {
  const c = activity?.checking || {};
  if (activity?.offline) return `Waiting for the internet connection (${duration(activity.offline_seconds || 0)} so far). Uploads continue on their own when it's back; nothing is lost.`;
  if (activity?.phase === 'counting') return `Counting files: ${count(c.counted_files || 0)} found so far (${bytes(c.counted_bytes || 0)})…`;
  if (activity?.phase === 'scanning') return 'Looking through the folder…';
  if (activity?.phase === 'listing') return `Checking what's already in the cloud${c.listed_objects ? `: ${count(c.listed_objects)} objects listed` : ''}…`;
  if (activity?.phase === 'uploading' && c.files_total && c.hashed_files < c.files_total) {
    return `Reading files to check them: ${count(c.hashed_files)} of ${count(c.files_total)}`;
  }
  return '';
}
