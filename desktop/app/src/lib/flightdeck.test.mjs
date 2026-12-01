// npm run test:ui
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaPath, averageRate, donutArc, etaSeconds, eventMarkers, newlyFinished, niceCeil, overallProgress, peakRate, phaseText, pushSample, seriesPath, summaryText, topShares } from './flightdeck.js';
import { reportHtml } from './report.js';

test('files/s line and event markers share the time axis', () => {
  const pad = { top: 0, right: 0, bottom: 0, left: 0 };
  const h = [{ at: 1000, fileRate: 0 }, { at: 3000, fileRate: 4 }, { at: 5000, fileRate: 2 }];
  const files = seriesPath(h, 'fileRate', 100, 50, pad);
  assert.equal(files.top, 5);
  assert.ok(files.line.startsWith('M0.0,50.0 L50.0,10.0'));
  const events = [{ at: 0.5, kind: 'offline' }, { at: 2, kind: 'offline' }, { at: 4, kind: 'retry', detail: 'a.jpg' }, { at: 9, kind: 'online' }];
  const marks = eventMarkers(events, h, 100, pad);
  assert.deepEqual(marks.map((m) => [m.kind, m.x]), [['offline', 25], ['retry', 75]]);
  assert.equal(marks[1].label, 'Retrying');
});

test('donut shares: biggest five and other', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key, i) => ({ key, files: 1, bytes: 70 - i * 10 }));
  const top = topShares(items, 6);
  assert.deepEqual(top.map((i) => i.key), ['a', 'b', 'c', 'd', 'e', 'other']);
  assert.equal(top.at(-1).bytes, 20 + 10);
  assert.ok(Math.abs(top.reduce((n, i) => n + i.share, 0) - 1) < 1e-9);
  // No byte counts (gcloud): shares by file count.
  assert.deepEqual(topShares([{ key: 'jpg', files: 3, bytes: 0 }, { key: 'csv', files: 1, bytes: 0 }]).map((i) => i.share), [0.75, 0.25]);
  assert.match(donutArc(0, 0.25, 50, 30), /^M0\.00,-50\.00 A50,50 0 0 1 50\.00,0\.00/);
  assert.match(donutArc(0, 1, 50, 30), / A50,50 0 1 1 /);
});

test('copyable summary', () => {
  assert.equal(
    summaryText({ name: 'Kona', files: 12480, size: 84.2 * 1024 ** 3, seconds: 4320, average: 19.5 * 1024 ** 2, verified: 12480 }),
    'Kona: uploaded 12,480 files · 84.2 GB in 1h 12m · avg 19.5 MB/s · all 12,480 files verified',
  );
  assert.equal(summaryText({ name: 'Kona', files: 0 }), 'Kona: already up to date');
  assert.match(summaryText({ name: 'K', files: 3, size: 10, problems: 2, verified: 1 }), /2 not verified$/);
});

test('report escapes names and paths', () => {
  const html = reportHtml({
    name: '<script>x</script>',
    job: { source_path: 'C:/a&b', destination_bucket: 'b', status: 'completed', upload_tool: 'jetstream' },
    uploaded: { files: 1, bytes: 5 },
    average: 0,
    peak: 0,
    history: [],
    activity: { by_type: [{ key: '"jpg"', files: 1, bytes: 5 }], failures: [{ path: '<img>', error: 'e' }] },
    receipt: null,
  });
  assert.ok(!html.includes('<script>x') && html.includes('&lt;script&gt;x'));
  assert.ok(html.includes('C:/a&amp;b') && html.includes('&quot;jpg&quot;') && html.includes('&lt;img&gt;'));
  assert.ok(!/<script/i.test(html));
});

test('taskbar progress across running jobs', () => {
  assert.equal(overallProgress([]), null);
  assert.equal(overallProgress([{ status: 'completed', total_size_bytes: 10, bytes_uploaded: 10 }]), null);
  const jobs = [
    { status: 'running', total_size_bytes: 100, bytes_uploaded: 50 },
    { status: 'running', total_size_bytes: 300, bytes_uploaded: 400 },
    { status: 'queued', total_size_bytes: 1000, bytes_uploaded: 0 },
  ];
  assert.equal(overallProgress(jobs), 88);
  assert.equal(overallProgress([{ status: 'running', total_size_bytes: 0, progress_percent: 33.6 }]), 34);
});

test('speed history keeps the newest samples', () => {
  const h = [];
  for (let i = 0; i < 5; i++) pushSample(h, { at: i, bytes: i, rate: i }, 3);
  assert.deepEqual(h.map((s) => s.at), [2, 3, 4]);
});

test('ETA, peak and average', () => {
  assert.equal(etaSeconds({ total_size_bytes: 1000, bytes_uploaded: 400 }, 100), 6);
  assert.equal(etaSeconds({ total_size_bytes: 1000, bytes_uploaded: 1000 }, 100), null);
  assert.equal(etaSeconds({ total_size_bytes: 1000, bytes_uploaded: 0 }, 0), null);
  const h = [{ at: 0, bytes: 0, rate: 5 }, { at: 2000, bytes: 300, rate: 200 }, { at: 4000, bytes: 400, rate: 50 }];
  assert.equal(peakRate(h), 200);
  assert.equal(averageRate(h), 100);
  assert.equal(averageRate([]), 0);
});

test('chart axis and paths', () => {
  assert.equal(niceCeil(0), 1);
  assert.equal(niceCeil(3.2e6), 5e6);
  assert.equal(niceCeil(1e6), 1e6);
  assert.equal(niceCeil(1.1e6), 2e6);
  const pad = { top: 0, right: 0, bottom: 0, left: 0 };
  assert.equal(areaPath([{ at: 0, rate: 1 }], 100, 50, pad).line, '');
  const h = [{ at: 0, rate: 0 }, { at: 1000, rate: 10, held: true }, { at: 2000, rate: 10, held: true }, { at: 3000, rate: 5 }, { at: 4000, rate: 10, held: true }];
  const p = areaPath(h, 100, 50, pad);
  assert.equal(p.top, 10);
  assert.ok(p.line.startsWith('M0.0,50.0 L25.0,0.0'));
  assert.ok(p.area.endsWith('L100.0,50.0 L0.0,50.0 Z'));
  assert.deepEqual(p.holds, [{ x0: 25, x1: 75 }, { x0: 100, x1: 100 }]);
});

test('newly finished files between polls', () => {
  const a = { path: 'a.jpg', at: 1 };
  const b = { path: 'b.jpg', at: 2 };
  const again = { path: 'a.jpg', at: 3 };
  assert.deepEqual(newlyFinished(null, [a]), []);
  assert.deepEqual(newlyFinished([a], [b, a]), [b]);
  assert.deepEqual(newlyFinished([b, a], [again, b, a]), [again]);
});

test('phase text', () => {
  assert.equal(phaseText(null), '');
  assert.match(phaseText({ offline: true, offline_seconds: 30 }), /^Waiting for the internet connection/);
  assert.equal(phaseText({ phase: 'scanning' }), 'Looking through the folder…');
  assert.match(phaseText({ phase: 'listing', checking: { listed_objects: 1200 } }), /objects listed/);
  assert.match(phaseText({ phase: 'uploading', checking: { files_total: 10, hashed_files: 4 } }), /Reading files to check them/);
  assert.equal(phaseText({ phase: 'uploading', checking: { files_total: 10, hashed_files: 10 } }), '');
});
