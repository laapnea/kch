/**
 * era-picker.js — Notion «Сменить обложку» cover gallery with the 12 Taylor Swift eras (NOTION.md §5).
 *
 *   import { EraPicker, CoverPicker, EraPickerButton } from '../components/era-picker.js';
 *
 *   EraPicker({anchor, value, onSelect(eraId), onClose, onPreview?(eraId|null), placement='bottom-end'})
 *       Popover .cover-picker: 4-column grid of cover thumbnails (+ emoji, name, year); hover / keyboard focus
 *       calls onPreview (live preview on the page cover); click / Enter selects. ←→↑↓ move, Esc closes.
 *       On phones it is a bottom sheet (app.css).
 *   CoverPicker = EraPicker (alias)
 *   EraPickerButton({class='btn', label='Сменить обложку', placement, onPreview?})
 *       Button that opens the picker for MY era and applies it with actions.setMyEra (optimistic, everyone
 *       sees it via the person dict event).
 */
import { html, useRef, useState, useEffect } from '../lib/h.js';
import { useMe } from '../core/store.js';
import * as actions from '../core/actions.js';
import { ERA_STYLE_LIST } from '../core/notion.js';
import { Popover, usePopover } from './menu.js';

export function EraPicker({ anchor, value = null, onSelect, onClose, onPreview, placement = 'bottom-end' }) {
  const gridRef = useRef(null);
  const [focus, setFocus] = useState(Math.max(0, ERA_STYLE_LIST.findIndex((e) => e.id === value)));
  const move = (i) => {
    const n = ERA_STYLE_LIST.length;
    const j = (i + n) % n;
    setFocus(j);
    const b = gridRef.current && gridRef.current.querySelectorAll('.cover-option')[j];
    if (b) { b.focus(); if (onPreview) onPreview(ERA_STYLE_LIST[j].id); }
  };
  const onKeyDown = (e) => {
    const cols = window.matchMedia && window.matchMedia('(max-width: 899px)').matches ? 2 : 4;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (step) { e.preventDefault(); move(focus + step); }
  };
  const close = (r) => { if (onPreview) onPreview(null); if (onClose) onClose(r); };
  useEffect(() => {
    // the grid lives in the popover portal (rendered in a layout effect, so it exists by now)
    const b = gridRef.current && gridRef.current.querySelectorAll('.cover-option')[focus];
    if (b) b.focus({ preventScroll: true });
  }, []);
  return html`<${Popover} anchor=${anchor} onClose=${close} placement=${placement} className="popover cover-picker" label="Обложка страницы" autoFocus=${false}>
    <div class="cover-picker-head"><div class="view-tabs" role="tablist"><span class="view-tab is-active" role="tab" aria-selected="true">Эпохи</span></div>
      <span class="spacer"></span><span class="cover-picker-hint muted">${value ? 'Сейчас: ' + ((ERA_STYLE_LIST.find((e) => e.id === value) || {}).label || '') : ''}</span></div>
    <div class="cover-picker-body">
      <div class="cover-picker-section">Обложка, иконка, шрифт и цвет страницы — видно всей команде</div>
      <div class="cover-grid" role="listbox" aria-label="Эпохи" ref=${gridRef} onKeyDown=${onKeyDown}
        onPointerLeave=${() => onPreview && onPreview(null)}>
        ${ERA_STYLE_LIST.map((e, i) => html`<button key=${e.id} type="button" role="option" aria-selected=${e.id === value ? 'true' : 'false'}
          class=${'cover-option' + (e.id === value ? ' is-selected' : '')} data-era-option=${e.id} tabindex=${i === focus ? '0' : '-1'}
          onPointerEnter=${() => onPreview && onPreview(e.id)} onFocus=${() => { setFocus(i); if (onPreview) onPreview(e.id); }}
          onClick=${() => { if (onSelect) onSelect(e.id); close('select'); }}>
          <span class="cover-thumb" data-era=${e.id} aria-hidden="true"></span>
          <span class="cover-name" title=${e.name}><span class="emoji">${e.icon}</span><span>${e.short || e.name}</span></span>
          <span class="cover-year">${e.year}</span>
        </button>`)}
      </div>
    </div>
  </${Popover}>`;
}

export const CoverPicker = EraPicker;

export function EraPickerButton({ class: cls = 'btn', label = 'Сменить обложку', placement = 'bottom-end', onPreview }) {
  const me = useMe();
  const pop = usePopover();
  if (!me) return null;
  return html`<button type="button" ref=${pop.anchorRef} class=${cls} aria-haspopup="dialog" aria-expanded=${pop.open ? 'true' : 'false'}
    onClick=${pop.toggle}>${label}</button>
    ${pop.open ? html`<${EraPicker} anchor=${pop.anchorRef} value=${me.era} placement=${placement} onPreview=${onPreview}
      onSelect=${(id) => actions.setMyEra(id)} onClose=${pop.close} />` : null}`;
}
