// Side-effect module: installs the in-browser backend before the app's modules are evaluated (see entry.js).
import { install } from './mock-api.js';

install();
