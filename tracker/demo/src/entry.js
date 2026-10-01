/**
 * entry.js — the bundle entry of the static demo (scripts/build_demo.mjs → demo/index.html, one classic
 * inline script). ES modules run in import order, so:
 *   1. mock-api.js install(): fetch / EventSource / storage-event / online shims BEFORE any app module runs
 *      (core/sync.js registers its own 'storage' listener when it is evaluated);
 *   2. the unchanged app (kch_tracker/static/js/main.js boots itself on import; views are bundled in);
 *   3. demo-boot.js: the demo pill and the CSV stand-in for the Excel export.
 */
import './install.js';
import '../../kch_tracker/static/js/main.js';
import { bootDemoChrome } from './demo-boot.js';

bootDemoChrome();
