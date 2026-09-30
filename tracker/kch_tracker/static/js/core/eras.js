/**
 * eras.js — PURE era (theme) definitions (SPEC §9, §10). No DOM, no preact.
 *
 * Each person's page is styled after an era of their choice (Notion-style page presets:
 * cover, emoji icon, page font, accent, scheme — see core/notion.js ERA_STYLES and the
 * [data-era] cover variables in css/themes.css). This module holds the era metadata
 * (names, years, taglines) and the default mapping person → era. Emoji here match
 * notion.js ERA_STYLES icons (tests/js/eras.test.mjs checks it).
 *
 * ── Public API ──────────────────────────────────────────────────────────────
 *   ERA_IDS            ['debut','fearless','speaknow','red','1989','reputation','lover',
 *                       'folklore','evermore','midnights','ttpd','showgirl']  (same order as backend domain.ERA_IDS)
 *   ERAS               [{id, name, year, emoji, dark:boolean, tagline (RU, own words), swatch:[primary, accent, surface]}]
 *   DEFAULT_ERA_MAP    fixed map name → era id (Иван→reputation, Аида→lover, …)
 *   eraById(id)        → era object or null
 *   isEraId(id)        → boolean
 *   defaultEraFor(name)→ era id: fixed map, else 32-bit FNV-1a over UTF-16 code units % 12
 *                        (bit-identical to kch_tracker.domain.default_era_for)
 *   eraFor(person, dicts) → era id: person.extra.era (if valid) || defaultEraFor(name).
 *                        `person` may be a dict item {value, extra} or a plain name string
 *                        (then it is looked up in dicts.person).
 *
 * Swatch colors are small representative palettes of each era (used by pickers/galleries).
 */

export const ERA_IDS = Object.freeze([
  'debut', 'fearless', 'speaknow', 'red', '1989', 'reputation',
  'lover', 'folklore', 'evermore', 'midnights', 'ttpd', 'showgirl',
]);

export const ERAS = Object.freeze([
  {
    id: 'debut', name: 'Taylor Swift', year: 2006, emoji: '🤠', dark: false,
    tagline: 'Начало пути: бирюза, полевые цветы и первая гитара',
    swatch: ['#0F766E', '#5F7F1E', '#FFFDF6'],
  },
  {
    id: 'fearless', name: 'Fearless', year: 2008, emoji: '✨', dark: false,
    tagline: 'Золото, шампанское и смелость без оглядки',
    swatch: ['#7D5A0B', '#C9A227', '#FFFDF7'],
  },
  {
    id: 'speaknow', name: 'Speak Now', year: 2010, emoji: '💜', dark: false,
    tagline: 'Сиреневые платья, сказочные замки и громкий голос',
    swatch: ['#6B2FA3', '#B05FC9', '#FFFFFF'],
  },
  {
    id: 'red', name: 'Red', year: 2012, emoji: '🧣', dark: false,
    tagline: 'Алый шарф, осенний ветер и все оттенки чувств',
    swatch: ['#A51C30', '#6D1A2B', '#FFFCF8'],
  },
  {
    id: '1989', name: '1989', year: 2014, emoji: '🕊️', dark: false,
    tagline: 'Полароиды, большой город и чистое небо',
    swatch: ['#1F6FB2', '#7EC8E3', '#FFFFFF'],
  },
  {
    id: 'reputation', name: 'reputation', year: 2017, emoji: '🐍', dark: true,
    tagline: 'Чёрное, серебро и змеиная выдержка',
    swatch: ['#7BC99A', '#C0C6CC', '#17191B'],
  },
  {
    id: 'lover', name: 'Lover', year: 2019, emoji: '💗', dark: false,
    tagline: 'Пастельные облака, сердечки и летний фестиваль',
    swatch: ['#B03078', '#8FB8E8', '#FFFFFF'],
  },
  {
    id: 'folklore', name: 'folklore', year: 2020, emoji: '🌲', dark: false,
    tagline: 'Туманный лес, уютный кардиган и тихие истории',
    swatch: ['#4A5560', '#7D8F80', '#FBFBFA'],
  },
  {
    id: 'evermore', name: 'evermore', year: 2020, emoji: '🍂', dark: false,
    tagline: 'Клетчатая фланель, ржавые листья и зимний костёр',
    swatch: ['#9A4A1C', '#6B4226', '#FFFBF5'],
  },
  {
    id: 'midnights', name: 'Midnights', year: 2022, emoji: '🌙', dark: true,
    tagline: 'Ночное небо, лаванда и мысли в три часа ночи',
    swatch: ['#B9A6F2', '#F2C6DE', '#131A36'],
  },
  {
    id: 'ttpd', name: 'The Tortured Poets Department', year: 2024, emoji: '🖋️', dark: false,
    tagline: 'Пишущая машинка, сепия и черновики на полях',
    swatch: ['#2B2926', '#8C7B5E', '#FBF8F1'],
  },
  {
    id: 'showgirl', name: 'The Life of a Showgirl', year: 2025, emoji: '🧡', dark: false,
    tagline: 'Сцена, оранжевые софиты и мятные блёстки',
    swatch: ['#B83D0A', '#3FB59A', '#FFFFFF'],
  },
].map((e) => Object.freeze({ ...e, swatch: Object.freeze(e.swatch) })));

const BY_ID = new Map(ERAS.map((e) => [e.id, e]));

export const DEFAULT_ERA_MAP = Object.freeze({
  'Иван': 'reputation',
  'Аида': 'lover',
  'Катя': 'folklore',
  'Андрей': 'midnights',
  'Юля': 'red',
  'Артем': '1989',
  'Соня': 'speaknow',
  'Данила': 'evermore',
  'Даня': 'fearless',
  'Саша': 'showgirl',
});

export function isEraId(id) {
  return typeof id === 'string' && BY_ID.has(id);
}

export function eraById(id) {
  return BY_ID.get(id) || null;
}

/** Fixed map first, otherwise FNV-1a (32-bit) over UTF-16 code units, index = hash % 12. */
export function defaultEraFor(name) {
  if (!name) return ERA_IDS[0];
  if (Object.prototype.hasOwnProperty.call(DEFAULT_ERA_MAP, name)) return DEFAULT_ERA_MAP[name];
  let h = 0x811c9dc5;
  const s = String(name);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ERA_IDS[(h >>> 0) % ERA_IDS.length];
}

/** person.extra.era (if a valid era id) || defaultEraFor(name). */
export function eraFor(person, dicts) {
  let item = person;
  let name = null;
  if (typeof person === 'string') {
    name = person;
    const list = dicts && Array.isArray(dicts.person) ? dicts.person : [];
    item = list.find((p) => p && p.value === person) || null;
  } else if (person) {
    name = person.value ?? person.name ?? null;
  }
  const era = item && item.extra ? item.extra.era : null;
  return isEraId(era) ? era : defaultEraFor(name);
}
