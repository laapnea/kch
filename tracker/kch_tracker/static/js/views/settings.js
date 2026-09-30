/**
 * views/settings.js — «Настройки» (#/settings). SHELL STUB: profile (era cover), appearance (theme, full width),
 * about; the settings view agent replaces this file. Keep: export default function View({route}).
 */
import { html } from '../lib/h.js';
import { useMe, useUi, setUi, useConn, useStore } from '../core/store.js';
import { sync } from '../core/sync.js';
import * as actions from '../core/actions.js';
import { eraStyle } from '../core/notion.js';
import { Page } from '../components/page.js';
import { Avatar } from '../components/person-chip.js';
import { Toggle } from '../components/toggle.js';
import { EraPickerButton } from '../components/era-picker.js';
import { connectionText } from '../components/connection-status.js';

const THEMES = [['light', 'Светлая'], ['dark', 'Тёмная'], ['system', 'Как в системе']];

export default function View() {
  const me = useMe();
  const ui = useUi();
  const conn = useConn();
  const version = useStore((s) => s.version, Object.is);
  const st = eraStyle(me && me.era);
  const theme = ui.themeChosen ? ui.theme : 'system';
  return html`<${Page} icon="⚙️" title="Настройки">
    <div class="settings-stub">
      <section class="settings-section" aria-labelledby="set-profile"><h2 class="settings-section-title" id="set-profile">Мой профиль</h2>
        <div class="setting-row">${me ? html`<${Avatar} name=${me.name} size="xl" />` : null}
          <div class="setting-text"><div class="setting-label">${me ? me.name : ''}${me && me.is_admin ? html` <span class="muted">· администратор</span>` : null}</div>
            <div class="setting-desc">Эпоха: <span class="emoji">${st.icon}</span> ${st.label} ${st.year || ''} — обложка, иконка, шрифт и цвет вашей страницы</div></div>
          <div class="setting-control"><${EraPickerButton} label="Сменить эпоху" /></div></div>
        <div class="setting-row"><div class="setting-text"><div class="setting-label">Выйти из трекера</div>
          <div class="setting-desc">Неотправленные изменения этого устройства будут удалены</div></div>
          <div class="setting-control"><button type="button" class="btn" onClick=${() => actions.logout()}>Выйти</button></div></div>
      </section>
      <section class="settings-section" aria-labelledby="set-look"><h2 class="settings-section-title" id="set-look">Оформление</h2>
        <div class="setting-row"><div class="setting-text"><div class="setting-label">Тема</div>
          <div class="setting-desc">«Как в системе» следует настройке устройства${st.scheme === 'dark' ? '; для вашей тёмной эпохи по умолчанию тёмная' : ''}</div></div>
          <div class="setting-control"><div class="segmented" role="radiogroup" aria-label="Тема">
            ${THEMES.map(([v, l]) => html`<button key=${v} type="button" role="radio" aria-checked=${theme === v ? 'true' : 'false'}
              class=${'segmented-item' + (theme === v ? ' is-active' : '')} data-theme-option=${v} onClick=${() => setUi({ theme: v })}>${l}</button>`)}
          </div></div></div>
        <div class="setting-row"><div class="setting-text"><div class="setting-label">Полная ширина страниц</div>
          <div class="setting-desc">Страницы людей, статистика и лента на всю ширину окна</div></div>
          <div class="setting-control"><${Toggle} checked=${ui.fullWidth} onChange=${(v) => setUi({ fullWidth: v })} ariaLabel="Полная ширина страниц" /></div></div>
      </section>
      <section class="settings-section" aria-labelledby="set-about"><h2 class="settings-section-title" id="set-about">О приложении</h2>
        <div class="setting-row"><div class="setting-text"><div class="setting-label">КЧ Трекер ${version || ''}</div>
          <div class="setting-desc">${connectionText(conn).text} · режим ${conn.mode === 'polling' ? 'опроса' : 'потока (SSE)'} · событие №${conn.lastSeq} · клиент ${sync.clientId || '—'}</div></div></div>
      </section>
    </div>
  </${Page}>`;
}
