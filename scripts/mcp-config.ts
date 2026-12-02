/* ⬡ CK42X · ck42x.com
 * mcp-config: print or merge the hiveMIND client block with real paths.
 * gold on black. sting once.
 */

/* WHY: every editor wants an absolute script path; nobody should hand-edit one.
 * SAFETY: --write merges into mcpServers and leaves other keys untouched.
 * TRAP: a client config that is not valid JSON is reported, never rewritten.
 */

import { existsSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";

interface HiveServer {
  command: string;
  args: string[];
}

interface McpFile {
  mcpServers?: Record<string, HiveServer | undefined>;
}

const serverPath = resolve(import.meta.dir, "..", "mcp", "index.ts");
const bunPath = Bun.which("bun") ?? "bun";

const block = {
  mcpServers: {
    hiveMIND: {
      command: bunPath,
      args: ["run", serverPath],
    },
  },
};

function target(argv: string[]): string {
  const flag = argv.indexOf("--write");
  const value = flag === -1 ? undefined : argv[flag + 1];

  if (!value) return resolve(homedir(), ".claude", ".mcp.json");

  return value.replace(/^~/, homedir());
}

function readExisting(file: string): McpFile {
  if (!existsSync(file)) return {};

  try {
    /* SAFETY: a client config is JSON object keyed by client concerns. */
    return JSON.parse(readFileSync(file, "utf8")) as McpFile;
  } catch {
    console.error(`${file} is not valid JSON; leaving it alone`);
    process.exit(1);
  }
}

function main() {
  const argv = process.argv.slice(2);

  if (!existsSync(serverPath)) {
    console.error(`mcp server not found at ${serverPath}`);
    process.exit(1);
  }

  if (!argv.includes("--write")) {
    console.log(JSON.stringify(block, null, 2));
    console.log(`\nPaste into .mcp.json, or run: bun run mcp:config --write [path]`);

    return;
  }

  const file = target(argv);
  const existing = readExisting(file);
  const servers = { ...existing.mcpServers, ...block.mcpServers };

  writeFileSync(file, `${JSON.stringify({ ...existing, mcpServers: servers }, null, 2)}\n`);
  console.log(`hiveMIND registered in ${file}`);
}

main();
