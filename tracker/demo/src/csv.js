/**
 * csv.js — the static demo's stand-in for GET api/export.xlsx: the «Бэклог» sheet as CSV (pure, node-tested).
 *
 *   buildCsv(tasks, {today, includeArchived=true, tz='Europe/Moscow'}) → string
 *       UTF-8 with BOM, ';' separator, CRLF, the columns and headers of the sheet in the same order as
 *       xlsx_io.BACKLOG_COLUMNS (ID, Стрим, Задача, …, «Когда» computed for `today`, «Создана» twice:
 *       date and date+time in `tz`, «Перейти» = the owner). Rows by rank, then number.
 *   csvFileName(today) → 'kch-tracker-ГГГГ-ММ-ДД.csv'
 * The real server builds a formatted .xlsx (colours, filters, personal sheets, «Статистика», «Справочники»).
 */

export const CSV_COLUMNS = Object.freeze([
  ['id', 'ID'], ['stream', 'Стрим'], ['title', 'Задача'], ['jira', 'Jira'], ['type', 'Тип'],
  ['status', 'Статус'], ['owner', 'Ответственный'], ['priority', 'Приоритет'],
  ['start_date', 'Начало'], ['end_date', 'Конец'], ['deadline', 'Дедлайн'], ['when', 'Когда'],
  ['depends_on', 'Зависит от'], ['progress', 'Прогресс'], ['comment', 'Комментарий'],
  ['archived', 'Архив'], ['created_date', 'Создана'], ['created_ts', 'Создана'], ['goto', 'Перейти'],
]);

const DAY_MS = 86400000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** xlsx_io.when_text: сегодня / завтра / вчера / через N дн. / N дн. назад / ''. */
export function whenText(deadline, today) {
  if (typeof deadline !== 'string' || !ISO_DATE.test(deadline) || !ISO_DATE.test(today || '')) return '';
  const n = dayNumber(deadline) - dayNumber(today);
  if (n === 0) return 'сегодня';
  if (n === 1) return 'завтра';
  if (n === -1) return 'вчера';
  if (n > 1) return `через ${n} дн.`;
  return `${-n} дн. назад`;
}

function ruDate(iso) {
  return typeof iso === 'string' && ISO_DATE.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '';
}

/** {date: 'ДД.ММ.ГГГГ', ts: 'ДД.ММ.ГГГГ ЧЧ:ММ:СС'} of a UTC timestamp in `tz`. */
function localParts(iso, tz) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return { date: '', ts: '' };
  let p;
  try {
    const f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  } catch (e) {
    const d = new Date(ms);
    const two = (n) => String(n).padStart(2, '0');
    p = { day: two(d.getDate()), month: two(d.getMonth() + 1), year: String(d.getFullYear()), hour: two(d.getHours()), minute: two(d.getMinutes()), second: two(d.getSeconds()) };
  }
  const date = `${p.day}.${p.month}.${p.year}`;
  return { date, ts: `${date} ${p.hour}:${p.minute}:${p.second}` };
}

/** One CSV cell: quoted when needed; text that a spreadsheet would run as a formula is prefixed with «'». */
function cell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?%?$/.test(s)) s = "'" + s;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sortKey(a, b) {
  const ra = Number.isFinite(a.rank) ? a.rank : Infinity;
  const rb = Number.isFinite(b.rank) ? b.rank : Infinity;
  return (ra - rb) || ((a.num || 0) - (b.num || 0)) || String(a.id).localeCompare(String(b.id));
}

export function buildCsv(tasks, { today, includeArchived = true, tz = 'Europe/Moscow' } = {}) {
  const rows = [CSV_COLUMNS.map(([, h]) => cell(h)).join(';')];
  const list = (tasks || []).filter((t) => t && (includeArchived || !t.archived)).sort(sortKey);
  for (const t of list) {
    const created = localParts(t.created_at, tz);
    rows.push(CSV_COLUMNS.map(([key]) => {
      switch (key) {
        case 'when': return cell(whenText(t.deadline, today));
        case 'start_date': case 'end_date': case 'deadline': return cell(ruDate(t[key]));
        case 'archived': return cell(t.archived ? 'да' : 'нет');
        case 'created_date': return cell(created.date);
        case 'created_ts': return cell(created.ts);
        case 'goto': return cell(t.owner || '');
        default: return cell(t[key]);
      }
    }).join(';'));
  }
  return '﻿' + rows.join('\r\n') + '\r\n';
}

export function csvFileName(today) {
  return `kch-tracker-${today}.csv`;
}
