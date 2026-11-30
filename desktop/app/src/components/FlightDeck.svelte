<script>
  // The live view of a running sync: speed over time, large files in flight, files as they
  // finish, and a summary (with the receipt's verification) when it's done.
  import { onMount } from 'svelte';
  import X from '@lucide/svelte/icons/x';
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import Activity from '@lucide/svelte/icons/activity';
  import Cloud from '@lucide/svelte/icons/cloud';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ProgressBar from './ProgressBar.svelte';
  import { app, ACTIVE, TERMINAL, collapseRuns, notVerified, uploadedOf } from '../lib/state.svelte.js';
  import { api, pollActivity } from '../lib/api.js';
  import { basename, bytes, count, duration, normalizeDestination } from '../lib/format.js';
  import { areaPath, averageRate, etaSeconds, newlyFinished, peakRate, phaseText } from '../lib/flightdeck.js';

  let { jobId } = $props();

  const TOOLS = { gcloud: 'gcloud storage rsync', jetstream: 'JetStream engine', gsutil: 'gsutil rsync', 'gcs-sdk': 'Cloud Storage API' };

  let box = $state();
  let busy = $state(false);
  let activity = $state(null);
  let stream = $state([]);
  let previousRecent = null;
  let streamId = 0;

  let job = $derived(app.jobs[jobId]);
  let running = $derived(job?.status === 'running');
  let finished = $derived(!!job && TERMINAL.has(job.status));
  let preset = $derived(app.presetForJob(job));
  let groupId = $derived(job?.filters?.group?.id || null);
  let groupJobs = $derived(groupId ? app.jobList.filter((j) => j.filters?.group?.id === groupId) : []);
  let run = $derived(groupId && groupJobs.length ? collapseRuns(groupJobs)[0] : job);
  let isEngine = $derived((activity?.tool || job?.upload_tool) === 'jetstream');
  let held = $derived(!!(activity?.paused || activity?.offline));

  let history = $derived.by(() => {
    void app.speedTick;
    return app.speedHistoryOf(jobId).slice();
  });
  let speedNow = $derived.by(() => {
    void app.speedTick;
    return held ? 0 : app.speedOf(jobId);
  });
  let peak = $derived(peakRate(history));
  let eta = $derived(etaSeconds(job, speedNow));
  let phase = $derived(running ? phaseText(activity) : job && !finished ? 'Waiting for its turn to start…' : '');

  let chartW = $state(600);
  const chartH = 190;
  const pad = { top: 12, right: 12, bottom: 22, left: 64 };
  let chart = $derived(areaPath(history, chartW, chartH, pad));
  let hover = $state(null);

  // Verification: the receipt the app makes on its own after a real sync of a synced folder.
  let wantsReceipt = $derived(!!preset && !job?.dry_run && preset.options?.receipts !== false && !job?.filters?.job_type);
  let verifying = $derived(preset ? app.verifying[preset.preset_id] : null);
  let sawVerify = $state(false);
  $effect(() => {
    if (verifying) sawVerify = true;
  });
  let receipt = $derived(sawVerify && !verifying && preset ? app.receipts[preset.preset_id] : null);

  let uploaded = $derived.by(() => {
    const jobs = groupJobs.length ? groupJobs : job ? [job] : [];
    return jobs.reduce((t, j) => ({ files: t.files + uploadedOf(j).files, bytes: t.bytes + uploadedOf(j).bytes }), { files: 0, bytes: 0 });
  });
  let average = $derived(job?.transfer_speed || averageRate(history));

  onMount(() => {
    const previous = document.activeElement;
    box?.focus();
    return () => previous?.focus?.();
  });

  $effect(() => {
    if (!job) close();
  });

  // A split upload: follow it to the next subfolder instead of ending here.
  $effect(() => {
    if (!finished || !groupId) return;
    const next = groupJobs.find((j) => j.job_id !== jobId && j.status === 'running') || groupJobs.findLast((j) => j.job_id !== jobId && ACTIVE.has(j.status));
    if (next) app.flightDeck = next.job_id;
  });

  $effect(() => {
    if (!running) return;
    return pollActivity(
      jobId,
      (data) => {
        const recent = data.recent || [];
        const fresh = previousRecent ? newlyFinished(previousRecent, recent) : recent.slice(0, 12);
        previousRecent = recent;
        if (fresh.length) stream = [...fresh.map((f) => ({ ...f, id: ++streamId })), ...stream].slice(0, 16);
        activity = data;
        app.tickSpeed(jobId, !!(data.paused || data.offline));
      },
      1000,
    );
  });

  function close() {
    app.flightDeck = null;
  }

  async function act(fn, success) {
    busy = true;
    try {
      await fn();
      if (success) app.toast(success, 'success', { timeout: 3000 });
    } catch (err) {
      app.toast(err.message, 'error', { timeout: 8000 });
    } finally {
      busy = false;
    }
  }

  function details() {
    app.openJob(jobId);
    close();
  }

  function openInCloud() {
    const [bucket, ...rest] = normalizeDestination(`${job.destination_bucket}/${job.destination_path || ''}`).split('/');
    const prefix = rest.filter(Boolean).join('/');
    app.openCloud(bucket, prefix ? `${prefix}/` : '');
    close();
  }

  function onChartMove(e) {
    if (history.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const t0 = history[0].at;
    const span = Math.max(1, history.at(-1).at - t0);
    const at = t0 + ((e.clientX - rect.left - pad.left) / Math.max(1, chartW - pad.left - pad.right)) * span;
    let best = history[0];
    for (const s of history) if (Math.abs(s.at - at) < Math.abs(best.at - at)) best = s;
    hover = { s: best, x: pad.left + ((best.at - t0) / span) * (chartW - pad.left - pad.right) };
  }

  const y = (v) => pad.top + (chartH - pad.top - pad.bottom) * (1 - v / chart.top);
  const ago = (ms) => {
    const s = Math.round((Date.now() - ms) / 1000);
    return s < 5 ? 'now' : `${duration(s)} ago`;
  };
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && close()} />

{#if job}
  <div class="deck" role="dialog" aria-modal="true" aria-labelledby="deck-title" tabindex="-1" bind:this={box}>
    <header>
      <div class="title">
        <span class="pulse" class:on={running && !held}><Activity size={20} /></span>
        <div class="min0">
          <h2 id="deck-title" class="truncate">{preset?.name || basename(job.source_path)}{#if job.dry_run}<span class="tag">Preview</span>{/if}</h2>
          <div class="sub mono truncate">{job.source_path} → gs://{job.destination_bucket}/{job.destination_path || ''}</div>
          <div class="sub">
            {TOOLS[job.upload_tool] || job.upload_tool}{#if activity?.concurrency} · up to {count(activity.concurrency)} files at once{/if}{#if groupId && run?.group} · subfolder {Math.min(run.group.done + 1, run.group.parts)} of {run.group.parts}{/if}
          </div>
        </div>
      </div>
      <div class="head-actions">
        {#if running && isEngine && !job.dry_run}
          {#if activity?.paused}
            <button class="btn" disabled={busy} onclick={() => act(async () => { await api.resumeJob(jobId); activity = { ...activity, paused: false }; })}><Play size={15} /> Resume</button>
          {:else}
            <button class="btn" disabled={busy} title="Stop sending for now; nothing is lost" onclick={() => act(async () => { await api.pauseJob(jobId); activity = { ...(activity || {}), paused: true }; })}><Pause size={15} /> Pause</button>
          {/if}
        {/if}
        {#if !finished}
          <button class="btn" disabled={busy} onclick={() => act(() => (groupId ? api.cancelGroup(groupId) : api.cancelJob(jobId)), 'Cancelled')}><Square size={14} /> Cancel</button>
        {/if}
        <button class="btn ghost" onclick={details}>Details</button>
        <button class="btn ghost icon" aria-label="Close live view" title="Close (Esc)" onclick={close}><X size={18} /></button>
      </div>
    </header>

    {#if finished}
      <section class="finish card" class:bad={job.status !== 'completed'}>
        {#if job.status === 'completed'}
          <div class="badge ok"><CircleCheck size={44} strokeWidth={1.6} /></div>
          <h3>{job.dry_run ? 'Preview finished' : uploaded.files ? 'Sync finished' : 'Already up to date'}</h3>
          <p class="lead">
            {#if job.dry_run}
              {count(job.total_files)} files checked · nothing was uploaded
            {:else if uploaded.files}
              {count(uploaded.files)} {uploaded.files === 1 ? 'file' : 'files'} · {bytes(uploaded.bytes)} uploaded{#if run?.duration_seconds} in {duration(run.duration_seconds)}{/if}
            {:else}
              Everything was already in the cloud
            {/if}
          </p>
          <dl class="facts">
            {#if average > 0}<div><dt>Average</dt><dd>{bytes(average)}/s</dd></div>{/if}
            {#if peak > 0}<div><dt>Peak</dt><dd>{bytes(peak)}/s</dd></div>{/if}
            <div><dt>Files in folder</dt><dd>{count(run?.total_files)}</dd></div>
            <div><dt>Size</dt><dd>{bytes(run?.total_size_bytes)}</dd></div>
          </dl>
          {#if wantsReceipt}
            <div class="verify" class:done={receipt && !notVerified(receipt.totals)} class:warn={receipt && notVerified(receipt.totals)}>
              {#if verifying}
                <ShieldCheck size={18} /> Checking every file against the cloud{verifying.total ? `: ${count(verifying.done)} of ${count(verifying.total)}` : '…'}
              {:else if receipt && notVerified(receipt.totals)}
                <TriangleAlert size={18} /> {count(notVerified(receipt.totals))} {notVerified(receipt.totals) === 1 ? "file couldn't" : "files couldn't"} be verified
              {:else if receipt}
                <ShieldCheck size={18} /> Every file verified by checksum ({count(receipt.totals?.verified || 0)})
              {:else}
                <ShieldCheck size={18} /> Verification starts in a moment…
              {/if}
            </div>
          {/if}
          <div class="finish-actions">
            {#if receipt && preset}<button class="btn primary" onclick={() => { app.openReceipt(preset, receipt.json); close(); }}><ShieldCheck size={15} /> View receipt</button>{/if}
            <button class="btn" onclick={openInCloud}><Cloud size={15} /> Open in Cloud storage</button>
            <button class="btn ghost" onclick={close}>Close</button>
          </div>
        {:else}
          <div class="badge fail"><TriangleAlert size={44} strokeWidth={1.6} /></div>
          <h3>{job.status === 'failed' ? 'Sync failed' : 'Sync cancelled'}</h3>
          <p class="lead">{job.error_message || run?.error_message || 'Everything uploaded so far is kept; run it again to continue.'}</p>
          <div class="finish-actions">
            <button class="btn primary" disabled={busy} onclick={() => act(async () => { await api.retryJob(jobId, false); close(); }, 'Started again')}><RefreshCw size={15} /> Run again</button>
            <button class="btn" onclick={details}>Details</button>
            <button class="btn ghost" onclick={close}>Close</button>
          </div>
        {/if}
      </section>
    {:else}
      {#if activity?.offline}
        <div class="banner warn" role="status"><TriangleAlert size={16} /> {phaseText(activity)}</div>
      {:else if activity?.paused}
        <div class="banner" role="status"><Pause size={16} /> Paused. Nothing is lost; Resume carries on where it stopped.</div>
      {/if}

      <section class="stats">
        <div class="stat big"><span class="value">{Math.floor(job.progress_percent || 0)}<small>%</small></span><span class="label">done</span></div>
        <div class="stat"><span class="value">{speedNow > 0 ? `${bytes(speedNow)}/s` : '—'}</span><span class="label">speed now</span></div>
        <div class="stat"><span class="value">{peak > 0 ? `${bytes(peak)}/s` : '—'}</span><span class="label">peak</span></div>
        <div class="stat"><span class="value">{eta != null && !held ? duration(eta) : '—'}</span><span class="label">left (about)</span></div>
        <div class="stat"><span class="value">{count(job.files_uploaded)}<small> / {count(job.total_files)}</small></span><span class="label">files</span></div>
        <div class="stat"><span class="value">{bytes(job.bytes_uploaded)}<small> / {bytes(job.total_size_bytes)}</small></span><span class="label">data</span></div>
      </section>
      <ProgressBar value={job.progress_percent || 0} indeterminate={!running} />
      {#if phase && !activity?.offline}<div class="phase">{phase}</div>{/if}

      <div class="grid">
        <div class="col">
          <section class="card panel">
            <div class="panel-head"><span class="label">Upload speed</span>{#if history.length}<span class="muted">since {ago(history[0].at)}</span>{/if}</div>
            <div class="chart" bind:clientWidth={chartW}>
              {#if history.length < 2}
                <div class="empty">The graph starts as soon as data is moving.</div>
              {:else}
                <svg width={chartW} height={chartH} role="img" aria-label="Upload speed over time" onmousemove={onChartMove} onmouseleave={() => (hover = null)}>
                  <defs>
                    <linearGradient id="deck-fill" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stop-color="var(--chart-1)" stop-opacity="0.35" />
                      <stop offset="100%" stop-color="var(--chart-1)" stop-opacity="0.02" />
                    </linearGradient>
                    <pattern id="deck-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                      <line x1="0" y1="0" x2="0" y2="6" stroke="var(--muted)" stroke-width="1.5" stroke-opacity="0.35" />
                    </pattern>
                  </defs>
                  {#each [0, chart.top / 2, chart.top] as t (t)}
                    <line x1={pad.left} x2={chartW - pad.right} y1={y(t)} y2={y(t)} class="grid-line" />
                    <text x={pad.left - 8} y={y(t)} class="tick" text-anchor="end" dominant-baseline="middle">{t ? `${bytes(t)}/s` : '0'}</text>
                  {/each}
                  {#each chart.holds as h, i (i)}
                    <rect x={h.x0} y={pad.top} width={Math.max(2, h.x1 - h.x0)} height={chartH - pad.top - pad.bottom} fill="url(#deck-hatch)" />
                  {/each}
                  <path d={chart.area} fill="url(#deck-fill)" />
                  <path d={chart.line} class="line" />
                  {#if hover}
                    <line x1={hover.x} x2={hover.x} y1={pad.top} y2={chartH - pad.bottom} class="cursor" />
                    <circle cx={hover.x} cy={y(Math.min(hover.s.rate || 0, chart.top))} r="4" class="dot" />
                  {/if}
                  <text x={pad.left} y={chartH - 4} class="tick">{ago(history[0].at)}</text>
                  <text x={chartW - pad.right} y={chartH - 4} class="tick" text-anchor="end">now</text>
                </svg>
                {#if hover}
                  <div class="tooltip" style:left={`${Math.min(Math.max(hover.x, 80), chartW - 80)}px`}>
                    <strong>{bytes(hover.s.rate || 0)}/s</strong>
                    <span class="muted">{ago(hover.s.at)}{hover.s.held ? ' · paused or offline' : ''}</span>
                  </div>
                {/if}
              {/if}
            </div>
          </section>

          {#if isEngine && activity?.in_flight?.length}
            <section class="card panel">
              <div class="panel-head"><span class="label">Large files in flight</span><span class="muted">{count(activity.in_flight.length)}</span></div>
              <ul class="lanes">
                {#each activity.in_flight.slice(0, 8) as f (f.path)}
                  <li class:retrying={f.retry}>
                    <div class="lane-top">
                      <span class="mono truncate start" title={f.path}><bdi>{f.path}</bdi></span>
                      <span class="muted nowrap">
                        {#if f.bytes}{bytes(f.bytes)}{/if}{#if f.parts}<span class="parts">{f.parts} parts</span>{/if}{#if f.seconds >= 2} · {duration(f.seconds)}{/if}
                      </span>
                    </div>
                    <div class="stripe" class:still={held || f.retry}></div>
                    {#if f.retry}<div class="retry">Retrying {f.retry.attempt} of {f.retry.max_attempts}{#if /stalled/.test(f.retry.error)} · connection stalled{/if}</div>{/if}
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
        </div>

        <section class="card panel stream-panel" aria-live="polite">
          <div class="panel-head">
            <span class="label">Finished</span>
            {#if activity}<span class="muted">{count(activity.files_done)} this run{#if activity.failed} · <span class="fail-text">{count(activity.failed)} failed</span>{/if}</span>{/if}
          </div>
          {#if stream.length}
            <ul class="stream">
              {#each stream as f (f.id)}
                <li class:failed={f.error}>
                  {#if f.error}<TriangleAlert size={14} />{:else}<CircleCheck size={14} />{/if}
                  <span class="mono truncate start" title={f.error ? `${f.path}: ${f.error}` : f.path}><bdi>{f.path}</bdi></span>
                  <span class="muted nowrap">{f.error ? 'failed' : f.bytes ? bytes(f.bytes) : ''}</span>
                </li>
              {/each}
            </ul>
          {:else}
            <div class="empty">Files show up here as they reach the cloud.</div>
          {/if}
        </section>
      </div>
    {/if}
  </div>
{/if}

<style>
  .deck {
    position: fixed;
    inset: 0;
    z-index: 55;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 18px 24px 22px;
    overflow-y: auto;
    outline: none;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
  }
  .title {
    display: flex;
    gap: 12px;
    min-width: 0;
  }
  .min0 {
    min-width: 0;
  }
  h2 {
    font-size: 20px;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .tag {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .sub {
    color: var(--muted);
    font-size: 12.5px;
  }
  .head-actions {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }
  .pulse {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    flex: none;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text-2);
  }
  .banner.warn {
    background: var(--warning-soft);
    color: var(--warning);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 12px;
  }
  .stat {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .value {
    font-size: 20px;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stat.big .value {
    font-size: 34px;
    line-height: 1.05;
    color: var(--accent);
  }
  .value small {
    font-size: 0.6em;
    font-weight: 500;
    color: var(--muted);
  }
  .label {
    font-size: 11.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    font-weight: 600;
  }
  .phase {
    font-size: 13px;
    color: var(--text-2);
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(280px, 1fr);
    gap: 14px;
    min-height: 0;
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .panel {
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .panel-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    font-size: 12.5px;
  }
  .muted {
    color: var(--muted);
    font-size: 12.5px;
  }
  .nowrap {
    white-space: nowrap;
  }
  .empty {
    color: var(--muted);
    font-size: 13px;
    padding: 24px 0;
    text-align: center;
  }
  .chart {
    position: relative;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .grid-line {
    stroke: var(--chart-grid);
  }
  .tick {
    fill: var(--muted);
    font-size: 11px;
  }
  .line {
    fill: none;
    stroke: var(--chart-1);
    stroke-width: 2;
    stroke-linejoin: round;
  }
  .cursor {
    stroke: var(--border-strong);
    stroke-dasharray: 3 3;
  }
  .dot {
    fill: var(--surface);
    stroke: var(--chart-1);
    stroke-width: 2;
  }
  .tooltip {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    padding: 6px 10px;
    border-radius: 8px;
    background: var(--surface);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-lg);
    display: flex;
    flex-direction: column;
    pointer-events: none;
    font-size: 12.5px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .lanes {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .lane-top {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    font-size: 12.5px;
  }
  .parts {
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
    font-size: 11px;
  }
  .stripe {
    margin-top: 5px;
    height: 6px;
    border-radius: 999px;
    background: repeating-linear-gradient(-45deg, var(--chart-1) 0 8px, color-mix(in srgb, var(--chart-1) 55%, transparent) 8px 16px);
    background-size: 23px 100%;
  }
  .stripe.still {
    background: var(--surface-2);
  }
  .retrying .stripe {
    background: var(--warning-soft);
  }
  .retry {
    font-size: 12px;
    color: var(--warning);
    margin-top: 3px;
  }
  .stream-panel {
    min-height: 0;
  }
  .stream {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .stream li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    padding: 5px 6px;
    border-radius: 6px;
    font-size: 12.5px;
    color: var(--success);
  }
  .stream li > span {
    color: var(--text-2);
  }
  .stream li > .muted {
    color: var(--muted);
  }
  .stream li.failed,
  .fail-text {
    color: var(--chart-fail);
  }
  .truncate {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .start {
    direction: rtl;
    text-align: left;
  }
  .finish {
    align-self: center;
    width: min(620px, 100%);
    margin-top: 4vh;
    padding: 28px 28px 22px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 10px;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 76px;
    height: 76px;
    border-radius: 50%;
  }
  .badge.ok {
    background: var(--success-soft);
    color: var(--success);
  }
  .badge.fail {
    background: var(--danger-soft);
    color: var(--danger);
  }
  h3 {
    font-size: 22px;
    margin: 4px 0 0;
  }
  .lead {
    margin: 0;
    color: var(--text-2);
    font-size: 14.5px;
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px 28px;
    margin: 8px 0 0;
  }
  .facts div {
    display: flex;
    flex-direction: column;
  }
  .facts dt {
    font-size: 11.5px;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .facts dd {
    margin: 0;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .verify {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
    padding: 8px 14px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text-2);
    font-size: 13px;
  }
  .verify.done {
    background: var(--success-soft);
    color: var(--success);
  }
  .verify.warn {
    background: var(--warning-soft);
    color: var(--warning);
  }
  .finish-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 12px;
  }
  @media (max-width: 1100px) {
    .stats {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .deck {
      animation: deck-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .pulse.on {
      animation: pulse 1.8s ease-out infinite;
    }
    .stripe:not(.still) {
      animation: stripe 0.9s linear infinite;
    }
    .stream li {
      animation: enter 0.35s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .badge {
      animation: pop 0.45s cubic-bezier(0.2, 1.4, 0.4, 1);
    }
  }
  @keyframes deck-in {
    from {
      opacity: 0;
      transform: scale(0.99);
    }
  }
  @keyframes pulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 45%, transparent);
    }
    100% {
      box-shadow: 0 0 0 12px transparent;
    }
  }
  @keyframes stripe {
    to {
      background-position: 23px 0;
    }
  }
  @keyframes enter {
    from {
      opacity: 0;
      transform: translateY(-6px);
      background: var(--success-soft);
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.6);
    }
  }
</style>
