// Single entry point for every /api/* request. Routes live in lib/router.js.
import { handle } from '../../lib/router.js';

export const onRequest = (context) => handle(context);
