/**
 * skeleton.js — shimmering placeholders (Notion loading state).
 *
 *   import { Skeleton, TableSkeleton, PageSkeleton } from '../components/skeleton.js';
 *   Skeleton({lines=3, title=false})        text lines
 *   TableSkeleton({rows=8})                 table-like rows (title + tag + text)
 *   PageSkeleton({db=true})                 page title + (database) rows — shown while a view module loads
 * All are aria-busy with a hidden «Загрузка…» label.
 */
import { html } from '../lib/h.js';

export function Skeleton({ lines = 3, title = false }) {
  return html`<div class="skeleton" aria-busy="true"><span class="sr-only">Загрузка…</span>
    ${title ? html`<div class="skeleton-line skeleton-line--title"></div>` : null}
    ${Array.from({ length: lines }, (_, i) => html`<div key=${i} class=${'skeleton-line' + (i === lines - 1 ? ' skeleton-line--short' : '')}></div>`)}
  </div>`;
}

export function TableSkeleton({ rows = 8 }) {
  return html`<div class="skeleton" aria-busy="true"><span class="sr-only">Загрузка…</span>
    ${Array.from({ length: rows }, (_, i) => html`<div key=${i} class="skeleton-row">
      <div class="skeleton-line" style=${{ width: (38 + ((i * 17) % 30)) + '%' }}></div>
      <div class="skeleton-line skeleton-line--tag"></div>
      <div class="skeleton-line" style=${{ width: '22%' }}></div></div>`)}
  </div>`;
}

export function PageSkeleton({ db = true }) {
  return html`<div class=${'page' + (db ? ' page--full page--db' : '')} aria-busy="true">
    <div class="skeleton"><span class="sr-only">Загрузка…</span><div class="skeleton-line skeleton-line--title"></div>
      <div class="skeleton-line skeleton-line--short"></div></div>
    ${db ? html`<${TableSkeleton} rows=${8} />` : html`<${Skeleton} lines=${6} />`}
  </div>`;
}
