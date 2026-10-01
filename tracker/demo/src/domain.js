/**
 * domain.js — the static demo's port of kch_tracker/domain.py (constants, validation, normalization).
 * Pure module (no DOM): the mock backend (processor.js) and the node tests use it.
 * Keep it in step with domain.py — the code of the real server wins where they differ.
 */

export const KINDS = Object.freeze(['status', 'type', 'priority', 'person', 'stream']);

/** task field → dictionary kind */
export const DICT_FIELDS = Object.freeze({ status: 'status', type: 'type', priority: 'priority', owner: 'person', stream: 'stream' });
/** dictionary kind → task field */
export const KIND_FIELD = Object.freeze(Object.fromEntries(Object.entries(DICT_FIELDS).map(([f, k]) => [k, f])));

export const ERA_IDS = Object.freeze([
  'debut', 'fearless', 'speaknow', 'red', '1989', 'reputation',
  'lover', 'folklore', 'evermore', 'midnights', 'ttpd', 'showgirl',
]);

export const DEFAULT_ERA_MAP = Object.freeze({
  Иван: 'reputation', Аида: 'lover', Катя: 'folklore', Андрей: 'midnights', Юля: 'red',
  Артем: '1989', Соня: 'speaknow', Данила: 'evermore', Даня: 'fearless', Саша: 'showgirl',
});

export const DICT_VALUE_MAX = 200;
export const DICT_ITEM_KEYS = Object.freeze(['color', 'sort_order', 'active', 'final', 'extra']);

export const EDITABLE_FIELDS = Object.freeze([
  'title', 'stream', 'jira', 'type', 'status', 'owner', 'priority',
  'start_date', 'end_date', 'deadline', 'depends_on', 'progress', 'comment',
  'archived', 'rank',
]);
export const TASK_FIELDS = Object.freeze([
  'id', 'num', ...EDITABLE_FIELDS,
  'created_at', 'created_by', 'updated_at', 'updated_by', 'closed_at', 'version',
]);
export const DATE_FIELDS = Object.freeze(['start_date', 'end_date', 'deadline']);
export const TEXT_FIELDS = Object.freeze(['title', 'jira', 'depends_on', 'progress', 'comment']);
export const TEXT_LIMITS = Object.freeze({ title: 500, jira: 500 });
export const DEFAULT_TEXT_LIMIT = 5000;

export const COMMAND_TYPES = Object.freeze([
  'task.create', 'task.update', 'task.delete',
  'dict.upsert', 'dict.rename', 'dict.reorder', 'dict.delete',
  'person.prefs',
]);
export const ADMIN_COMMANDS = Object.freeze(new Set(['task.delete', 'dict.upsert', 'dict.rename', 'dict.reorder', 'dict.delete']));
export const CMD_ID_MAX = 64;
export const EXTRA_KEYS_MAX = 32;
export const EXTRA_VALUE_MAX = 500;
export const SAFE_INT_MAX = 2 ** 53 - 1;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
// C0 controls except \t and \n, DEL, C1 controls, LONE surrogates (the `u` flag keeps emoji pairs) and U+FFFE/U+FFFF
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f￾￿]|[\uD800-\uDFFF]/gu; // eslint-disable-line no-control-regex
const CTRL_TEST_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f￾￿]|[\uD800-\uDFFF]/u; // eslint-disable-line no-control-regex

/** CRLF / CR → LF, drop control characters. */
export function cleanText(value) {
  return String(value).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(CTRL_RE, '');
}

/** Python str.strip() (close enough: JS trim() also strips U+FEFF). */
const strip = (s) => s.trim();

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export class ValidationError extends Error {
  /** details: {field: 'message RU'} */
  constructor(details) {
    super(Object.entries(details).map(([k, v]) => `${k}: ${v}`).join('; '));
    this.name = 'ValidationError';
    this.details = details;
  }
}

class Invalid extends Error {}

export function textLimit(field) {
  return TEXT_LIMITS[field] ?? DEFAULT_TEXT_LIMIT;
}

/** str() of a Python number as the server would store it (5.0 → '5'). */
function numberText(value) {
  if (Number.isInteger(value)) {
    try { return BigInt(value).toString(); } catch (e) { return String(value); }
  }
  return String(value);
}

function normText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') throw new Invalid('Ожидается текст');
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Invalid('Ожидается текст');
    value = numberText(value);
  }
  if (typeof value !== 'string') throw new Invalid('Ожидается текст');
  const v = strip(cleanText(value));
  return v || null;
}

function validIsoDate(s) {
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return d <= days;
}

function normDate(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Invalid('Дата должна быть в формате ГГГГ-ММ-ДД');
  const s = strip(value);
  if (!s) return null;
  if (!DATE_RE.test(s)) throw new Invalid('Дата должна быть в формате ГГГГ-ММ-ДД');
  if (!validIsoDate(s)) throw new Invalid('Несуществующая дата');
  return s;
}

function normBool(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && (value === 0 || value === 1)) return value === 1;
  if (typeof value === 'string') {
    const s = strip(value).toLowerCase();
    if (['true', '1', 'да', 'yes'].includes(s)) return true;
    if (['false', '0', 'нет', 'no', ''].includes(s)) return false;
  }
  throw new Invalid('Ожидается да/нет');
}

function normRank(value) {
  if (typeof value !== 'number') throw new Invalid('Порядок должен быть числом');
  if (!Number.isFinite(value)) throw new Invalid('Порядок должен быть конечным числом');
  return value;
}

/**
 * Normalize one editable field value (domain.normalize_field).
 * strict: full validation, throws ValidationError({field: msg}); non-strict (CAS `from`): never throws,
 * returns the raw value when it cannot be coerced (so it simply won't compare equal).
 */
export function normalizeField(field, value, { strict = true } = {}) {
  try {
    if (DATE_FIELDS.includes(field)) return normDate(value);
    if (field === 'archived') return normBool(value);
    if (field === 'rank') return normRank(value);
    if (Object.prototype.hasOwnProperty.call(DICT_FIELDS, field)) {
      const v = normText(value);
      if (strict && v !== null && v.length > DICT_VALUE_MAX) throw new Invalid(`Не длиннее ${DICT_VALUE_MAX} символов`);
      return v;
    }
    if (TEXT_FIELDS.includes(field)) {
      const v = normText(value);
      if (strict) {
        if (field === 'title' && v === null) throw new Invalid('Название задачи обязательно');
        const limit = textLimit(field);
        if (v !== null && v.length > limit) throw new Invalid(`Не длиннее ${limit} символов`);
      }
      return v;
    }
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    if (strict) throw new ValidationError({ [field]: e.message });
    return value;
  }
  if (strict) throw new ValidationError({ [field]: 'Неизвестное поле' });
  return value;
}

/** Strictly normalize a {field: value} mapping → [valid values, errors]. */
export function normalizeFieldsPartial(data) {
  const out = {};
  const errors = {};
  for (const [field, value] of Object.entries(data)) {
    if (!EDITABLE_FIELDS.includes(field)) { errors[field] = 'Поле нельзя изменить'; continue; }
    try {
      out[field] = normalizeField(field, value);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      Object.assign(errors, e.details);
    }
  }
  return [out, errors];
}

/** Dict fields must be null or an EXISTING value of their kind. `existing`: {kind: Set}. */
export function checkDictValues(values, existing) {
  const errors = {};
  for (const [field, kind] of Object.entries(DICT_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(values, field)) continue;
    const v = values[field];
    if (v !== null && !(existing[kind] && existing[kind].has(v))) errors[field] = `Нет такого значения в справочнике: «${v}»`;
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
}

export function normalizeDictValue(value, field = 'value') {
  const v = typeof value === 'string' ? strip(cleanText(value)) : '';
  if (!v) throw new ValidationError({ [field]: 'Значение не может быть пустым' });
  if (v.length > DICT_VALUE_MAX) throw new ValidationError({ [field]: `Не длиннее ${DICT_VALUE_MAX} символов` });
  return v;
}

export function normalizeKind(kind) {
  if (!KINDS.includes(kind)) throw new ValidationError({ kind: 'Неизвестный справочник' });
  return kind;
}

export function normalizeColor(value) {
  if (value === null || value === undefined || (typeof value === 'string' && !strip(value))) return null;
  if (typeof value !== 'string' || !COLOR_RE.test(strip(value))) throw new ValidationError({ color: 'Цвет в формате #RRGGBB' });
  return strip(value).toUpperCase();
}

function normExtraValue(key, value) {
  if (key === 'era' && value !== null && value !== undefined && !ERA_IDS.includes(value)) {
    throw new ValidationError({ 'extra.era': 'Неизвестная эра' });
  }
  if (key === 'login' && value !== null && value !== undefined) {
    if (typeof value !== 'string') throw new ValidationError({ 'extra.login': 'Ожидается текст' });
    value = strip(cleanText(value)) || null;
  }
  if (value === null || value === undefined || typeof value === 'boolean') return value ?? null;
  if (typeof value === 'string') {
    value = cleanText(value);
    if (value.length > EXTRA_VALUE_MAX) throw new ValidationError({ [`extra.${key}`]: 'Слишком длинное значение' });
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ValidationError({ [`extra.${key}`]: 'Число должно быть конечным' });
    if (Number.isInteger(value) && Math.abs(value) > SAFE_INT_MAX) throw new ValidationError({ [`extra.${key}`]: 'Слишком большое число' });
    return value;
  }
  throw new ValidationError({ extra: 'Значения extra — только простые типы' });
}

function normExtraKey(key) {
  if (typeof key !== 'string' || !key || key.length > 64 || CTRL_TEST_RE.test(key)) throw new ValidationError({ extra: 'Некорректный ключ' });
  return key;
}

/** Validate an `extra` patch (shallow merge; null value = delete the key). */
export function normalizeExtraPatch(kind, extra) {
  if (!isPlainObject(extra)) throw new ValidationError({ extra: 'Ожидается объект' });
  const keys = Object.keys(extra);
  if (keys.length > EXTRA_KEYS_MAX) throw new ValidationError({ extra: `Не больше ${EXTRA_KEYS_MAX} ключей` });
  const out = {};
  for (const key of keys) out[normExtraKey(key)] = normExtraValue(key, extra[key]);
  return out;
}

export function normalizeDictPatch(kind, patch) {
  if (patch === null || patch === undefined) return {};
  if (!isPlainObject(patch)) throw new ValidationError({ patch: 'Ожидается объект' });
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!DICT_ITEM_KEYS.includes(key)) throw new ValidationError({ [key]: 'Поле нельзя изменить' });
    if (key === 'color') out.color = normalizeColor(value);
    else if (key === 'sort_order') {
      try { out.sort_order = normRank(value); } catch (e) { throw new ValidationError({ sort_order: 'Порядок должен быть числом' }); }
    } else if (key === 'active' || key === 'final') {
      if (typeof value !== 'boolean') throw new ValidationError({ [key]: 'Ожидается true/false' });
      out[key] = value;
    } else if (key === 'extra') out.extra = normalizeExtraPatch(kind, value);
  }
  return out;
}

export function mergeExtra(old, patch) {
  const merged = { ...(old || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null || v === undefined) delete merged[k];
    else merged[k] = v;
  }
  return merged;
}

/** Fixed map first, otherwise FNV-1a over the UTF-16 code units of the name (domain.default_era_for). */
export function defaultEraFor(name) {
  if (!name) return ERA_IDS[0];
  if (Object.prototype.hasOwnProperty.call(DEFAULT_ERA_MAP, name)) return DEFAULT_ERA_MAP[name];
  let h = 0x811C9DC5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ERA_IDS[h % ERA_IDS.length];
}

export function eraForPerson(item, name) {
  const era = item && item.extra ? item.extra.era : undefined;
  return ERA_IDS.includes(era) ? era : defaultEraFor(name);
}

/** UTC ISO-8601 with milliseconds and 'Z' (domain.now_iso). */
export function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}
