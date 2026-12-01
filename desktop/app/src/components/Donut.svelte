<script>
  // A donut of shares (file types, folders) with a legend: biggest five and "other".
  import { bytes, count } from '../lib/format.js';
  import { donutArc, topShares } from '../lib/flightdeck.js';

  let { items = [], label = 'Breakdown', size = 120 } = $props();

  let slices = $derived.by(() => {
    let at = 0;
    return topShares(items, 6).map((item, i) => {
      const start = at;
      at += item.share;
      return { ...item, d: donutArc(start, at, size / 2, size / 2 - 16), color: `var(--chart-${item.key === 'other' ? 6 : (i % 5) + 1})` };
    });
  });
  let totalFiles = $derived(slices.reduce((n, s) => n + s.files, 0));
  let hover = $state(null);
</script>

{#if slices.length}
  <div class="donut">
    <svg width={size} height={size} viewBox="{-size / 2} {-size / 2} {size} {size}" role="img" aria-label={label}>
      {#each slices as s (s.key)}
        <path d={s.d} fill={s.color} class:dim={hover && hover !== s.key} onmouseenter={() => (hover = s.key)} onmouseleave={() => (hover = null)} role="presentation">
          <title>{s.key}: {count(s.files)} files · {bytes(s.bytes)}</title>
        </path>
      {/each}
      <text y="-4" text-anchor="middle" class="big">{count(totalFiles)}</text>
      <text y="13" text-anchor="middle" class="small">files</text>
    </svg>
    <ul>
      {#each slices as s (s.key)}
        <li class:dim={hover && hover !== s.key}>
          <i style:background={s.color}></i>
          <span class="key">{s.key === 'other' ? 'Other' : s.key === '(none)' ? 'No extension' : `.${s.key}`}</span>
          <span class="muted">{count(s.files)}</span>
          <span class="num">{s.bytes ? bytes(s.bytes) : `${Math.round(s.share * 100)}%`}</span>
        </li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  .donut {
    display: flex;
    align-items: center;
    gap: 18px;
    min-width: 0;
  }
  svg {
    flex: none;
  }
  path {
    transition: opacity 0.15s;
  }
  .dim {
    opacity: 0.35;
  }
  .big {
    fill: var(--text);
    font-size: 17px;
    font-weight: 650;
  }
  .small {
    fill: var(--muted);
    font-size: 11px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    flex: 1;
    font-size: 12.5px;
  }
  li {
    display: grid;
    grid-template-columns: 10px minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 8px;
    transition: opacity 0.15s;
  }
  i {
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }
  .key {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .muted {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .num {
    font-variant-numeric: tabular-nums;
    min-width: 64px;
    text-align: right;
  }
</style>
