/* ⬡ CK42X · ck42x.com
 * api: Vercel entry. The Hono preset wants one exported handler per method.
 */

import { handle } from "hono/vercel";
import { app } from "../app";

export const runtime = "bun";

export const GET = handle(app);
export const POST = handle(app);
export const PUT = handle(app);
export const PATCH = handle(app);
export const DELETE = handle(app);
export const OPTIONS = handle(app);
