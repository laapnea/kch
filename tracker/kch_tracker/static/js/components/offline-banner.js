/**
 * offline-banner.js — «you are looking at the copy saved on this device» (offline start; core/snapshot.js, sync.js).
 *
 *   import { OfflineBanner, useShownSnapshot, offlineBannerText } from '../components/offline-banner.js';
 *
 *   OfflineBanner()  App renders it under the topbar. Nothing unless sync.js shows the device copy
 *       (markSnapshotShown); then .banner.offline-banner[role=status][data-offline-copy]:
 *       «Нет связи с сервером. Показаны данные, сохранённые на этом устройстве сегодня в 14:02. …» + «Повторить».
 *       Disappears by itself with the first live bootstrap.
 *   useShownSnapshot() → {user, savedAt} | null
 *   offlineBannerText({savedAt, pending, now}) → {title, copy, more, pending, text}   PURE (node-tested)
 */
import { html, useState, useEffect } from '../lib/h.js';
import { useStore } from '../core/store.js';
import { retryNow } from '../core/sync.js';
import { shownSnapshot, onSnapshotShown } from '../core/snapshot.js';
import { atText } from './ui-helpers.js';
import { pendingText } from './format.js';
import { UiIcon } from './ui-icons.js';

export function useShownSnapshot() {
  const [v, setV] = useState(shownSnapshot);
  useEffect(() => {
    setV(shownSnapshot());
    return onSnapshotShown(setV);
  }, []);
  return v;
}

export function offlineBannerText({ savedAt, pending = 0, now = Date.now() }) {
  const when = atText(savedAt, now);
  const p = pendingText(pending);
  const copy = when ? `Показаны данные, сохранённые на этом устройстве ${when}.` : 'Показаны данные, сохранённые на этом устройстве.';
  const more = 'Изменения сохранятся здесь и отправятся, когда связь вернётся.';
  return { title: 'Нет связи с сервером', copy, more, pending: p ? `${p}.` : '', text: `${copy} ${more}${p ? ` ${p}.` : ''}` };
}

const selPending = (s) => s.pending.length;

export function OfflineBanner() {
  const shown = useShownSnapshot();
  const pending = useStore(selPending, Object.is);
  if (!shown) return null;
  const t = offlineBannerText({ savedAt: shown.savedAt, pending });
  return html`<div class="banner banner--yellow offline-banner" role="status" aria-live="polite" data-offline-copy="">
    <${UiIcon} name="cloud-off" size=${18} class="offline-banner-icon" />
    <div class="offline-banner-text"><b>${t.title}.</b> ${t.copy}
      <span class="offline-banner-more"> ${t.more}</span>${t.pending ? html` <span class="offline-banner-pending">${t.pending}</span>` : null}</div>
    <button type="button" class="btn btn--sm offline-banner-retry" onClick=${() => retryNow()}>Повторить</button>
  </div>`;
}
