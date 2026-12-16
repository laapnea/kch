/**
 * menu.js — floating surfaces of the Notion shell: Portal, the overlay layer stack, Popover, Menu
 * (Notion menu: 28 px items with icons, keyboard navigation, optional search field), MenuButton.
 *
 *   import { Portal, Popover, Menu, MenuButton, usePopover, useLayer, useFocusTrap, useFocusReturn,
 *            focusables } from '../components/menu.js';
 *
 * Portal({children, scope?: Element, into?: Element})
 *     Renders children into a <div class="kch-portal"> appended to <body> (overlays must never live
 *     inside .main-scroll, see app.css). Context is bridged. `scope`: the element the overlay belongs to —
 *     its closest [data-theme]/[data-era] attributes are copied, so a menu opened on a dark-era person
 *     page renders dark.
 *
 * Layer stack (one global keydown / pointerdown handler):
 *     useLayer({onEscape, onOutside, contains(target), modal}, active=true)
 *     Esc calls onEscape of the TOP-MOST layer only; a pointerdown outside a layer calls its onOutside
 *     (layers above the clicked one close; a modal layer stops the walk). Popover/Menu/QuickFind/
 *     ConflictDialog/SidePeek all register — views get correct Esc behaviour for free.
 *
 * Popover({anchor, onClose, placement='bottom-start', offset=4, className='popover', role='dialog',
 *          label, minWidth, matchWidth=false, autoFocus=true, restoreFocus=true, closeOnOutside=true,
 *          style, id, sheet, children})
 *     anchor: Element | ref {current} | DOMRect-like {left,top,width,height} | {x, y} point.
 *     Fixed-positioned next to the anchor, flips/clamps inside the viewport (ui-helpers.placePopover),
 *     follows scroll/resize, closes on Esc / outside click / when the anchor disappears.
 *     placement 'over' covers the anchor (Notion property editors).
 *     sheet: undefined → automatic: on phones (SHEET_QUERY, < 900 px) the popover is a Notion-mobile
 *     BOTTOM SHEET (.popover--sheet: full width, grab handle, dimmed .sheet-scrim that closes on tap);
 *     true / false force it. On touch devices (pointer: coarse) search fields are not auto-focused.
 *     onClose(reason) — reason: 'escape' | 'outside' | 'select' | 'anchor' | 'blur'.
 *
 * Menu({items, search=false, searchPlaceholder='Поиск…', emptyText='Ничего не найдено', onClose,
 *       label, header, footer, searchVariant='menu'|'editor', searchPrefix, query, onQueryChange,
 *       onEnterQuery(query), autoFocus=true})
 *     Content of a menu (put it inside <Popover className="menu">, or use MenuButton). items:
 *       {type:'section', label} · {type:'sep'} · {type:'custom', node} (not selectable) ·
 *       {key?, label (string|vnode), icon (ui-icon name) | emoji | iconNode, desc, hint, danger, selected
 *        (✓ on the right), checked (checkbox look; role menuitemcheckbox), toggle (switch look, uses checked),
 *        disabled, keepOpen, keywords (search text), href / download / target (renders <a>), title,
 *        onSelect(event)}
 *     Keyboard: ↑ ↓ Home End move, Enter (and Space without a search field) selects, Esc closes (layer).
 *
 * MenuButton({items | () => items, icon='more-horizontal', label (aria), title, className='icon-btn',
 *             children, placement='bottom-end', menuClass, search, searchPlaceholder, header, footer,
 *             disabled, onOpenChange})
 *     A button that toggles a Popover+Menu (aria-haspopup / aria-expanded).
 *
 * usePopover() → {open, anchorRef, setOpen, toggle, close, show}   (trigger helper)
 * useFocusTrap(ref, active)  — Tab / Shift+Tab cycle inside ref while active.
 * useFocusReturn(active)     — remembers the focused element when `active` turns on, restores it after.
 */
import { html, h, render, useState, useEffect, useLayoutEffect, useRef, useMemo, useId } from '../lib/h.js';
import { UiIcon } from './ui-icons.js';
import { placePopover } from './ui-helpers.js';

const hasDom = typeof document !== 'undefined';

function mq(q) {
  try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(q).matches; } catch (e) { return false; }
}
/** Phone layout (< 900 px): popovers become bottom sheets. */
export const SHEET_QUERY = '(max-width: 899px)';
export function isSheetViewport() { return mq(SHEET_QUERY); }
/** Touch-first device: do not auto-focus search fields (the on-screen keyboard would cover the list). */
export function isCoarsePointer() { return mq('(pointer: coarse)'); }

// ─── focus helpers ───────────────────────────────────────────────────────────

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), '
  + 'textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function focusables(root) {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.hasAttribute('inert') && (el.offsetParent !== null || el === document.activeElement));
}

export function useFocusTrap(ref, active = true) {
  useEffect(() => {
    if (!active || !hasDom) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Tab') return;
      const root = ref.current;
      if (!root || !root.contains(document.activeElement)) return;
      const list = focusables(root);
      if (!list.length) { e.preventDefault(); return; }
      const first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [active]);
}

export function useFocusReturn(active = true) {
  const prev = useRef(null);
  useLayoutEffect(() => {
    if (!active || !hasDom) return undefined;
    prev.current = document.activeElement;
    return () => {
      const el = prev.current;
      prev.current = null;
      // restore only if the focus would otherwise be lost (inside the closing overlay / on <body>)
      setTimeout(() => {
        const cur = document.activeElement;
        if (el && el.isConnected && typeof el.focus === 'function' && (!cur || cur === document.body || !cur.isConnected)) {
          try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
      }, 0);
    };
  }, [active]);
}

// ─── layer stack ─────────────────────────────────────────────────────────────

const layers = [];
let installed = false;

function installLayerHandlers() {
  if (installed || !hasDom) return;
  installed = true;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    const top = layers[layers.length - 1];
    if (!top || !top.ref.current.onEscape) return;
    e.preventDefault();
    top.ref.current.onEscape(e);
  });
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    for (const L of layers.slice().reverse()) {
      const cfg = L.ref.current;
      let inside = false;
      try { inside = !!(cfg.contains && cfg.contains(t)); } catch (err) { inside = false; }
      if (inside) break;
      // clicks inside ANOTHER overlay portal that sits above do not count as outside of lower layers
      if (cfg.modal) break;
      if (cfg.onOutside) cfg.onOutside(e);
      else break;
    }
  }, true);
}

/** Register an overlay layer while `active` (cfg is read live: pass fresh callbacks each render). */
export function useLayer(cfg, active = true) {
  const ref = useRef(cfg);
  ref.current = cfg;
  useEffect(() => {
    if (!active) return undefined;
    installLayerHandlers();
    const entry = { ref };
    layers.push(entry);
    return () => {
      const i = layers.indexOf(entry);
      if (i >= 0) layers.splice(i, 1);
    };
  }, [active]);
}

/** Number of open layers (tests / global shortcuts: ignore ⌘K while a modal is open…). */
export function layerCount() { return layers.length; }

// ─── portal ──────────────────────────────────────────────────────────────────

function ContextBridge(props) {
  this.getChildContext = () => props.context;
  return props.children;
}

function applyScope(host, scopeEl) {
  let src = null;
  if (scopeEl && scopeEl.closest) {
    src = scopeEl.closest('[data-theme]:not(html), [data-era]:not(html)');
  }
  for (const a of ['data-theme', 'data-era']) {
    const v = src ? src.getAttribute(a) : null;
    if (v) host.setAttribute(a, v); else host.removeAttribute(a);
  }
}

export function Portal(props, context) {
  const hostRef = useRef(null);
  if (!hostRef.current && hasDom) {
    const d = document.createElement('div');
    d.className = 'kch-portal';
    hostRef.current = d;
  }
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    (props.into || document.body).appendChild(host);
    return () => {
      render(null, host);
      host.remove();
    };
  }, []);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    applyScope(host, props.scope || null);
    render(h(ContextBridge, { context }, props.children), host);
  });
  return null;
}

// ─── popover ─────────────────────────────────────────────────────────────────

function anchorElement(anchor) {
  if (!anchor) return null;
  if (hasDom && anchor instanceof Element) return anchor;
  if (anchor.current && hasDom && anchor.current instanceof Element) return anchor.current;
  return null;
}

function anchorRect(anchor) {
  const el = anchorElement(anchor);
  if (el) return el.getBoundingClientRect();
  if (anchor && typeof anchor.getBoundingClientRect === 'function') return anchor.getBoundingClientRect();
  if (anchor && Number.isFinite(anchor.x) && !Number.isFinite(anchor.left)) {
    return { left: anchor.x, top: anchor.y, right: anchor.x, bottom: anchor.y, width: 0, height: 0 };
  }
  if (anchor && Number.isFinite(anchor.left)) {
    const w = anchor.width || 0, hgt = anchor.height || 0;
    return { left: anchor.left, top: anchor.top, right: anchor.right ?? anchor.left + w, bottom: anchor.bottom ?? anchor.top + hgt, width: w, height: hgt };
  }
  return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
}

export function Popover(props) {
  const el = anchorElement(props.anchor);
  return html`<${Portal} scope=${el}><${PopoverBox} ...${props} /></${Portal}>`;
}


function PopoverBox({
  anchor, onClose, placement = 'bottom-start', offset = 4, className = 'popover', role = 'dialog', label,
  minWidth, matchWidth = false, autoFocus = true, restoreFocus = true, closeOnOutside = true, style, id, children,
  sheet: sheetProp,
}) {
  const boxRef = useRef(null);
  const scrimRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = (reason) => { if (closeRef.current) closeRef.current(reason); };
  // phones: a bottom sheet over a dimmed scrim instead of a small anchored popover (decided at mount)
  const [sheet] = useState(() => (sheetProp != null ? !!sheetProp : isSheetViewport()));
  useFocusReturn(restoreFocus);

  const position = () => {
    const box = boxRef.current;
    if (!box) return;
    const aEl = anchorElement(anchor);
    if (aEl && !aEl.isConnected) { close('anchor'); return; }
    if (sheet) { box.style.visibility = 'visible'; box.dataset.placement = 'sheet'; return; }
    const rect = anchorRect(anchor);
    if (matchWidth) box.style.minWidth = Math.round(rect.width) + 'px';
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const p = placePopover(rect, { width: box.offsetWidth, height: box.offsetHeight }, { width: vw, height: vh }, { placement, offset });
    box.style.left = p.left + 'px';
    box.style.top = p.top + 'px';
    box.style.maxHeight = p.maxHeight + 'px';
    box.style.visibility = 'visible';
    box.dataset.placement = p.placement;
  };

  useLayoutEffect(() => {
    position();
    if (autoFocus) {
      const box = boxRef.current;
      // touch: focus the sheet itself, not its search field (no keyboard sliding over the options)
      const target = box && !isCoarsePointer() && (box.querySelector('[data-autofocus]') || box.querySelector('input:not([type="checkbox"]), textarea'));
      try { (target || box).focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }, []);
  useLayoutEffect(() => { position(); });

  useEffect(() => {
    let raf = 0;
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(position); };
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    let ro = null;
    if (typeof ResizeObserver === 'function' && boxRef.current) {
      ro = new ResizeObserver(schedule);
      ro.observe(boxRef.current);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      if (ro) ro.disconnect();
    };
  }, []);

  useLayer({
    onEscape: () => close('escape'),
    onOutside: closeOnOutside ? () => close('outside') : null,
    contains: (t) => {
      const box = boxRef.current;
      const aEl = anchorElement(anchor);
      // the sheet scrim closes on CLICK (not pointerdown): no tap falls through to what lies beneath
      const scrim = scrimRef.current;
      return !!((box && box.contains(t)) || (aEl && aEl.contains(t)) || (scrim && scrim === t));
    },
  });

  if (sheet) {
    const sst = { visibility: 'hidden', ...(style || null) };
    return html`<div ref=${scrimRef} class="sheet-scrim" aria-hidden="true" onClick=${() => { if (closeOnOutside) close('outside'); }}></div>
      <div ref=${boxRef} id=${id} class=${className + ' popover--sheet'} role=${role} aria-label=${label} aria-modal="true" tabindex="-1" style=${sst}>
        <div class="sheet-handle" aria-hidden="true"></div>${children}</div>`;
  }
  const st = { position: 'fixed', left: '0px', top: '0px', visibility: 'hidden', ...(minWidth ? { minWidth: minWidth + 'px' } : null), ...(style || null) };
  return html`<div ref=${boxRef} id=${id} class=${className} role=${role} aria-label=${label} tabindex="-1" style=${st}>${children}</div>`;
}

// ─── menu ────────────────────────────────────────────────────────────────────

function textOf(node) {
  if (node == null || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (node.props) return textOf(node.props.children);
  return '';
}

function fold(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е'); }

function isSelectable(it) {
  return it && !it.type && !it.disabled;
}

/** Visible items after search filtering (sections without items and doubled separators dropped). */
function filterItems(items, query) {
  const q = fold(query).trim();
  const src = (items || []).filter(Boolean);
  const kept = q ? src.filter((it) => it.type === 'section' || it.type === 'sep' || it.type === 'custom'
    || fold((it.keywords || '') + ' ' + textOf(it.label)).includes(q)) : src;
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    const it = kept[i];
    if (it.type === 'section') {
      // a section survives only if an item (not a separator) follows before the next section
      let has = false;
      for (let j = i + 1; j < kept.length && kept[j].type !== 'section'; j++) {
        if (kept[j].type !== 'sep') { has = true; break; }
      }
      if (!has) continue;
    } else if (it.type === 'sep') {
      const prev = out[out.length - 1];
      if (q || !prev || prev.type === 'sep' || prev.type === 'section') continue;
    }
    out.push(it);
  }
  while (out.length && (out[out.length - 1].type === 'sep' || out[out.length - 1].type === 'section')) out.pop();
  return out;
}

function ItemIcon({ it }) {
  if (it.iconNode) return html`<span class="menu-icon">${it.iconNode}</span>`;
  if (it.checked !== undefined && !it.toggle && !it.radio) {
    return html`<span class="menu-icon"><span class=${'checkbox' + (it.checked ? ' is-checked' : '')} aria-hidden="true"></span></span>`;
  }
  if (it.emoji) return html`<span class="menu-icon emoji">${it.emoji}</span>`;
  if (it.icon) return html`<span class="menu-icon"><${UiIcon} name=${it.icon} size=${18} /></span>`;
  return null;
}

export function Menu({
  items, search = false, searchPlaceholder = 'Поиск…', emptyText = 'Ничего не найдено', onClose, label,
  header, footer, searchVariant = 'menu', searchPrefix = null, query: controlled, onQueryChange, onEnterQuery,
  autoFocus = true,
}) {
  const baseId = useId();
  const [ownQuery, setOwnQuery] = useState('');
  const query = controlled != null ? controlled : ownQuery;
  const setQuery = (v) => { if (onQueryChange) onQueryChange(v); if (controlled == null) setOwnQuery(v); };
  const list = useMemo(() => filterItems(typeof items === 'function' ? items() : items, search ? query : ''), [items, query, search]);
  const selectable = list.filter(isSelectable);
  const initial = Math.max(0, selectable.findIndex((it) => it.selected || it.checked === true));
  const [active, setActive] = useState(search ? 0 : (selectable.some((it) => it.selected) ? initial : 0));
  const rootRef = useRef(null);
  const lastPointer = useRef(null);

  useEffect(() => { if (search) setActive(0); }, [query]);
  const act = Math.min(active, Math.max(0, selectable.length - 1));

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const el = root.querySelector('[data-menu-index="' + act + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }, [act, list]);

  useLayoutEffect(() => {
    if (!autoFocus) return;
    const root = rootRef.current;
    if (!root) return;
    const input = isCoarsePointer() ? null : root.querySelector('input');
    try { (input || root).focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }, []);

  const choose = (it, e) => {
    if (!it || it.disabled) return;
    if (it.href) {
      // anchors navigate / download by themselves (keyboard: click them); close after the default action
      if (e && e.type === 'keydown') {
        const a = rootRef.current && rootRef.current.querySelector('[data-menu-index="' + selectable.indexOf(it) + '"]');
        if (a) a.click();
        return;
      }
      if (it.onSelect) it.onSelect(e);
      if (!it.keepOpen && onClose) setTimeout(() => onClose('select'), 0);
      return;
    }
    if (it.onSelect) it.onSelect(e);
    if (!it.keepOpen && onClose) onClose('select');
  };

  const onKeyDown = (e) => {
    if (e.isComposing) return;
    const n = selectable.length;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); if (n) setActive((act + 1) % n); break;
      case 'ArrowUp': e.preventDefault(); if (n) setActive((act - 1 + n) % n); break;
      case 'Home': if (!search) { e.preventDefault(); setActive(0); } break;
      case 'End': if (!search) { e.preventDefault(); setActive(Math.max(0, n - 1)); } break;
      case 'Enter':
        e.preventDefault();
        if (n) choose(selectable[act], e);
        else if (onEnterQuery) onEnterQuery(query);
        break;
      case ' ':
        if (!search || e.target.tagName !== 'INPUT') { e.preventDefault(); if (n) choose(selectable[act], e); }
        break;
      default:
    }
  };

  let si = -1;
  const rows = list.map((it, i) => {
    if (it.type === 'section') return html`<div class="menu-section" key=${'s' + i} role="presentation">${it.label}</div>`;
    if (it.type === 'sep') return html`<div class="menu-sep" key=${'p' + i} role="separator"></div>`;
    if (it.type === 'custom') return html`<div key=${'c' + i} class=${it.className || ''}>${it.node}</div>`;
    const selectableItem = isSelectable(it);
    if (selectableItem) si += 1;
    const idx = selectableItem ? si : -1;
    const isActive = selectableItem && idx === act;
    const cls = ['menu-item', isActive && 'is-active', it.selected && 'is-selected', it.danger && 'menu-item--danger',
      it.desc && 'menu-item--tall', it.className].filter(Boolean).join(' ');
    const role = it.checked !== undefined ? (it.radio ? 'menuitemradio' : 'menuitemcheckbox') : 'menuitem';
    const content = html`
      <${ItemIcon} it=${it} />
      <span class="menu-label">${it.label}${it.desc ? html`<span class="menu-desc">${it.desc}</span>` : null}</span>
      ${it.hint ? html`<span class="menu-hint kbd">${it.hint}</span>` : null}
      ${it.toggle ? html`<span class=${'switch-track' + (it.checked ? ' is-on' : '')} aria-hidden="true"></span>` : null}
      ${it.selected ? html`<span class="menu-check"><${UiIcon} name="check" size=${16} /></span>` : null}`;
    const common = {
      key: it.key || i,
      id: `${baseId}-${idx}`,
      class: cls,
      role,
      title: it.title,
      'data-menu-index': idx,
      'aria-disabled': it.disabled ? 'true' : undefined,
      'aria-checked': it.checked !== undefined ? String(!!it.checked) : undefined,
      tabindex: '-1',
      onPointerMove: (e) => {
        const p = lastPointer.current;
        if (p && p.x === e.clientX && p.y === e.clientY) return;
        lastPointer.current = { x: e.clientX, y: e.clientY };
        if (selectableItem && idx !== act) setActive(idx);
      },
      onClick: (e) => { if (!it.href) e.preventDefault(); choose(it, e); },
    };
    if (it.href) {
      return h('a', { ...common, href: it.href, download: it.download, target: it.target, rel: it.target ? 'noopener' : undefined }, content);
    }
    return h('button', { ...common, type: 'button' }, content);
  });

  const activeId = selectable.length ? `${baseId}-${act}` : undefined;
  const input = search ? (searchVariant === 'editor'
    ? html`<div class="editor-input">${searchPrefix}<input type="text" value=${query} placeholder=${searchPlaceholder}
        aria-label=${label || searchPlaceholder} aria-activedescendant=${activeId} aria-autocomplete="list" autocomplete="off"
        onInput=${(e) => setQuery(e.currentTarget.value)} /></div>`
    : html`<div class="menu-search"><input type="text" value=${query} placeholder=${searchPlaceholder}
        aria-label=${label || searchPlaceholder} aria-activedescendant=${activeId} aria-autocomplete="list" autocomplete="off"
        onInput=${(e) => setQuery(e.currentTarget.value)} /></div>`) : null;

  return html`<div class="menu-inner" ref=${rootRef} role="menu" aria-label=${label} tabindex="-1"
      aria-activedescendant=${search ? undefined : activeId} onKeyDown=${onKeyDown}>
    ${input}${header}
    ${rows}
    ${!selectable.length && !list.some((x) => x.type === 'custom') ? html`<div class="menu-empty">${emptyText}</div>` : null}
    ${footer ? html`<div class="menu-footer">${footer}</div>` : null}
  </div>`;
}

// ─── triggers ────────────────────────────────────────────────────────────────

export function usePopover() {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef(null);
  return {
    open,
    anchorRef,
    setOpen,
    toggle: () => setOpen((o) => !o),
    show: () => setOpen(true),
    close: () => setOpen(false),
  };
}

export function MenuButton({
  items, icon = 'more-horizontal', label, title, className = 'icon-btn', children, placement = 'bottom-end',
  menuClass = '', search = false, searchPlaceholder, header, footer, disabled = false, onOpenChange, emptyText,
}) {
  const pop = usePopover();
  const set = (v) => { pop.setOpen(v); if (onOpenChange) onOpenChange(v); };
  return html`
    <button type="button" ref=${pop.anchorRef} class=${className + (pop.open ? ' is-open' : '')} title=${title}
      aria-label=${label || title} aria-haspopup="menu" aria-expanded=${pop.open ? 'true' : 'false'} disabled=${disabled}
      onClick=${() => set(!pop.open)}>
      ${children || html`<${UiIcon} name=${icon} size=${18} />`}
    </button>
    ${pop.open ? html`<${Popover} anchor=${pop.anchorRef} placement=${placement} className=${'menu ' + menuClass}
        role="presentation" onClose=${() => set(false)}>
        <${Menu} items=${typeof items === 'function' ? items() : items} search=${search} searchPlaceholder=${searchPlaceholder}
          header=${header} footer=${footer} label=${label || title} emptyText=${emptyText} onClose=${() => set(false)} />
      </${Popover}>` : null}`;
}
