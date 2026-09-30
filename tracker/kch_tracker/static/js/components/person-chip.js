/**
 * person-chip.js — people: era-accent avatars, presence dots, chips, stacks (NOTION.md §5: avatars and
 * presence dots use the person's era accent everywhere).
 *
 *   import { Avatar, PersonChip, AvatarStack, useOnline } from '../components/person-chip.js';
 *
 *   Avatar({name, size='md'|'sm'|'lg'|'xl'|'xxl', presence=false|true|'auto', title, class})
 *       <span class="avatar avatar--<accent> avatar--<size>">А</span>; accent = notion ERA_STYLES[era].accent
 *       (my own avatar follows my optimistic era at once). presence 'auto' → a dot while that person is online.
 *   PersonChip({name, size='md', link=false, presence=false, class, empty=null})
 *       avatar + name; link → <a href="#/people/<name>"> (person page). null name → `empty`.
 *   AvatarStack({names, max=4, size='lg', tip?, suffix?})  overlapping avatars with a CSS tooltip
 *       («Андрей, Юля сейчас здесь»).
 *   useOnline(name) → boolean (presence)
 */
import { html } from '../lib/h.js';
import { useOnline as useOnlineShared } from '../core/store.js';
import { initials, avatarClass } from '../core/notion.js';
import { personHref } from '../core/router.js';
import { usePersonStyle } from './theme.js';
import { presenceTip } from './ui-helpers.js';

const SIZE_CLASS = { sm: 'avatar--sm', md: '', lg: 'avatar--lg', xl: 'avatar--xl', xxl: 'avatar--xxl' };

export function useOnline(name) {
  return useOnlineShared(name || null); // one shared presence check for all avatars (store.js)
}

export function Avatar({ name, size = 'md', presence = false, title, class: cls, className }) {
  const style = usePersonStyle(name);
  const online = useOnline(presence === 'auto' ? name : null);
  const showDot = presence === true || (presence === 'auto' && online);
  const c = [avatarClass(style.accent), SIZE_CLASS[size] || '', cls, className].filter(Boolean).join(' ');
  return html`<span class=${c} title=${title} aria-hidden=${title ? undefined : 'true'} data-person=${name}>${initials(name)}${showDot
    ? html`<span class=${'presence-dot presence-dot--' + style.accent}></span>` : null}</span>`;
}

export function PersonChip({ name, size = 'md', link = false, presence = false, class: cls, className, empty = null }) {
  if (!name) return empty;
  const inner = html`<${Avatar} name=${name} size=${size} presence=${presence} /><span class="person-chip-name">${name}</span>`;
  const c = ['person-chip', cls, className].filter(Boolean).join(' ');
  if (link) {
    return html`<a class=${c} href=${personHref(name)} onClick=${(e) => e.stopPropagation()}>${inner}</a>`;
  }
  return html`<span class=${c}>${inner}</span>`;
}

export function AvatarStack({ names, max = 4, size = 'lg', tip, suffix = 'сейчас здесь', class: cls }) {
  const list = (names || []).filter(Boolean);
  if (!list.length) return null;
  const shown = list.slice(0, max);
  const more = list.length - shown.length;
  const text = tip || presenceTip(list, { suffix });
  return html`<div class=${['avatar-stack has-tip', cls].filter(Boolean).join(' ')} data-tip=${text} role="img" aria-label=${text} tabindex="0">
    ${shown.map((n) => html`<${Avatar} key=${n} name=${n} size=${size} />`)}
    ${more > 0 ? html`<span class="avatar-stack-more">+${more}</span>` : null}
  </div>`;
}
