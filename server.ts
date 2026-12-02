/* ⬡ CK42X · ck42x.com
 * server: Bun entry. The app lives in app.ts so other runtimes can mount it.
 * Vercel's Bun preset finds this file and routes every request through it.
 */

import { app } from "./app";

const PORT = Number(process.env.MEMBEE_PORT) || Number(process.env.PORT) || 8082;

/* WHY: loopback default keeps a personal hive off the LAN until asked.
 * On Vercel hostname is ignored, so binding loopback there is harmless.
 */
const HOST = process.env.MEMBEE_HOST || "127.0.0.1";

console.log(`memBEE listening on http://${HOST}:${PORT}`);

/* WHY: Vercel detects this single call and mounts the whole Hono app behind it. */
Bun.serve({ fetch: app.fetch, port: PORT, hostname: HOST });
