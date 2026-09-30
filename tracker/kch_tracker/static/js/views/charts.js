/**
 * charts.js — small chart components for the «Статистика» view (views/stats.js). Notion-calm marks built by the
 * dataviz method: form first, color by job, a VALIDATED categorical palette (css/views/stats.css --viz-*), thin
 * marks (≤ 24 px bars, 4 px rounded data-end, square at the baseline, 2 px lines, ≥ 8 px end dots with a 2 px
 * surface ring, 2 px surface gaps between stacked segments), hairline recessive grid, selective direct labels,
 * text in text tokens only, a hover/focus layer on every chart and a table twin for every chart.
 * No dual axes. Tooltips never gate: every value is also on a label or in the table view.
 *
 *   import { HBars, StackBars, HeatTable, LineChart, Legend, Meter, ViewToggle, useStoredView, useWidth, useTip, Tip,
 *            niceTicks, shareText, labelFits, heatStep, statusSlots, slotVar, inkVar, OTHER_SLOT, weekLabel, weekRangeText,
 *            nearestIndex, xLabelEvery, VIZ_PALETTE, VIZ_SEQ } from './charts.js';
 *
 * Pure helpers (node-tested, tests/js/charts.test.mjs):
 *   niceTicks(max, target=4)       → {top, step, ticks:[0 … top]}  clean 1/2/5×10ⁿ steps, top ≥ max (max ≤ 0 → top 1)
 *   shareText(n, total)            → '27 %' (NBSP), '<1 %' for a tiny non-zero share, '0 %' when total is 0
 *   labelFits(text, px, {charPx=7.2, pad=10}) → can `text` sit INSIDE a mark px wide (measure-first rule)
 *   heatStep(n, max, steps=4)      → 0 (n = 0) | 1..steps  sequential bin of a heat-table cell
 *   statusSlots(dicts)             → Map(status value → categorical slot 0..7) in dictionary order over ALL items
 *                                    (inactive too, so a status becoming active never repaints the others);
 *                                    9th+ items → OTHER_SLOT. Unknown values are not in the map (→ OTHER_SLOT).
 *   slotVar(slot) / inkVar(slot)   → 'var(--viz-3)' / 'var(--viz-3-ink)'; OTHER_SLOT → 'var(--viz-other)' …
 *   weekLabel(iso)                 → '13 июл' ;  weekRangeText(mondayIso, today) → '21–27 сен' | '28 сен – 4 окт'
 *                                    | 'эта неделя'
 *   nearestIndex(x, x0, step, n)   → index of the nearest x position (crosshair snapping), clamped to 0..n-1
 *   xLabelEvery(n, plotW, labelW=46) → k: label every k-th tick (anchored to the LAST, the current week)
 *   VIZ_PALETTE {light:[8 hex], dark:[8 hex], otherLight, otherDark} and VIZ_SEQ {light:[4], dark:[4]} — the
 *                                    documented values (stats.css must match; the node test checks it)
 * Hooks:
 *   useWidth() → [ref, width]      ResizeObserver-measured content width (0 until mounted)
 *   useTip() → {box, tip, show(target, content, {x}), hide}   one tooltip per chart container (`box` = the
 *                                    position:relative .viz element); `Tip({tip})` renders it (clamped inside box)
 *   useStoredView(key, fallback='chart') → [value, set]   per-viewer «Диаграмма / Таблица» choice (localStorage
 *                                    'kch_stats_views'; guarded — private mode just forgets it)
 * Components:
 *   HBars({rows:[{key, label(node), text, value, href, title?}], total, ariaLabel})
 *       one series → one hue (--viz-accent); value at the bar tip; whole row = link + hover/focus tooltip
 *   StackBars({rows:[{key, label(node), text, href, segs:[{key, text, value, slot, href}]}], series:[{key, text, slot}], ariaLabel})
 *       absolute counts, segments in series order with 2 px gaps; inline labels only when they fit; row total at the
 *       tip; the row is the hit target (pointer x picks the segment; the tooltip lists the whole row, hovered first)
 *   HeatTable({rows:[{key, label(node), text, href}], cols:[{key, label(node), text}], get(r,c), href(r,c), rowTotals, colTotals, total, corner})
 *       Notion table (nt-table), cells tinted by a 4-step sequential ramp (--viz-seq-1..4), numbers in text ink
 *   LineChart({points:[{key, label, title}], series:[{key, label, color, values}], height=190, ariaLabel, unit})
 *       SVG lines, hairline grid, one y axis, crosshair snapping to the nearest point + one tooltip for every
 *       series; ←/→/Home/End on the focused chart move the crosshair; direct end labels when they do not collide
 *   Legend({items:[{key, label(node), color, kind:'rect'|'line'}]}) · Meter({value 0..1, title})
 *   ViewToggle({value, onChange, label})   segmented «Диаграмма | Таблица» (aria-pressed buttons)
 */
import { html, useState, useRef, useLayoutEffect, useCallback } from '../lib/h.js';
import { MONTHS_SHORT_RU, addDays, dayNumber, dictItems } from '../core/model.js';
import { UiIcon } from '../components/ui-icons.js';
import { navigate } from '../core/router.js';

// ─── documented palette (mirrors css/views/stats.css; validated with the dataviz validator) ─────────────────

export const VIZ_PALETTE = Object.freeze({
  // slot order = status dictionary order: Backlog, In Progress, Blocked, Review, Done, Cancelled, (7), (8)
  light: Object.freeze(['#865EB1', '#3496DE', '#BC4A41', '#B3880F', '#029E72', '#9C5A30', '#DA709D', '#AD5D1D']),
  dark: Object.freeze(['#8559B2', '#3B93D5', '#B54B43', '#B08505', '#2EA37A', '#A45C31', '#D36A96', '#B75F0B']),
  otherLight: '#8E8D88',
  otherDark: '#71706B',
});

export const VIZ_SEQ = Object.freeze({
  light: Object.freeze(['#E1F1FF', '#C0DFFA', '#9FCDF5', '#7CBBF0']),
  dark: Object.freeze(['#172836', '#1B3850', '#1D486A', '#1E5A86']),
});

export const OTHER_SLOT = -1;
const NBSP = ' ';

// ─── pure helpers ─────────────────────────────────────────────────────────────────────────────────────────

export function niceTicks(max, target = 4) {
  const m = Number(max);
  if (!Number.isFinite(m) || m <= 0) return { top: 1, step: 1, ticks: [0, 1] };
  const raw = m / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = mag;
  for (const f of [1, 2, 5, 10]) {
    step = f * mag;
    if (step >= raw) break;
  }
  if (step < 1) step = 1; // counts: integer ticks only
  const top = Math.ceil(m / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { top, step, ticks };
}

export function shareText(n, total) {
  const t = Number(total) || 0;
  const v = Number(n) || 0;
  if (t <= 0 || v <= 0) return '0' + NBSP + '%';
  const p = (v / t) * 100;
  if (p < 1) return '<1' + NBSP + '%';
  return Math.round(p) + NBSP + '%';
}

export function labelFits(text, px, { charPx = 7.2, pad = 10 } = {}) {
  const s = String(text == null ? '' : text);
  return s.length > 0 && Number(px) >= s.length * charPx + pad;
}

export function heatStep(n, max, steps = 4) {
  const v = Number(n) || 0;
  const m = Number(max) || 0;
  if (v <= 0 || m <= 0) return 0;
  return Math.max(1, Math.min(steps, Math.ceil((v / m) * steps)));
}

export function statusSlots(dicts) {
  const map = new Map();
  dictItems(dicts, 'status').forEach((it, i) => map.set(it.value, i < 8 ? i : OTHER_SLOT));
  return map;
}

export function slotVar(slot) {
  return slot >= 0 && slot < 8 ? `var(--viz-${slot + 1})` : 'var(--viz-other)';
}

export function inkVar(slot) {
  return slot >= 0 && slot < 8 ? `var(--viz-${slot + 1}-ink)` : 'var(--viz-other-ink)';
}

function dm(iso) {
  const d = Number(iso.slice(8, 10));
  const m = Number(iso.slice(5, 7)) - 1;
  return { d, m };
}

export function weekLabel(iso) {
  if (!iso || iso.length < 10) return '';
  const { d, m } = dm(iso);
  return `${d}${NBSP}${MONTHS_SHORT_RU[m]}`;
}

export function weekRangeText(monday, today = null) {
  if (!monday) return '';
  const sunday = addDays(monday, 6);
  if (today && dayNumber(today) >= dayNumber(monday) && dayNumber(today) <= dayNumber(sunday)) return 'эта неделя';
  const a = dm(monday), b = dm(sunday);
  if (a.m === b.m) return `${a.d}–${b.d}${NBSP}${MONTHS_SHORT_RU[b.m]}`;
  return `${a.d}${NBSP}${MONTHS_SHORT_RU[a.m]} – ${b.d}${NBSP}${MONTHS_SHORT_RU[b.m]}`;
}

export function nearestIndex(x, x0, step, n) {
  if (!(n > 0)) return -1;
  if (!(step > 0)) return 0;
  const i = Math.round((x - x0) / step);
  return Math.max(0, Math.min(n - 1, i));
}

export function xLabelEvery(n, plotW, labelW = 46) {
  if (n <= 1) return 1;
  const step = plotW / (n - 1);
  return Math.max(1, Math.ceil(labelW / Math.max(1, step)));
}

// ─── hooks ────────────────────────────────────────────────────────────────────────────────────────────────

export function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => {
      const cw = Math.floor(el.clientWidth || el.getBoundingClientRect().width || 0);
      setW((prev) => (prev === cw ? prev : cw));
    };
    read();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', read);
      return () => window.removeEventListener('resize', read);
    }
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function useTip() {
  const box = useRef(null);
  const [tip, setTip] = useState(null);
  const show = useCallback((target, content, { x = null, key = null } = {}) => {
    const el = box.current;
    if (!el || !target) return;
    const b = el.getBoundingClientRect();
    const r = typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : target;
    setTip({
      key,
      x: (x != null ? x : r.left + r.width / 2) - b.left,
      top: r.top - b.top,
      bottom: r.top + r.height - b.top,
      content,
    });
  }, []);
  const hide = useCallback(() => setTip(null), []);
  return { box, tip, show, hide };
}

export function Tip({ tip, id }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const host = el.offsetParent;
    const W = host ? host.clientWidth : 0;
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = tip.x - w / 2;
    if (W) left = Math.max(0, Math.min(W - w, left));
    let top = tip.top - h - 8;
    // not enough room above the mark inside the viewport → below it
    const hostTop = host ? host.getBoundingClientRect().top : 0;
    if (hostTop + top < 52) top = tip.bottom + 8;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  });
  if (!tip) return null;
  return html`<div class="viz-tip" role="tooltip" id=${id} ref=${ref}>${tip.content}</div>`;
}

const VIEWS_KEY = 'kch_stats_views';

function readViews() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VIEWS_KEY) : null;
    const o = raw ? JSON.parse(raw) : null;
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
}

export function useStoredView(key, fallback = 'chart') {
  const [v, setV] = useState(() => {
    const s = readViews()[key];
    return s === 'chart' || s === 'table' ? s : fallback;
  });
  const set = useCallback((next) => {
    setV(next);
    try {
      const all = readViews();
      all[key] = next;
      localStorage.setItem(VIEWS_KEY, JSON.stringify(all));
    } catch (e) { /* private mode: keep it for this visit only */ }
  }, [key]);
  return [v, set];
}

// ─── small parts ──────────────────────────────────────────────────────────────────────────────────────────

export function ViewToggle({ value, onChange, label = 'Вид' }) {
  const item = (v, icon, text) => html`<button type="button" class=${'segmented-item' + (value === v ? ' is-active' : '')}
    aria-pressed=${value === v ? 'true' : 'false'} data-view-mode=${v} onClick=${() => onChange(v)}>
    <${UiIcon} name=${icon} size=${16} />${text}</button>`;
  return html`<div class="segmented viz-toggle" role="group" aria-label=${label}>
    ${item('chart', 'chart', 'Диаграмма')}${item('table', 'table', 'Таблица')}</div>`;
}

export function Legend({ items, label = 'Легенда' }) {
  return html`<ul class="viz-legend" aria-label=${label}>
    ${items.map((it) => html`<li key=${it.key} class="viz-legend-item">
      <span class=${'viz-key viz-key--' + (it.kind || 'rect')} style=${{ '--k': it.color }} aria-hidden="true"></span>
      ${it.label}</li>`)}</ul>`;
}

export function Meter({ value, title }) {
  const v = Math.max(0, Math.min(1, Number(value) || 0));
  return html`<span class="viz-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(v * 100)}
    aria-label=${title} title=${title}><span class="viz-meter-fill" style=${{ width: `${(v * 100).toFixed(2)}%` }}></span></span>`;
}

function TipRow({ color, kind = 'line', value, label, strong = false }) {
  return html`<div class=${'viz-tip-row' + (strong ? ' is-strong' : '')}>
    ${color ? html`<span class=${'viz-key viz-key--' + kind} style=${{ '--k': color }} aria-hidden="true"></span>` : null}
    <b class="viz-tip-val">${value}</b><span class="viz-tip-label">${label}</span></div>`;
}

// ─── horizontal bars (one series) ─────────────────────────────────────────────────────────────────────────

export function HBars({ rows, total, ariaLabel, unit = (n) => String(n) }) {
  const { box, tip, show, hide } = useTip();
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0);
  const tipFor = (r) => html`<div class="viz-tip-title">${r.text}</div>
    <${TipRow} value=${r.value} label=${`${unit(r.value)} · ${shareText(r.value, total)}`} />`;
  return html`<div class="viz viz-hbars" ref=${box} onPointerLeave=${hide}>
    <ul class="viz-hbar-list" aria-label=${ariaLabel}>
      ${rows.map((r) => {
        const frac = max > 0 ? r.value / max : 0;
        return html`<li key=${r.key}>
          <a class=${'viz-hbar-row' + (r.value ? '' : ' is-zero')} href=${r.href} data-key=${r.key}
            aria-label=${`${r.text}: ${r.value}`}
            onPointerEnter=${(e) => show(e.currentTarget.querySelector('.viz-hbar-bar') || e.currentTarget, tipFor(r), { key: r.key })}
            onFocus=${(e) => show(e.currentTarget.querySelector('.viz-hbar-bar') || e.currentTarget, tipFor(r), { key: r.key })}
            onBlur=${hide}>
            <span class="viz-hbar-label">${r.label}</span>
            <span class="viz-hbar-track">
              <span class="viz-hbar-bar" style=${{ '--f': frac.toFixed(4) }}></span>
              <span class="viz-hbar-val">${r.value}</span>
            </span>
          </a></li>`;
      })}
    </ul>
    <${Tip} tip=${tip} />
  </div>`;
}

// ─── stacked horizontal bars (series = statuses) ──────────────────────────────────────────────────────────

export function StackBars({ rows, series, ariaLabel, unit = (n) => String(n) }) {
  const { box, tip, show, hide } = useTip();
  const [trackRef, trackW] = useWidth();
  const [hot, setHot] = useState(null); // {row, seg}
  const max = rows.reduce((m, r) => Math.max(m, r.segs.reduce((s, x) => s + x.value, 0)), 0);
  const order = new Map(series.map((s, i) => [s.key, i]));

  const tipFor = (r, segKey) => {
    const tot = r.segs.reduce((s, x) => s + x.value, 0);
    const segs = r.segs.filter((s) => s.value > 0).slice().sort((a, b) => (a.key === segKey ? -1 : b.key === segKey ? 1 : 0));
    return html`<div class="viz-tip-title">${r.text} · ${tot}</div>
      ${segs.map((s) => html`<${TipRow} key=${s.key} color=${slotVar(s.slot)} kind="rect" value=${s.value}
        label=${`${s.text} · ${shareText(s.value, tot)}`} strong=${s.key === segKey} />`)}`;
  };

  const segAt = (r, el, clientX) => {
    const segEls = [...el.querySelectorAll('.viz-seg')];
    let best = null, bestD = Infinity;
    for (const s of segEls) {
      const b = s.getBoundingClientRect();
      const d = clientX < b.left ? b.left - clientX : clientX > b.right ? clientX - b.right : 0;
      if (d < bestD) { bestD = d; best = s; }
    }
    return best;
  };

  const onMove = (r) => (e) => {
    const track = e.currentTarget.querySelector('.viz-stack-track');
    const s = track ? segAt(r, track, e.clientX) : null;
    const segKey = s ? s.getAttribute('data-seg') : null;
    if (!hot || hot.row !== r.key || hot.seg !== segKey) setHot({ row: r.key, seg: segKey });
    show(s || e.currentTarget, tipFor(r, segKey), { key: r.key + '|' + segKey });
  };

  const onClick = (r) => (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || !hot || hot.row !== r.key || !hot.seg) return;
    const seg = r.segs.find((s) => s.key === hot.seg);
    if (seg && seg.href) {
      e.preventDefault();
      navigate(seg.href);
    }
  };

  return html`<div class="viz viz-stack" ref=${box} onPointerLeave=${() => { hide(); setHot(null); }}>
    <ul class="viz-stack-list" aria-label=${ariaLabel}>
      ${rows.map((r, ri) => {
        const tot = r.segs.reduce((s, x) => s + x.value, 0);
        const shown = r.segs.filter((s) => s.value > 0).sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
        const barPx = max > 0 && trackW ? (tot / max) * Math.max(0, trackW - 40) : 0;
        const gaps = Math.max(0, shown.length - 1) * 2;
        return html`<li key=${r.key}>
          <a class=${'viz-stack-row' + (hot && hot.row === r.key ? ' is-hot' : '')} href=${r.href} data-key=${r.key}
            aria-label=${`${r.text}: ${tot} — ` + shown.map((s) => `${s.text} ${s.value}`).join(', ')}
            onPointerMove=${onMove(r)} onClick=${onClick(r)}
            onFocus=${(e) => show(e.currentTarget.querySelector('.viz-stack-bar') || e.currentTarget, tipFor(r, null), { key: r.key })}
            onBlur=${hide}>
            <span class="viz-stack-label">${r.label}</span>
            <span class="viz-stack-track" ref=${ri === 0 ? trackRef : undefined}>
              <span class="viz-stack-bar" style=${{ '--f': max > 0 ? (tot / max).toFixed(4) : 0 }}>
                ${shown.map((s) => {
                  const px = tot > 0 ? ((barPx - gaps) * s.value) / tot : 0;
                  const dim = hot && hot.row === r.key && hot.seg && hot.seg !== s.key;
                  return html`<span key=${s.key} class=${'viz-seg' + (dim ? ' is-dim' : '')} data-seg=${s.key}
                    style=${{ flexGrow: s.value, '--k': slotVar(s.slot), '--ink': inkVar(s.slot) }}>
                    ${labelFits(s.value, px) ? html`<span class="viz-seg-label">${s.value}</span>` : null}</span>`;
                })}
              </span>
              <span class="viz-stack-total">${tot}</span>
            </span>
          </a></li>`;
      })}
    </ul>
    <${Tip} tip=${tip} />
  </div>`;
}

// ─── heat table (the stacked chart's table twin) ──────────────────────────────────────────────────────────

export function HeatTable({ rows, cols, get, href, rowTotals, colTotals, total, corner = '', ariaLabel, cellTitle }) {
  let max = 0;
  for (const r of rows) for (const c of cols) max = Math.max(max, get(r, c) || 0);
  return html`<div class="nt-scroll viz-table-scroll">
    <table class="nt-table viz-table viz-heat" aria-label=${ariaLabel}>
      <thead><tr>
        <th class="nt-th viz-th-first" scope="col">${corner}</th>
        ${cols.map((c) => html`<th key=${c.key} class="nt-th viz-th-num" scope="col" title=${c.text}>${c.label}</th>`)}
        <th class="nt-th viz-th-num viz-th-total" scope="col">Итого</th>
      </tr></thead>
      <tbody>
        ${rows.map((r) => html`<tr key=${r.key} class="nt-row">
          <th class="nt-cell viz-row-head" scope="row"><a href=${r.href} class="viz-cell-link" title=${r.text}>${r.label}</a></th>
          ${cols.map((c) => {
            const n = get(r, c) || 0;
            const step = heatStep(n, max);
            return html`<td key=${c.key} class=${'nt-cell nt-cell--num viz-heat-' + step}>
              ${n ? html`<a href=${href(r, c)} class="viz-cell-link" title=${cellTitle ? cellTitle(r, c, n) : `${r.text} · ${c.text}: ${n}`}>${n}</a>`
                : html`<span class="faint" aria-label="0">—</span>`}</td>`;
          })}
          <td class="nt-cell nt-cell--num viz-total">${rowTotals[r.key] || 0}</td>
        </tr>`)}
      </tbody>
      <tfoot><tr class="nt-row viz-foot">
        <th class="nt-cell viz-row-head" scope="row">Итого</th>
        ${cols.map((c) => html`<td key=${c.key} class="nt-cell nt-cell--num viz-total">${colTotals[c.key] || 0}</td>`)}
        <td class="nt-cell nt-cell--num viz-total">${total}</td>
      </tr></tfoot>
    </table>
  </div>`;
}

// ─── line chart (weekly flow) ─────────────────────────────────────────────────────────────────────────────

export function LineChart({ points, series, height = 190, ariaLabel, unit = (n) => String(n), today = null }) {
  const [wrapRef, width] = useWidth();
  const { box, tip, show, hide } = useTip();
  const [idx, setIdx] = useState(-1);
  const svgRef = useRef(null);
  const n = points.length;
  const narrow = width < 480;
  const M = { top: 14, right: narrow ? 30 : 88, bottom: 28, left: 30 };
  const plotW = Math.max(40, width - M.left - M.right);
  const plotH = height;
  const maxV = series.reduce((m, s) => Math.max(m, ...s.values), 0);
  const { top: yTop, ticks } = niceTicks(maxV, 4);
  const step = n > 1 ? plotW / (n - 1) : 0;
  const X = (i) => M.left + (n > 1 ? i * step : plotW / 2);
  const Y = (v) => M.top + plotH - (v / yTop) * plotH;
  const every = xLabelEvery(n, plotW, 48);
  const H = M.top + plotH + M.bottom;

  const tipFor = (i) => html`<div class="viz-tip-title">${points[i].title}</div>
    ${series.map((s) => html`<${TipRow} key=${s.key} color=${s.color} value=${s.values[i]} label=${`${s.label} · ${unit(s.values[i])}`} />`)}`;

  const place = (i) => {
    setIdx(i);
    const svg = svgRef.current;
    if (!svg || i < 0) { hide(); return; }
    const r = svg.getBoundingClientRect();
    const scale = r.width / Math.max(1, width);
    const vx = r.left + X(i) * scale;
    const vTop = r.top + (M.top + Math.min(...series.map((s) => Y(s.values[i])))) * scale;
    show({ left: vx, top: vTop - 6, width: 0, height: 0 }, tipFor(i), { x: vx, key: i });
  };

  const onMove = (e) => {
    const svg = svgRef.current;
    if (!svg || n === 0) return;
    const r = svg.getBoundingClientRect();
    const scale = r.width / Math.max(1, width);
    const x = (e.clientX - r.left) / scale;
    const i = nearestIndex(x, M.left, step, n);
    if (i !== idx) place(i);
  };
  const onKey = (e) => {
    if (!n) return;
    let i = idx < 0 ? n - 1 : idx;
    if (e.key === 'ArrowLeft') i = Math.max(0, i - 1);
    else if (e.key === 'ArrowRight') i = Math.min(n - 1, i + 1);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = n - 1;
    else if (e.key === 'Escape') { setIdx(-1); hide(); return; }
    else return;
    e.preventDefault();
    place(i);
  };

  // direct end labels: only when they do not collide (never nudged apart — legend + tooltip carry them then)
  const ends = series.map((s) => ({ s, v: s.values[n - 1] ?? 0, y: Y(s.values[n - 1] ?? 0) }));
  const collide = ends.length > 1 && ends.some((a, i) => ends.some((b, j) => j > i && Math.abs(a.y - b.y) < 15));
  const live = idx >= 0 && points[idx] ? `${points[idx].title}: ` + series.map((s) => `${s.label} ${s.values[idx]}`).join(', ') : '';

  return html`<div class="viz viz-line" ref=${box}>
    <div class="viz-line-frame" ref=${wrapRef} style=${{ height: `${H}px` }}>
      ${width > 0 && n > 0 ? html`<svg ref=${svgRef} class="viz-line-svg" width=${width} height=${H} viewBox=${`0 0 ${width} ${H}`}
        role="img" aria-label=${ariaLabel} tabindex="0" onPointerMove=${onMove} onPointerLeave=${() => { setIdx(-1); hide(); }}
        onKeyDown=${onKey} onFocus=${() => place(idx >= 0 ? idx : n - 1)} onBlur=${() => { setIdx(-1); hide(); }}>
        <g class="viz-grid" aria-hidden="true">
          ${ticks.map((t) => html`<line key=${'g' + t} class=${t === 0 ? 'viz-baseline' : 'viz-gridline'}
            x1=${M.left} x2=${M.left + plotW} y1=${Y(t)} y2=${Y(t)} />`)}
          ${ticks.map((t) => html`<text key=${'t' + t} class="viz-tick viz-tick--y" x=${M.left - 8} y=${Y(t)} dy="0.32em" text-anchor="end">${t}</text>`)}
          ${points.map((p, i) => ((n - 1 - i) % every === 0 ? html`<text key=${'x' + p.key} class=${'viz-tick viz-tick--x' + (i === idx ? ' is-hot' : '')}
            x=${X(i)} y=${M.top + plotH + 18} text-anchor="middle">${p.label}</text>` : null))}
        </g>
        ${idx >= 0 ? html`<line class="viz-cross" x1=${X(idx)} x2=${X(idx)} y1=${M.top} y2=${M.top + plotH} aria-hidden="true" />` : null}
        ${series.map((s) => html`<path key=${s.key} class="viz-path" style=${{ '--k': s.color }} data-series=${s.key}
          d=${s.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join(' ')} />`)}
        ${series.map((s) => html`<circle key=${'e' + s.key} class="viz-dot" style=${{ '--k': s.color }} cx=${X(n - 1)} cy=${Y(s.values[n - 1] ?? 0)} r="4" />`)}
        ${idx >= 0 && idx !== n - 1 ? series.map((s) => html`<circle key=${'h' + s.key} class="viz-dot" style=${{ '--k': s.color }}
          cx=${X(idx)} cy=${Y(s.values[idx])} r="4" />`) : null}
        ${!collide ? ends.map(({ s, v, y }) => html`<text key=${'l' + s.key} class="viz-endlabel" x=${X(n - 1) + 9} y=${y} dy="0.32em">
          <tspan class="viz-endlabel-val">${v}</tspan>${narrow ? '' : html`<tspan class="viz-endlabel-name" dx="4">${s.label}</tspan>`}</text>`) : null}
        <rect class="viz-hit" x=${M.left - step / 2} y=${M.top} width=${plotW + step} height=${plotH} />
      </svg>` : null}
    </div>
    <div class="sr-only" aria-live="polite">${live}</div>
    <${Tip} tip=${tip} />
  </div>`;
}
