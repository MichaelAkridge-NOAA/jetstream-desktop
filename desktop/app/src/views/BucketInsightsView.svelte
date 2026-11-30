<script>
  import CloudCog from '@lucide/svelte/icons/cloud-cog';
  import Cloud from '@lucide/svelte/icons/cloud';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Square from '@lucide/svelte/icons/square';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Snowflake from '@lucide/svelte/icons/snowflake';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import History from '@lucide/svelte/icons/history';
  import X from '@lucide/svelte/icons/x';
  import Folder from '@lucide/svelte/icons/folder';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import BarList from '../components/BarList.svelte';
  import { app } from '../lib/state.svelte.js';
  import { bytes, count, duration, relativeTime } from '../lib/format.js';
  import { bucketAccess, cancelBucketScan, isDesktop, listFolder, startBucketScan } from '../lib/platform.js';

  const SAVED_KEY = 'jetstream.bucketScans';
  const MAX_SAVED = 20;

  let location = $state('');
  let finished = $state(null);
  let partial = $state(null);
  let settings = $state(null);
  let scanning = $state(false);
  let live = $state({ objects: 0, bytes: 0 });
  let scanId = $state(null);
  let error = $state('');
  let target = $state(null);
  let startedAt = 0;
  let elapsed = $state(0);
  /** When the report showing was made, if it was opened from past scans. */
  let savedAt = $state(null);
  let saved = $state(loadSaved());

  let report = $derived(finished ?? (scanning ? partial : null));

  const gs = (bucket, prefix = '') => `gs://${bucket}/${prefix}`;
  const parentOf = (path) => path.replace(/[^/]*\/?$/, '');
  const fromSecs = (s) => (s ? relativeTime(new Date(s * 1000).toISOString()) : '—');
  const days = (s) => Math.round(s / 86_400);
  let shortcuts = $derived(app.prefs.recent_buckets?.length ? app.prefs.recent_buckets : []);
  let shareOf = (b) => (report?.bytes ? `${Math.round((b / report.bytes) * 100)}%` : '');

  function loadSaved() {
    try {
      return JSON.parse(localStorage.getItem(SAVED_KEY) || '[]') || [];
    } catch {
      return [];
    }
  }
  function persist(list) {
    saved = list;
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(list));
    } catch {
      // Storage full: keep the list for this session only.
    }
  }
  const sameLocation = (a, b) => a.bucket === b.bucket && a.prefix === b.prefix;
  function rememberScan(r) {
    const entry = { bucket: r.bucket, prefix: r.prefix, at: new Date().toISOString(), report: r };
    persist([entry, ...saved.filter((s) => !sameLocation(s, r))].slice(0, MAX_SAVED));
  }
  function forget(entry) {
    persist(saved.filter((s) => !sameLocation(s, entry)));
  }

  function loadSettings(bucket) {
    if (settings?.name === bucket) return;
    settings = null;
    bucketAccess(bucket).then((s) => (settings = s)).catch(() => {});
  }

  function openSaved(entry) {
    if (scanning) return;
    location = gs(entry.bucket, entry.prefix);
    target = { bucket: entry.bucket, prefix: entry.prefix };
    loadSettings(entry.bucket);
    error = '';
    finished = entry.report;
    savedAt = entry.at;
  }

  $effect(() => {
    if (app.bucketScanRequest) {
      const { bucket, prefix } = app.bucketScanRequest;
      app.bucketScanRequest = null;
      const p = prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix;
      const known = saved.find((s) => sameLocation(s, { bucket, prefix: p }));
      if (known) openSaved(known);
      else scan(bucket, p);
    }
  });

  function parseLocation() {
    const clean = location.trim().replace(/^gs:\/\//, '').replace(/^\/+/, '');
    const [bucket, ...rest] = clean.split('/');
    return { bucket, prefix: rest.join('/') };
  }

  function submit() {
    const { bucket, prefix } = parseLocation();
    if (bucket) scan(bucket, prefix);
  }

  /** Folder picker: { bucket, prefix, folders, token, loading, error } or null. */
  let browsing = $state(null);
  let crumbs = $derived(
    browsing ? browsing.prefix.split('/').filter(Boolean).map((name, i, all) => ({ name, prefix: `${all.slice(0, i + 1).join('/')}/` })) : [],
  );
  const savedFor = (bucket, prefix) => saved.find((s) => sameLocation(s, { bucket, prefix }));

  async function browse(bucket, prefix = '', more = false) {
    prefix = prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix;
    location = gs(bucket, prefix);
    const token = more ? browsing.token : null;
    browsing = { bucket, prefix, folders: more ? browsing.folders : [], token: null, loading: true, error: '' };
    try {
      const page = await listFolder(bucket, prefix, token, true);
      if (browsing?.bucket !== bucket || browsing.prefix !== prefix) return;
      browsing.folders = [...browsing.folders, ...page.entries.filter((e) => e.is_folder)];
      browsing.token = page.next_page_token;
    } catch (err) {
      browsing.error = String(err?.message || err);
    } finally {
      if (browsing?.bucket === bucket && browsing.prefix === prefix) browsing.loading = false;
    }
  }

  function analyzeBrowsed(prefix) {
    const { bucket } = browsing;
    browsing = null;
    scan(bucket, prefix);
  }

  async function scan(bucket, prefix = '') {
    if (scanning) return;
    prefix = prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix;
    location = gs(bucket, prefix);
    loadSettings(bucket);
    target = { bucket, prefix };
    finished = null;
    partial = null;
    savedAt = null;
    error = '';
    scanning = true;
    live = { objects: 0, bytes: 0 };
    startedAt = Date.now();
    const timer = setInterval(() => (elapsed = (Date.now() - startedAt) / 1000), 250);
    const job = startBucketScan(bucket, prefix, (tick) => {
      live = tick;
      if (tick.partial) partial = tick.partial;
    });
    scanId = job.scanId;
    try {
      finished = await job.done;
      rememberScan(finished);
      app.remember('recent_buckets', bucket);
    } catch (err) {
      error = String(err?.message || err);
    } finally {
      clearInterval(timer);
      scanning = false;
      scanId = null;
      partial = null;
    }
  }

  function openObject(path) {
    const full = report.prefix + path;
    app.openCloud(report.bucket, parentOf(full));
  }

  function cleanup() {
    app.auditPrefill = gs(report.bucket, report.prefix);
    app.view = 'audit';
  }
</script>

<section class="view">
  <header class="view-head">
    <div>
      <h1>Bucket insights</h1>
      <p class="sub">See what a bucket or cloud folder holds: size, storage classes, what's old and what's junk. Nothing is changed.</p>
    </div>
  </header>

  {#if !isDesktop}
    <div class="card notice">Bucket analysis runs in the JetStream desktop app.</div>
  {:else}
    <div class="card setup">
      <form class="locationbar" onsubmit={(e) => { e.preventDefault(); submit(); }}>
        <input class="input mono" bind:value={location} placeholder="gs://bucket/optional/folder/" aria-label="Bucket or folder to analyze" />
        <button class="btn" type="button" disabled={scanning || !parseLocation().bucket} title="Pick a folder inside first" onclick={() => { const l = parseLocation(); browse(l.bucket, l.prefix); }}><Folder size={16} /> Browse</button>
        <button class="btn primary" type="submit" disabled={scanning || !location.trim()}><CloudCog size={16} /> Analyze</button>
      </form>
      {#if shortcuts.length}
        <div class="chips">
          {#each shortcuts as b (b)}
            <button class="chip mono" disabled={scanning} title="Browse its folders" onclick={() => browse(b)}>{b}</button>
          {/each}
        </div>
      {/if}
      {#if browsing}
        <div class="browser">
          <div class="crumbs mono">
            <button class="link" onclick={() => browse(browsing.bucket)}>{browsing.bucket}</button>
            {#each crumbs as c (c.prefix)}
              <ChevronRight size={13} />
              <button class="link" onclick={() => browse(browsing.bucket, c.prefix)}>{c.name}</button>
            {/each}
            <span class="grow"></span>
            <button class="btn ghost sm icon" aria-label="Close folder picker" onclick={() => (browsing = null)}><X size={14} /></button>
            <button class="btn primary sm" disabled={scanning} onclick={() => analyzeBrowsed(browsing.prefix)}><CloudCog size={14} /> Analyze {crumbs.length ? crumbs[crumbs.length - 1].name : 'whole bucket'}</button>
          </div>
          {#if browsing.error}
            <p class="bad">{browsing.error}</p>
          {:else if !browsing.loading && !browsing.folders.length}
            <p class="muted">No folders here.</p>
          {:else}
            <div class="folders">
              {#each browsing.folders as f (f.path)}
                {@const past = savedFor(browsing.bucket, f.path)}
                <div class="folder-row">
                  <button class="link name truncate" title="Open {f.name}" onclick={() => browse(browsing.bucket, f.path)}><Folder size={14} /> {f.name.replace(/\/$/, '')}</button>
                  {#if past}<span class="muted" title="Last analyzed {relativeTime(past.at)}">{bytes(past.report.bytes)} · {relativeTime(past.at)}</span>{/if}
                  <button class="btn ghost sm" disabled={scanning} onclick={() => analyzeBrowsed(f.path)}>Analyze</button>
                </div>
              {/each}
            </div>
          {/if}
          {#if browsing.loading}
            <p class="muted">Loading folders…</p>
          {:else if browsing.token}
            <button class="btn ghost sm fit" onclick={() => browse(browsing.bucket, browsing.prefix, true)}>Show more</button>
          {/if}
        </div>
      {/if}
    </div>

    {#if settings && target && settings.name === target.bucket}
      <div class="card settings">
        {#if settings.known}
          <span><b>Location</b> {settings.location || '—'}</span>
          <span><b>Default class</b> {settings.storage_class || '—'}</span>
          <span><b>Autoclass</b> {settings.autoclass ? 'On' : 'Off'}</span>
          <span><b>Versioning</b> {settings.versioning ? 'On' : 'Off'}</span>
          <span><b>Soft delete</b> {settings.soft_delete_seconds ? `${days(settings.soft_delete_seconds)} days` : 'Off'}</span>
          <span><b>Retention</b> {settings.retention_seconds ? `${days(settings.retention_seconds)} days` : 'None'}</span>
          {#if settings.hierarchical_namespace}<span><b>Hierarchical namespace</b> On</span>{/if}
        {:else}
          <span class="muted">Bucket settings are unknown — your role can list objects but not read the bucket's settings.</span>
        {/if}
      </div>
    {/if}

    {#if scanning}
      <div class="card scanning">
        <div class="spinner"></div>
        <div class="scan-text">
          <strong class="truncate">Analyzing {gs(target.bucket, target.prefix)}…</strong>
          <span>{count(live.objects)} objects · {bytes(live.bytes)} · {duration(elapsed)}{elapsed > 2 ? ` · ${count(Math.round(live.objects / elapsed))}/s` : ''}</span>
        </div>
        <button class="btn sm" onclick={() => cancelBucketScan(scanId)} title="Stop and show what's been counted so far"><Square size={13} /> Stop</button>
      </div>
    {:else if error}
      <div class="card error">{error}</div>
    {/if}

    {#if report}
      <div class="report-head">
        <div class="min0">
          <h2 class="truncate mono">{gs(report.bucket, report.prefix)}</h2>
          {#if savedAt}<span class="muted">Scanned {relativeTime(savedAt)}</span>{/if}
        </div>
        <div class="actions">
          {#if !scanning}
            <button class="btn ghost sm" onclick={() => { finished = null; savedAt = null; }}><History size={14} /> Past scans</button>
            {#if report.prefix}
              <button class="btn ghost sm" onclick={() => scan(report.bucket, parentOf(report.prefix))}><ArrowUp size={14} /> Up a level</button>
            {/if}
          {/if}
          <button class="btn ghost sm" onclick={() => app.openCloud(report.bucket, report.prefix)}><Cloud size={14} /> Open in Cloud storage</button>
          <button class="btn sm" class:primary={!!savedAt} disabled={scanning} onclick={() => scan(report.bucket, report.prefix)}><RefreshCw size={14} /> Scan again</button>
        </div>
      </div>
      {#if scanning}
        <div class="callout info">Still scanning — these are the numbers so far.</div>
      {:else if report.cancelled}
        <div class="callout">Stopped early — these numbers cover only part of this location.</div>
      {/if}

      <div class="tiles">
        <div class="card tile hero">
          <span class="label">Total size</span>
          <span class="value">{bytes(report.bytes)}</span>
        </div>
        <div class="card tile">
          <span class="label">Objects</span>
          <span class="value">{count(report.objects)}</span>
        </div>
        <div class="card tile">
          <span class="label">Folders</span>
          <span class="value">{count(report.folders)}</span>
        </div>
        <div class="card tile">
          <span class="label">Last upload</span>
          <span class="value small">{fromSecs(report.newest_updated)}</span>
        </div>
        <div class="card tile">
          <span class="label">Scan time</span>
          <span class="value small">{duration(report.elapsed_seconds) === '0s' ? '<1s' : duration(report.elapsed_seconds)}</span>
        </div>
      </div>

      <div class="grid">
        <div class="card panel">
          <h3>Storage classes</h3>
          <p class="caption">Share of total size by storage class</p>
          <BarList items={report.storage_classes} format={bytes} detail={(c) => `${count(c.files)} objects · ${shareOf(c.bytes)}`} />
        </div>

        <div class="card panel">
          <h3>What's in it</h3>
          <p class="caption">Share of total size by kind of file</p>
          <BarList items={report.categories} format={bytes} detail={(c) => `${count(c.files)} objects · ${shareOf(c.bytes)}`} />
        </div>

        <div class="card panel">
          <h3>Biggest folders</h3>
          <p class="caption">Click one to analyze it on its own</p>
          <BarList
            items={report.top_folders.slice(0, 10)}
            format={bytes}
            detail={(f) => `${count(f.files)} objects · ${shareOf(f.bytes)}`}
            onselect={(f) => f.name !== '(files in this folder)' && scan(report.bucket, `${report.prefix}${f.name}/`)}
          />
        </div>

        <div class="card panel">
          <h3>File types</h3>
          <p class="caption">Largest by total size</p>
          <BarList items={report.extensions.slice(0, 10)} format={bytes} detail={(e) => `${count(e.files)} objects`} />
        </div>

        <div class="card panel wide">
          <h3>Cleanup ideas</h3>
          <p class="caption">
            Suggestions only — review before changing anything.
            {#if report.oldest_updated}Uploads range from {fromSecs(report.oldest_updated)} to {fromSecs(report.newest_updated)}.{/if}
          </p>
          <div class="idea">
            <div class="idea-icon"><Trash2 size={17} /></div>
            <div class="min0">
              <strong>{count(report.junk.files)} temporary or system file{report.junk.files === 1 ? '' : 's'} · {bytes(report.junk.bytes)}</strong>
              <span class="muted">Thumbs.db, .DS_Store, unfinished uploads and similar.</span>
              {#each report.junk.examples.slice(0, 3) as f (f.path)}
                <span class="mono example truncate start"><bdi>{f.path}</bdi></span>
              {/each}
              {#if report.junk.files}
                <button class="btn sm fit" onclick={cleanup}><Trash2 size={13} /> Review in Cloud cleanup…</button>
              {/if}
            </div>
          </div>
          <div class="idea">
            <div class="idea-icon"><Snowflake size={17} /></div>
            <div class="min0">
              <strong>{count(report.cold.files)} Standard object{report.cold.files === 1 ? '' : 's'} not replaced for a year · {bytes(report.cold.bytes)}</strong>
              <span class="muted">Cheaper in Nearline, Coldline or Archive if rarely read. Cloud Storage doesn't record reads, so this goes by upload date.</span>
              {#each report.cold.examples.slice(0, 3) as f (f.path)}
                <span class="mono example truncate start"><bdi>{f.path} · {bytes(f.bytes)}</bdi></span>
              {/each}
            </div>
          </div>
        </div>

        <div class="card panel wide">
          <h3>Largest objects</h3>
          <div class="files">
            {#each report.largest_objects.slice(0, 15) as f (f.path)}
              <div class="file">
                <span class="mono truncate start" title={f.path}><bdi>{f.path}</bdi></span>
                <span class="muted">{fromSecs(f.modified)}</span>
                <span class="size">{bytes(f.bytes)}</span>
                <button class="btn ghost sm icon" aria-label="Show in Cloud storage" onclick={() => openObject(f.path)}><FolderOpen size={14} /></button>
              </div>
            {/each}
          </div>
        </div>
      </div>
    {:else if !scanning && !error}
      {#if saved.length}
        <div class="card panel">
          <h3>Past scans</h3>
          <p class="caption">Kept on this computer; open one to see it again without rescanning</p>
          <div class="files">
            {#each saved as entry (gs(entry.bucket, entry.prefix))}
              <div class="file past">
                <button class="link mono truncate start" title={gs(entry.bucket, entry.prefix)} onclick={() => openSaved(entry)}><bdi>{gs(entry.bucket, entry.prefix)}</bdi></button>
                <span class="muted">{relativeTime(entry.at)}{entry.report.cancelled ? ' · partial' : ''}</span>
                <span class="muted">{count(entry.report.objects)} objects</span>
                <span class="size">{bytes(entry.report.bytes)}</span>
                <button class="btn ghost sm icon" aria-label="Forget this scan" onclick={() => forget(entry)}><X size={14} /></button>
              </div>
            {/each}
          </div>
        </div>
      {:else}
        <div class="card empty">
          <CloudCog size={30} />
          <p>Enter a bucket or folder, or pick a recent bucket above.</p>
          <p class="muted">Every object is listed once; large buckets can take a while. Results fill in as it goes, and you can stop any time.</p>
        </div>
      {/if}
    {/if}
  {/if}
</section>

<style>
  .view {
    padding: 28px 32px 40px;
    max-width: 1280px;
  }
  .view-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
    margin-bottom: 20px;
  }
  h1 {
    font-size: 24px;
  }
  h2 {
    font-size: 17px;
  }
  h3 {
    font-size: 14.5px;
  }
  .sub {
    margin: 4px 0 0;
    color: var(--muted);
  }
  .muted,
  .caption {
    color: var(--muted);
    font-size: 12.5px;
  }
  .caption {
    margin: 2px 0 10px;
  }
  .min0 {
    min-width: 0;
  }
  .notice,
  .empty {
    padding: 40px;
    color: var(--muted);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .empty p {
    margin: 0;
  }
  .setup {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-bottom: 16px;
  }
  .locationbar {
    display: flex;
    gap: 8px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    font-size: 12px;
    color: var(--text-2);
    cursor: pointer;
  }
  .settings {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 20px;
    padding: 12px 16px;
    margin-bottom: 16px;
    font-size: 13px;
  }
  .settings b {
    color: var(--muted);
    font-weight: 600;
    margin-right: 4px;
  }
  .error {
    padding: 14px 16px;
    margin-bottom: 16px;
    color: var(--danger);
    background: var(--danger-soft);
  }
  .scanning {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 18px 20px;
    margin-bottom: 16px;
  }
  .scan-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .scan-text span {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .spinner {
    width: 26px;
    height: 26px;
    border: 3px solid var(--border-strong);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  .report-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
    margin-bottom: 14px;
  }
  .actions {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }
  .callout {
    margin-bottom: 14px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--warning-soft);
    color: var(--warning);
  }
  .tiles {
    display: grid;
    grid-template-columns: 1.4fr repeat(4, 1fr);
    gap: 12px;
    margin-bottom: 16px;
  }
  .tile {
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .label {
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 600;
  }
  .value {
    font-size: 22px;
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .hero .value {
    font-size: 30px;
  }
  .value.small {
    font-size: 17px;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
  }
  .panel {
    padding: 16px 18px;
    min-width: 0;
  }
  .wide {
    grid-column: 1 / -1;
  }
  .idea {
    display: flex;
    gap: 12px;
    padding: 10px 0;
    border-top: 1px solid var(--border);
  }
  .idea:first-of-type {
    border-top: none;
  }
  .idea > div:last-child {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .idea-icon {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text-2);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .example {
    color: var(--text-2);
    font-size: 12px;
  }
  .fit {
    align-self: flex-start;
    margin-top: 4px;
  }
  .files {
    display: flex;
    flex-direction: column;
  }
  .file {
    display: grid;
    grid-template-columns: 1fr 110px 90px 32px;
    align-items: center;
    gap: 12px;
    padding: 5px 0;
    border-top: 1px solid var(--border);
  }
  .size {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .past {
    grid-template-columns: 1fr 150px 120px 90px 32px;
  }
  .link {
    border: none;
    background: none;
    padding: 0;
    text-align: left;
    color: var(--accent);
    cursor: pointer;
  }
  .callout.info {
    background: var(--accent-soft);
    color: var(--text-2);
  }
  .browser {
    border-top: 1px solid var(--border);
    padding-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .crumbs {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
    color: var(--muted);
  }
  .grow {
    flex: 1;
  }
  .folders {
    display: flex;
    flex-direction: column;
    max-height: 320px;
    overflow-y: auto;
  }
  .folder-row {
    display: grid;
    grid-template-columns: 1fr auto auto;
    align-items: center;
    gap: 12px;
    padding: 3px 0;
    border-top: 1px solid var(--border);
  }
  .folder-row .name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .folder-row .muted {
    font-size: 12px;
  }
  .bad {
    color: var(--danger);
    margin: 0;
  }
</style>
