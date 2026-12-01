// A finished sync's report: one self-contained HTML page (no scripts, no outside files).

import { bytes, count, duration } from './format.js';
import { areaPath, eventMarkers, topShares } from './flightdeck.js';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const COLORS = ['#0b63c5', '#0f7b55', '#a35a00', '#7a3fb8', '#c0262d', '#6b7889'];

function speedChart(history, events) {
  const w = 720;
  const h = 200;
  const pad = { top: 12, right: 12, bottom: 22, left: 72 };
  if (history.length < 2) return '<p class="muted">No speed samples were recorded (the Live view wasn\'t open while it ran).</p>';
  const chart = areaPath(history, w, h, pad);
  const y = (v) => pad.top + (h - pad.top - pad.bottom) * (1 - v / chart.top);
  const grid = [0, chart.top / 2, chart.top]
    .map((t) => `<line x1="${pad.left}" x2="${w - pad.right}" y1="${y(t)}" y2="${y(t)}" stroke="#e8ecf1"/><text x="${pad.left - 8}" y="${y(t)}" text-anchor="end" dominant-baseline="middle">${t ? esc(`${bytes(t)}/s`) : '0'}</text>`)
    .join('');
  const holds = chart.holds.map((o) => `<rect x="${o.x0}" y="${pad.top}" width="${Math.max(2, o.x1 - o.x0)}" height="${h - pad.top - pad.bottom}" fill="#6b788922"/>`).join('');
  const marks = eventMarkers(events, history, w, pad)
    .filter((m) => m.kind !== 'retry')
    .map((m) => `<line x1="${m.x}" x2="${m.x}" y1="${pad.top}" y2="${h - pad.bottom}" stroke="#a35a00" stroke-dasharray="3 3"><title>${esc(m.label)}</title></line>`)
    .join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Upload speed over time">${grid}${holds}<path d="${chart.area}" fill="#0b63c522"/><path d="${chart.line}" fill="none" stroke="#0b63c5" stroke-width="2"/>${marks}</svg>`;
}

function shareTable(title, items) {
  const rows = topShares(items, 8);
  if (!rows.length) return '';
  const body = rows
    .map((r, i) => `<tr><td><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(r.key)}</td><td>${count(r.files)}</td><td>${bytes(r.bytes)}</td><td><span class="bar"><b style="width:${(r.share * 100).toFixed(1)}%;background:${COLORS[i % COLORS.length]}"></b></span></td></tr>`)
    .join('');
  return `<section><h2>${esc(title)}</h2><table><thead><tr><th></th><th>Files</th><th>Size</th><th></th></tr></thead><tbody>${body}</tbody></table></section>`;
}

/**
 * @param {object} r name, job, run (combined job for split uploads), uploaded { files, bytes },
 *   average, peak (bytes/s), history (speed samples), activity (last snapshot), receipt (or null),
 *   verifying (bool), account
 */
export function reportHtml(r) {
  const job = r.job;
  const run = r.run || job;
  const a = r.activity || {};
  const dest = `gs://${job.destination_bucket}/${job.destination_path || ''}`;
  const t = r.receipt?.totals || {};
  const problems = (t.mismatch || 0) + (t.missing_in_cloud || 0) + (t.unreadable || 0) + (t.online_only || 0);
  const verification = r.receipt
    ? problems
      ? `<p class="warn">${count(problems)} of ${count(t.local_files)} files couldn't be verified against the cloud. See the receipt for details.</p>`
      : `<p class="ok">Every file verified by checksum against the cloud (${count(t.verified)} files).</p>`
    : '<p class="muted">No verification receipt for this sync.</p>';
  const status = job.dry_run ? 'Preview (nothing uploaded)' : { completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' }[job.status] || job.status;
  const facts = [
    ['Status', status],
    ['From', job.source_path],
    ['To', dest],
    ['Started', run.started_at ? new Date(run.started_at).toLocaleString() : '—'],
    ['Finished', run.completed_at ? new Date(run.completed_at).toLocaleString() : '—'],
    ['Duration', run.duration_seconds ? duration(run.duration_seconds) : '—'],
    ['Uploaded', `${count(r.uploaded.files)} files · ${bytes(r.uploaded.bytes)}`],
    ['In the folder', `${count(run.total_files)} files · ${bytes(run.total_size_bytes)}`],
    ['Average speed', r.average > 0 ? `${bytes(r.average)}/s` : '—'],
    ['Peak speed', r.peak > 0 ? `${bytes(r.peak)}/s` : '—'],
    ['Tool', job.upload_tool || '—'],
  ];
  if (r.account) facts.push(['Account', r.account]);
  const offline = (a.events || []).filter((e) => e.kind === 'offline').length;
  const retries = (a.events || []).filter((e) => e.kind === 'retry').length;
  if (offline || retries) facts.push(['Interruptions', `${offline} dropped connection(s), ${retries} retried request(s)`]);
  const largest = (a.largest || []).map((f) => `<tr><td class="mono">${esc(f.path)}</td><td>${bytes(f.bytes)}</td></tr>`).join('');
  const failures = (a.failures || []).map((f) => `<tr><td class="mono">${esc(f.path)}</td><td>${esc(f.error)}</td></tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(r.name)} · JetStream sync report</title>
<style>
body{font-family:-apple-system,'Segoe UI',system-ui,sans-serif;color:#0f1b2a;max-width:820px;margin:32px auto;padding:0 20px;line-height:1.45}
h1{font-size:24px;margin:0}h2{font-size:15px;margin:24px 0 8px;text-transform:uppercase;letter-spacing:.04em;color:#3d4b5c}
.sub,.muted{color:#6b7889}.mono{font-family:ui-monospace,Consolas,monospace;font-size:12px;word-break:break-all}
dl{display:grid;grid-template-columns:160px 1fr;gap:4px 16px;margin:16px 0}dt{color:#6b7889}dd{margin:0}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:4px 6px;border-bottom:1px solid #e8ecf1;text-align:left}
th{color:#6b7889;font-weight:600}td i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}
.bar{display:block;background:#f0f3f7;border-radius:4px;height:8px;width:160px}.bar b{display:block;height:8px;border-radius:4px}
.ok{color:#0f7b55;font-weight:600}.warn{color:#a35a00;font-weight:600}svg text{fill:#6b7889;font-size:11px}
footer{margin-top:32px;color:#6b7889;font-size:12px}@media print{body{margin:0}}
</style></head><body>
<h1>${esc(r.name)}</h1>
<p class="sub">JetStream sync report · ${esc(new Date().toLocaleString())}</p>
<dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd${k === 'From' || k === 'To' ? ' class="mono"' : ''}>${esc(v)}</dd>`).join('')}</dl>
<h2>Verification</h2>${verification}
<h2>Upload speed</h2>${speedChart(r.history || [], a.events)}
${shareTable('By file type', a.by_type)}
${shareTable('By size', a.by_size)}
${shareTable('By folder', a.by_folder)}
${largest ? `<section><h2>Largest files</h2><table><tbody>${largest}</tbody></table></section>` : ''}
${failures ? `<section><h2>Failed files</h2><table><tbody>${failures}</tbody></table></section>` : ''}
<footer>Made by JetStream ${esc(r.version || '')}. Breakdowns cover files uploaded in this run; files already in the cloud were skipped and aren't counted.</footer>
</body></html>`;
}
