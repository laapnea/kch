/**
 * checkbox.js — Notion blue checkbox.
 *
 *   import { Checkbox } from '../components/checkbox.js';
 *   Checkbox({checked, onChange(checked, event), label?, disabled?, id?, ariaLabel?, class?, onClick?})
 *       <input type="checkbox" class="checkbox"> (wrapped in a <label class="checkbox-label"> when label is given)
 */
import { html } from '../lib/h.js';

export function Checkbox({ checked = false, onChange, label = null, disabled = false, id, ariaLabel, class: cls, onClick }) {
  const input = html`<input type="checkbox" class=${['checkbox', cls].filter(Boolean).join(' ')} id=${id} checked=${!!checked}
    disabled=${disabled} aria-label=${label ? undefined : ariaLabel} onClick=${onClick}
    onChange=${(e) => onChange && onChange(e.currentTarget.checked, e)} />`;
  if (label == null) return input;
  return html`<label class="checkbox-label">${input}<span>${label}</span></label>`;
}
