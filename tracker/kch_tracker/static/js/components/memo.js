/**
 * memo.js — skip re-rendering a component while its props are shallow-equal (preact/compat's `memo`,
 * without pulling compat in). Components rendered in large numbers (table rows / cells, board cards)
 * use it so that one changed task re-renders one row, not the whole table.
 *
 *   import { memo, shallowProps } from '../components/memo.js';
 *   export const Row = memo(function Row({task, columns}) {…});          // default: shallow props
 *   export const Cell = memo(CellImpl, (a, b) => a.task === b.task && …);  // custom equality
 *
 * The wrapped function keeps its own hooks / state (its own updates always render). Pass stable
 * props (the same task object, memoized arrays, no fresh inline objects) or the memo never hits.
 */
import { Component, h } from '../../vendor/preact.module.js';

export function shallowProps(a, b) {
  if (a === b) return true;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is(a[k], b[k])) return false;
  return true;
}

export function memo(fn, equal = shallowProps) {
  class Memo extends Component {
    shouldComponentUpdate(next) { return !equal(this.props, next); }
    render(props) { return h(fn, props); }
  }
  Memo.displayName = 'Memo(' + (fn.displayName || fn.name || 'Component') + ')';
  return Memo;
}
