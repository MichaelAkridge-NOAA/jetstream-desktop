// npm run test:ui
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaPath, averageRate, etaSeconds, newlyFinished, niceCeil, overallProgress, peakRate, phaseText, pushSample } from './flightdeck.js';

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
