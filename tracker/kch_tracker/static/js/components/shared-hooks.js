/**
 * shared-hooks.js — cheap hooks for components mounted in large numbers (table cells, cards).
 *
 *   import { useSharedToday } from '../components/shared-hooks.js';
 *   useSharedToday() → 'YYYY-MM-DD' (local). Same contract as store.useToday(), but ONE timer for all
 *       subscribers instead of one setInterval per component (a table has hundreds of cells).
 */
import { useState, useEffect } from '../lib/h.js';
import { todayISO } from '../core/model.js';

let today = todayISO();
const subs = new Set();
let timer = null;

function tick() {
  const d = todayISO();
  if (d === today) return;
  today = d;
  for (const fn of [...subs]) fn(d);
}

export function useSharedToday() {
  const [t, setT] = useState(today);
  useEffect(() => {
    subs.add(setT);
    if (!timer) timer = setInterval(tick, 60000);
    tick();
    if (t !== today) setT(today);
    return () => {
      subs.delete(setT);
      if (!subs.size && timer) { clearInterval(timer); timer = null; }
    };
  }, []);
  return t;
}
