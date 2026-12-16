// Единая точка входа для Preact + htm (без сборки, без import map).
import { h, render, Fragment, createContext, toChildArray, cloneElement } from '../../vendor/preact.module.js';
import htm from '../../vendor/htm.module.js';

export const html = htm.bind(h);
export { h, render, Fragment, createContext, toChildArray, cloneElement };
export {
  useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef,
  useReducer, useContext, useId, useErrorBoundary,
} from '../../vendor/hooks.module.js';
