/**
 * views/feed.js — «Лента» (#/feed). SHELL STUB: the latest events (api/events?before=…) + live prepend;
 * marks the feed as read on visit. The feed view agent replaces this file. Keep: export default function View({route}).
 */
import { html, useState, useEffect } from '../lib/h.js';
import { store, onTx, useDicts } from '../core/store.js';
import { openTask } from '../core/router.js';
import * as actions from '../core/actions.js';
import { formatRelative } from '../core/model.js';
import { describeEvent } from '../components/format.js';
import { Page } from '../components/page.js';
import { Avatar } from '../components/person-chip.js';
import { EmptyState } from '../components/empty-state.js';
import { Skeleton } from '../components/skeleton.js';

export default function View() {
  const dicts = useDicts();
  const [events, setEvents] = useState(null);
  useEffect(() => {
    let alive = true;
    const seq = store.getState().seq;
    actions.getEvents({ before: seq + 1, limit: 50 }).then(
      (r) => { if (alive) setEvents((r && r.events) || []); },
      () => { if (alive) setEvents([]); },
    );
    const off = onTx((ev) => setEvents((cur) => (cur && !cur.some((e) => e.seq === ev.seq) ? [ev, ...cur] : cur)));
    const t = setTimeout(() => actions.markFeedRead(), 800);
    return () => { alive = false; off(); clearTimeout(t); actions.markFeedRead(); };
  }, []);
  return html`<${Page} icon="🕘" title="Лента" description="Что меняется в задачах команды — в реальном времени.">
    ${events == null ? html`<${Skeleton} lines=${6} />` : events.length ? html`<div class="feed">
      ${events.map((ev) => {
        const d = describeEvent(ev, dicts);
        return html`<div key=${ev.seq} class="feed-item">
          ${d.actor ? html`<${Avatar} name=${d.actor} size="lg" />` : html`<span class="feed-system-icon emoji" aria-hidden="true">📥</span>`}
          <div class="feed-body">${d.actor ? html`<span class="feed-actor">${d.actor}</span> ` : null}${d.verb}
            ${d.taskId ? html` <button type="button" class="feed-target link-btn" onClick=${() => openTask(d.taskId)}>${d.taskId}${d.taskTitle ? ' «' + d.taskTitle + '»' : ''}</button>` : null}
            <span class="feed-time">${formatRelative(ev.ts)}</span>
            ${d.changes.length ? html`<div class="feed-changes">${d.changes.map((c) => html`<div key=${c.field} class="feed-change">${c.text}</div>`)}</div>` : null}
          </div></div>`;
      })}</div>` : html`<${EmptyState} icon="inbox" title="Пока ничего не происходило" />`}
  </${Page}>`;
}
