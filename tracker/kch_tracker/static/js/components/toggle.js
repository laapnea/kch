/**
 * toggle.js — Notion switch.
 *
 *   import { Toggle } from '../components/toggle.js';
 *   Toggle({checked, onChange(checked, event), label?, disabled?, id?, title?, class?})
 *       <label class="switch"><input type="checkbox" role="switch" class="switch-input">
 *       <span class="switch-track"></span><span>label</span></label>   (Space toggles, visible focus ring)
 */
import { html } from '../lib/h.js';

export function Toggle({ checked = false, onChange, label = null, disabled = false, id, title, class: cls, ariaLabel }) {
  return html`<label class=${['switch', cls].filter(Boolean).join(' ')} title=${title}>
    <input type="checkbox" role="switch" class="switch-input" id=${id} checked=${!!checked} disabled=${disabled}
      aria-checked=${checked ? 'true' : 'false'} aria-label=${label ? undefined : (ariaLabel || title)}
      onChange=${(e) => onChange && onChange(e.currentTarget.checked, e)} />
    <span class="switch-track" aria-hidden="true"></span>
    ${label != null ? html`<span>${label}</span>` : null}
  </label>`;
}
