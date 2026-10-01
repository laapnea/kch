/**
 * views/feed.js — «Лента» (#/feed): the team's activity stream in the look of Notion «Обновления» (NOTION.md §1).
 *
 *   Page 🕘 «Лента» → filter pills (Человек ▾ · Только мои задачи · Тип ▾ · Сбросить; kept in the URL:
 *   ?actor=<name>&mine=1&kind=<FEED_TYPES id> — not `type`, which is the database «Тип» filter key) → events grouped by day («Сегодня», «Вчера», «28 сентября»).
 *   Each item: the actor's avatar (era accent) + «Андрей изменил(а) задачу T-12 Название» + time, then the
 *   changes like Notion page history: property label, the old value struck through → the new value as tags,
 *   person chips or dates. Created / archived / deleted / renamed-option / era / import events have their own
 *   wording (components/format.js describeEvent). A click on an item opens the task in the side peek.
 *
 *   Quick edits of one task by one person (adjacent, within 5 min) are folded into one item (feed-groups.js).
 *   Data: api/events?before=<seq+1>&limit=100 (newest first), «Показать ещё» pages back with before=<oldest>;
 *   new events are prepended live (store.onTx); after a re-sync (onBootstrap) the newest page is merged again.
 *   Read state: items after ui.lastVisitSeq (when the page opened) by teammates carry the unread dot; opening
 *   the page — and every live event while it is visible — moves ui.lastVisitSeq (actions.markFeedRead), which
 *   clears the sidebar «Лента» badge.
 *
 *   Markup: .feed > .feed-day + .feed-item[data-seq][data-event-type][data-task-id?][.is-unread] >
 *   .feed-body > .feed-line (.feed-actor, .feed-verb, .feed-target) + .feed-time + .feed-changes > .feed-change.
 */
import { html, useState, useEffect, useMemo, useRef } from '../lib/h.js';
import { store, onTx, onBootstrap, useDicts, useMe, useTasks, useToday, useStore } from '../core/store.js';
import { openTask, setQuery } from '../core/router.js';
import * as actions from '../core/actions.js';
import { dictItems, KIND_LABELS, formatDateTime } from '../core/model.js';
import { ensureCss } from '../lib/css.js';
import { describeEvent, pluralize, truncate, errorText } from '../components/format.js';
import { Page } from '../components/page.js';
import { Avatar, PersonChip } from '../components/person-chip.js';
import { Tag } from '../components/tag.js';
import { UiIcon } from '../components/ui-icons.js';
import { MenuButton } from '../components/menu.js';
import { EmptyState } from '../components/empty-state.js';
import { Skeleton } from '../components/skeleton.js';
import { memo } from '../components/memo.js';
import { usePeekList } from '../components/side-peek.js';
import {
  FEED_TYPES, eventCategory, eventTaskIds, mergeEvents, filterEvents, isUnread, groupByDay, feedTime,
  shortDate, changeKind, emojiParts, isBeforeImport,
} from './feed-helpers.js';
import { groupQuickEdits } from './feed-groups.js';

ensureCss('css/views/feed.css');

export const PAGE_SIZE = 100;

// ─── small pieces ────────────────────────────────────────────────────────────

/** Text with its emoji wrapped in <span class="emoji"> (opaque color in dark mode). */
function EmojiText({ text }) {
  return emojiParts(text).map((p, i) => (p.emoji ? html`<span key=${i} class="emoji">${p.text}</span>` : p.text));
}

function Empty() {
  return html`<span class="feed-empty">Пусто</span>`;
}

function Arrow() {
  return html`<${UiIcon} name="arrow-right" size=${14} class="feed-arrow" />`;
}

/** One side of a change: a tag / person chip / date / text. */
function ChangeValue({ kind, field, value, text, old, today }) {
  if (value == null || value === '') return html`<${Empty} />`;
  const cls = old ? 'diff-old' : 'diff-new';
  if (kind === 'dict') return html`<${Tag} kind=${field === 'owner' ? 'person' : field} value=${value} size="sm" class=${old ? 'diff-old' : null} />`;
  if (kind === 'person') return html`<${PersonChip} name=${value} size="sm" class=${old ? 'diff-old' : null} />`;
  if (kind === 'date') return html`<span class=${cls} title=${text}>${shortDate(value, today)}</span>`;
  return html`<span class=${cls + (kind === 'longtext' ? ' feed-text' : '')} title=${String(value).length > 90 ? String(value) : undefined}>${truncate(String(value).replace(/\s+/g, ' ').trim(), kind === 'longtext' ? 90 : 70)}</span>`;
}

function ChangeRow({ c, today }) {
  const kind = changeKind(c.field);
  if (kind === 'bool' || kind === 'rank') {
    return html`<div class="feed-change" data-field=${c.field}><span class="feed-change-note">${c.text}</span></div>`;
  }
  const textual = kind === 'text' || kind === 'longtext';
  return html`<div class=${'feed-change' + (textual ? ' feed-change--text' : '')} data-field=${c.field}>
    <span class="feed-change-label">${c.label}:</span>${textual ? ' ' : null}
    ${c.from != null && c.from !== '' ? html`<${ChangeValue} kind=${kind} field=${c.field} value=${c.from} text=${c.fromText} old today=${today} />${textual ? ' ' : null}<${Arrow} />${textual ? ' ' : null}` : null}
    <${ChangeValue} kind=${kind} field=${c.field} value=${c.to} text=${c.toText} today=${today} />
  </div>`;
}

/** The properties a new task was created with (Notion: «Created» + the page's properties). */
function CreatedProps({ task, today }) {
  if (!task) return null;
  const parts = [];
  if (task.status) parts.push(html`<${Tag} key="status" kind="status" value=${task.status} size="sm" />`);
  if (task.stream) parts.push(html`<${Tag} key="stream" kind="stream" value=${task.stream} size="sm" />`);
  if (task.type) parts.push(html`<${Tag} key="type" kind="type" value=${task.type} size="sm" />`);
  if (task.priority) parts.push(html`<${Tag} key="priority" kind="priority" value=${task.priority} size="sm" />`);
  if (task.owner) parts.push(html`<${PersonChip} key="owner" name=${task.owner} size="sm" />`);
  if (task.deadline) parts.push(html`<span key="deadline" class="feed-meta"><${UiIcon} name="calendar" size=${14} />до ${shortDate(task.deadline, today)}</span>`);
  if (!parts.length) return null;
  return html`<div class="feed-changes"><div class="feed-change feed-change--props">${parts}</div></div>`;
}

function DictItemsRow({ kind, items }) {
  const list = (items || []).slice(0, 8);
  if (!list.length) return null;
  return html`<div class="feed-changes"><div class="feed-change feed-change--props">
    ${list.map((it) => (kind === 'person'
      ? html`<${PersonChip} key=${it.value} name=${it.value} size="sm" />`
      : html`<${Tag} key=${it.value} kind=${kind} value=${it.value} size="sm" class=${it.active === false ? 'is-inactive' : null} />`))}
    ${(items || []).length > list.length ? html`<span class="feed-meta">и ещё ${(items || []).length - list.length}</span>` : null}
  </div></div>`;
}

// ─── one event ───────────────────────────────────────────────────────────────

/**
 * props: ev, dicts, unread, title (current title of the task, or null), gone (task deleted / unknown),
 * stale (the event is from before the latest import: the id then named another task — shown with the event's
 * own snapshot, not linked), today, tick (minute bucket for the relative time). Memoized: a live event
 * re-renders only its own item.
 */
const FeedItem = memo(function FeedItem({ ev, dicts, unread, title, gone, stale, today, tick }) {
  const d = describeEvent(ev, dicts);
  const cat = eventCategory(ev);
  const p = ev.payload || {};
  const taskId = d.taskId;
  const canOpen = !!(taskId && !gone);
  const shownTitle = title || d.taskTitle || '';
  let verb = d.verb;
  let body = null;

  if (ev.type === 'task.updated' && cat === 'updated') {
    const shown = d.changes.filter((c) => c.field !== 'rank' || d.changes.length === 1);
    body = shown.length ? html`<div class="feed-changes">${shown.map((c) => html`<${ChangeRow} key=${c.field} c=${c} today=${today} />`)}</div>` : null;
  } else if (ev.type === 'task.created') {
    body = html`<${CreatedProps} task=${p.task} today=${today} />`;
  } else if (ev.type === 'dict.renamed') {
    const n = Array.isArray(p.tasks) ? p.tasks.length : 0;
    const kind = p.kind;
    verb = `переименовал(а) вариант в справочнике «${KIND_LABELS[kind] || kind}»`;
    const vk = kind === 'person' ? 'person' : 'dict';
    body = html`<div class="feed-changes"><div class="feed-change">
        <${ChangeValue} kind=${vk} field=${kind === 'person' ? 'owner' : kind} value=${p.old} old today=${today} /><${Arrow} />
        <${ChangeValue} kind=${vk} field=${kind === 'person' ? 'owner' : kind} value=${p.new} today=${today} /></div>
      ${n ? html`<div class="feed-change feed-change--tasks"><span class="feed-change-note">Обновлено ${pluralize(n, ['задача', 'задачи', 'задач'])}:</span>
        ${p.tasks.slice(0, 8).map((t) => (stale
          ? html`<span key=${t.id} class="feed-task-link" title=${t.title || ''}>${t.id}</span>`
          : html`<button key=${t.id} type="button" class="link-btn feed-task-link" title=${t.title || ''}
          onClick=${() => openTask(t.id)}>${t.id}</button>`))}${n > 8 ? html`<span class="feed-change-note">и ещё ${n - 8}</span>` : null}</div>` : null}</div>`;
  } else if (ev.type === 'dict.changed' && d.icon !== 'sparkle' && !String(ev.entity_id || '').endsWith(':*')) {
    verb = `изменил(а) справочник «${KIND_LABELS[p.kind] || p.kind}»`;
    body = html`<${DictItemsRow} kind=${p.kind} items=${p.items} />`;
  } else if (ev.type === 'import.done') {
    const s = p.summary || {};
    const bits = [];
    if (Number.isFinite(Number(s.archived)) && s.archived != null) bits.push(`в архиве ${s.archived}`);
    if (s.dicts && s.dicts.person != null) bits.push(pluralize(Number(s.dicts.person), ['участник', 'участника', 'участников']));
    if (s.dicts && s.dicts.stream != null) bits.push(pluralize(Number(s.dicts.stream), ['стрим', 'стрима', 'стримов']));
    body = bits.length ? html`<div class="feed-changes"><div class="feed-change"><span class="feed-change-note">${bits.join(' · ')}</span></div></div>` : null;
  }

  const onClick = (e) => {
    if (!canOpen) return;
    if (e.target.closest && e.target.closest('a, button, input, [role="button"]')) return;
    const sel = typeof window !== 'undefined' && window.getSelection ? String(window.getSelection()) : '';
    if (sel) return; // selecting text is not a click
    openTask(taskId);
  };
  const cls = ['feed-item', unread && 'is-unread', canOpen && 'is-clickable', gone && taskId && 'is-gone'].filter(Boolean).join(' ');
  return html`<article class=${cls} data-seq=${ev.seq} data-event-type=${ev.type} data-category=${cat}
      data-task-id=${canOpen ? taskId : undefined} onClick=${onClick}>
    ${d.actor ? html`<${Avatar} name=${d.actor} size="xl" />` : html`<span class="feed-system-icon emoji" aria-hidden="true">📥</span>`}
    <div class="feed-body">
      <div class="feed-line">
        ${d.actor ? html`<span class="feed-actor">${d.actor}</span> ` : null}<span class="feed-verb"><${EmojiText} text=${verb} /></span>
        ${taskId ? html` ${canOpen
          ? html`<button type="button" class="feed-target link-btn" onClick=${() => openTask(taskId)}
              title="Открыть задачу"><span class="feed-target-id">${taskId}</span> ${shownTitle}</button>`
          : html`<span class=${'feed-target feed-target--gone' + (stale ? ' feed-target--stale' : '')} title=${stale ? 'Событие до импорта: тогда этот ID был у другой задачи' : 'Задача удалена'}><span class="feed-target-id">${taskId}</span> ${shownTitle}</span>`}` : null}
        ${' '}<time class="feed-time" datetime=${ev.ts} title=${formatDateTime(ev.ts)} data-tick=${tick}>${feedTime(ev.ts)}</time>
        ${unread ? html`<span class="sr-only">(новое)</span>` : null}
      </div>
      ${body}
    </div>
  </article>`;
});

// ─── filters ─────────────────────────────────────────────────────────────────

function FilterPills({ actor, mine, type, onChange, people }) {
  const typeLabel = (FEED_TYPES.find((t) => t.id === type) || FEED_TYPES[0]).label;
  const personItems = [
    { key: '*', label: 'Все люди', selected: !actor, onSelect: () => onChange({ actor: null }) },
    { type: 'sep' },
    ...people.map((name) => ({
      key: name, label: name, keywords: name, selected: actor === name,
      iconNode: html`<${Avatar} name=${name} size="md" />`, onSelect: () => onChange({ actor: name }),
    })),
  ];
  const typeItems = FEED_TYPES.map((t) => ({ key: t.id, label: t.label, selected: t.id === type, onSelect: () => onChange({ type: t.id === 'all' ? null : t.id }) }));
  const any = !!(actor || mine || (type && type !== 'all'));
  return html`<div class="filter-pills feed-filters" role="group" aria-label="Фильтры ленты">
    <${MenuButton} className=${'pill' + (actor ? ' pill--active' : '')} items=${personItems} placement="bottom-start" search=${people.length > 6}
      searchPlaceholder="Найти человека…" label=${'Человек: ' + (actor || 'все')}>
      <${UiIcon} name="user" size=${14} /><span class="pill-key">Человек:</span><span class="pill-val">${actor || 'Все'}</span><${UiIcon} name="chevron-down" size=${14} />
    </${MenuButton}>
    <button type="button" class=${'pill' + (mine ? ' pill--active' : '')} aria-pressed=${mine ? 'true' : 'false'} data-filter="mine"
      onClick=${() => onChange({ mine: !mine })}>${mine ? html`<${UiIcon} name="check" size=${14} />` : null}Только мои задачи</button>
    <${MenuButton} className=${'pill' + (type && type !== 'all' ? ' pill--active' : '')} items=${typeItems} placement="bottom-start" label=${'Тип: ' + typeLabel}>
      <${UiIcon} name="filter" size=${14} /><span class="pill-key">Тип:</span><span class="pill-val">${typeLabel}</span><${UiIcon} name="chevron-down" size=${14} />
    </${MenuButton}>
    ${any ? html`<button type="button" class="pill pill--reset" onClick=${() => onChange({ actor: null, mine: false, type: null })}>Сбросить</button>` : null}
  </div>`;
}

// ─── data ────────────────────────────────────────────────────────────────────

function isVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

/**
 * The event list: first page + live prepend + re-sync merge + paging back.
 * → {events|null, error, end, loadingMore, more(), retry()}
 */
function useFeedEvents() {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState(null);
  const [end, setEnd] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  const loaded = useRef(false);
  const buffer = useRef([]);

  useEffect(() => {
    alive.current = true;
    loaded.current = false;
    buffer.current = [];
    setError(null);
    const first = () => {
      const seq = store.getState().seq;
      return actions.getEvents({ before: seq + 1, limit: PAGE_SIZE }).then((r) => {
        if (!alive.current) return;
        const evs = (r && r.events) || [];
        loaded.current = true;
        setEvents((cur) => mergeEvents(mergeEvents(cur || [], buffer.current), evs));
        buffer.current = [];
        if (evs.length < PAGE_SIZE) setEnd(true);
      }, (e) => {
        if (alive.current) setError(e);
      });
    };
    first();
    const offTx = onTx((ev) => {
      if (!alive.current) return;
      if (!loaded.current) { buffer.current.push(ev); return; }
      setEvents((cur) => mergeEvents([ev], cur || []));
    });
    // events between an old and a new snapshot (re-sync after an outage / an import) are not delivered
    // through onTx: merge the newest page again
    const offBoot = onBootstrap(() => {
      if (!alive.current || !loaded.current) return;
      const seq = store.getState().seq;
      actions.getEvents({ before: seq + 1, limit: PAGE_SIZE }).then((r) => {
        if (alive.current) setEvents((cur) => mergeEvents(cur || [], (r && r.events) || []));
      }, () => { /* offline: the live events keep coming once we are back */ });
    });
    return () => { alive.current = false; offTx(); offBoot(); };
  }, [attempt]);

  const more = () => {
    if (loadingMore || end || !events || !events.length) return;
    const oldest = events[events.length - 1].seq;
    setLoadingMore(true);
    actions.getEvents({ before: oldest, limit: PAGE_SIZE }).then((r) => {
      if (!alive.current) return;
      const evs = (r && r.events) || [];
      setEvents((cur) => mergeEvents(cur || [], evs));
      if (evs.length < PAGE_SIZE) setEnd(true);
      setLoadingMore(false);
    }, (e) => {
      if (!alive.current) return;
      setLoadingMore(false);
      actions.toast('Не удалось загрузить события: ' + errorText(e), { kind: 'error' });
    });
  };
  const retry = () => { setEvents(null); setEnd(false); setAttempt((n) => n + 1); };
  return { events, error, end, loadingMore, more, retry };
}

/** Opening the page marks the feed as read; so does every live event while the page is visible. */
function useMarkRead() {
  useEffect(() => {
    let timer = null;
    const mark = (delay) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; if (isVisible()) actions.markFeedRead(); }, delay);
    };
    mark(600);
    const off = onTx(() => mark(1000));
    const onVis = () => { if (isVisible()) mark(300); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      off();
      document.removeEventListener('visibilitychange', onVis);
      if (timer) clearTimeout(timer);
      if (isVisible()) actions.markFeedRead();
    };
  }, []);
}

function useMinuteTick() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);
  return n;
}

// ─── view ────────────────────────────────────────────────────────────────────

export default function View({ route }) {
  const dicts = useDicts();
  const me = useMe();
  const tasks = useTasks();
  const today = useToday();
  const tick = useMinuteTick();
  const meName = me ? me.name : null;
  // unread = teammates' events after the previous visit (captured when the page opened)
  const [since] = useState(() => store.getState().ui.lastVisitSeq);
  const lastImportSeq = useStore((s) => s.lastImportSeq || 0, Object.is);
  const { events, error, end, loadingMore, more, retry } = useFeedEvents();
  useMarkRead();

  const q = route && route.query ? route.query : new URLSearchParams();
  const actor = q.get('actor') || null;
  const mine = q.get('mine') === '1';
  const typeQ = q.get('kind');
  const type = FEED_TYPES.some((t) => t.id === typeQ) ? typeQ : 'all';
  const setFilters = (patch) => setQuery({
    ...('actor' in patch ? { actor: patch.actor } : {}),
    ...('mine' in patch ? { mine: patch.mine ? '1' : null } : {}),
    ...('type' in patch ? { kind: patch.type } : {}),
  });

  const byId = useMemo(() => {
    const m = new Map();
    for (const t of tasks) m.set(t.id, t);
    return m;
  }, [tasks]);
  const people = useMemo(() => {
    const names = dictItems(dicts, 'person').map((p) => p.value);
    if (meName && names.includes(meName)) return [meName, ...names.filter((n) => n !== meName)];
    return names;
  }, [dicts, meName]);

  // a burst of quick edits of one task by one person reads as one item (feed-groups.js, 5 min)
  const shown = useMemo(() => groupQuickEdits(filterEvents(events || [], { actor, mine, type }, {
    meName, ownerOf: (id) => (byId.has(id) ? byId.get(id).owner : undefined),
  })), [events, actor, mine, type, meName, byId]);
  const groups = useMemo(() => groupByDay(shown, today), [shown, today]);
  const peekIds = useMemo(() => {
    const seen = new Set();
    for (const ev of shown) {
      if (isBeforeImport(ev, lastImportSeq)) continue;
      for (const id of eventTaskIds(ev).slice(0, 1)) if (byId.has(id)) seen.add(id);
    }
    return [...seen];
  }, [shown, byId, lastImportSeq]);
  usePeekList(peekIds);

  const filtered = !!(actor || mine || type !== 'all');
  let content;
  if (events == null && error) {
    content = html`<${EmptyState} icon="cloud-off" title="Не удалось загрузить ленту" text=${errorText(error)} actionLabel="Повторить" onAction=${retry} />`;
  } else if (events == null) {
    content = html`<div class="feed-loading"><${Skeleton} lines=${6} /></div>`;
  } else if (!shown.length) {
    content = html`<${EmptyState} icon="inbox" title=${filtered ? 'Нет событий по этим фильтрам' : 'Пока ничего не происходило'}
      text=${filtered && !end ? 'Среди загруженных событий таких нет — можно загрузить более ранние.' : null}
      actionLabel=${filtered ? 'Сбросить фильтры' : null} onAction=${() => setFilters({ actor: null, mine: false, type: null })} />`;
  } else {
    content = html`<div class="feed" aria-label="События" aria-busy=${loadingMore ? 'true' : undefined}>
      ${groups.map((g) => html`<section key=${g.key} class="feed-group" aria-label=${g.label}>
        <h2 class="feed-day">${g.label}</h2>
        ${g.events.map((ev) => {
          const ids = eventTaskIds(ev);
          const tid = ev.type.startsWith('task.') ? ids[0] : null;
          // before the latest import the id named another incarnation: never link it to / retitle it with today's task
          const stale = isBeforeImport(ev, lastImportSeq);
          const t = tid && !stale ? byId.get(tid) : null;
          return html`<${FeedItem} key=${ev.seq} ev=${ev} dicts=${dicts} unread=${isUnread(ev, since, meName)}
            title=${t ? t.title : null} gone=${!!(tid && !t)} stale=${stale} today=${today} tick=${tick} />`;
        })}
      </section>`)}
    </div>`;
  }

  return html`<${Page} icon="🕘" title="Лента" description="Что меняется в задачах команды — в реальном времени." class="feed-page">
    <${FilterPills} actor=${actor} mine=${mine} type=${type} onChange=${setFilters} people=${people} />
    ${content}
    ${events && events.length ? html`<div class="feed-more">
      ${end ? (shown.length ? html`<span class="feed-end">Это все события</span>` : null)
        : html`<button type="button" class="btn btn--ghost feed-more-btn" onClick=${more} disabled=${loadingMore}>
          ${loadingMore ? html`<span class="spinner" aria-hidden="true"></span>` : html`<${UiIcon} name="chevron-down" size=${16} />`}Показать ещё</button>`}
    </div>` : null}
  </${Page}>`;
}
