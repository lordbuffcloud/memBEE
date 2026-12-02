# memBEE: Your Hive, Any AI

BYOC (Bring Your Own Context) auto-improving AI memory. Portable, self-hosted, write-side reasoning.

One SQLite file on your machine, one MCP server any AI can talk to. No account, no cloud store, no lock-in.

## Why

AI memory is solved on the read path and broken on the write path. Facts arrive conflicting, stale, or unlabeled and get stored anyway. memBEE puts the reasoning at intake instead: duplicate hash checks, contradiction detection against near neighbours, confidence scoring, temporal validity, then tags and summary before a row exists. A weekly cycle culls what rotted and promotes what earned use.

Everything lives in `data/membee.db`. `GET /api/export` hands back the whole hive as BYOC JSON.

## Requirements

- [Bun](https://bun.sh) 1.1 or newer
- Nothing else. No model is required to run it.

## Install

```bash
git clone https://github.com/lordbuffcloud/memBEE.git ~/.membee
cd ~/.membee
bun install
bun run start
```

Open http://127.0.0.1:8082/dashboard. The server binds loopback only unless `MEMBEE_HOST` says otherwise.

Docker instead, hive on a named volume:

```bash
docker compose up -d
```

### Connect an AI

```bash
bun run mcp:config            # print the block
bun run mcp:config --write    # merge into ~/.claude/.mcp.json
```

`--write` takes a path if your client keeps its config elsewhere:

```bash
bun run mcp:config --write ~/.codex/mcp.json
```

The block, with absolute paths filled in for you:

```json
{
  "mcpServers": {
    "hiveMIND": {
      "command": "/home/you/.bun/bin/bun",
      "args": ["run", "/home/you/.membee/mcp/index.ts"]
    }
  }
}
```

## Model providers

Classification, contradiction checks, and conversation extraction are better with a model. `lib/inference.ts` tries three routes in order and never fails a write because a model is missing.

**1. Any CLI on your machine** (prompt on stdin, reply on stdout):

```bash
export MEMBEE_INFERENCE_CMD='llm -m claude-sonnet-5'
```

**2. Any OpenAI-compatible endpoint.** Ollama, LM Studio, OpenRouter, OpenAI, a proxy:

```bash
export MEMBEE_LLM_BASE_URL=http://127.0.0.1:11434/v1
export MEMBEE_LLM_MODEL=qwen3:8b
# export MEMBEE_LLM_API_KEY=sk-...    # only if the endpoint needs one
```

**3. Heuristics,** used when neither is set: the summary is the first sentence, tags come from frequent words, category is `notes`, confidence 0.6, and contradiction detection stays silent rather than guessing.

Contradiction detection needs route 1 or 2. Without a model, memory still stores, recalls, decays, and exports.

## HTTP API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Liveness and version |
| GET | `/api/status` | Hive health (cell count, avg confidence, contradictions) |
| GET | `/api/recall?q=<query>` | Search memories |
| POST | `/api/intake/memory` | Store a single memory `{content, context?, source_ai?, valid_until?}` |
| POST | `/api/intake/conversation` | Extract memories from conversation `{messages: [{role, content}]}` |
| POST | `/api/intake/import` | Bulk import BYOC JSON array |
| GET | `/api/export` | Export all cells as BYOC JSON |
| GET | `/api/cells` | Paginated cell list |
| GET | `/api/contradictions` | Pending contradictions |
| POST | `/api/contradictions/:id/resolve` | Resolve a contradiction `{resolution}` |
| GET | `/dashboard` | Browser UI |

## MCP tools (hiveMIND)

| Tool | Description |
|------|-------------|
| `bee_recall` | Retrieve memories by query |
| `bee_remember` | Store a new memory with auto-metadata |
| `bee_forget` | Soft-delete a memory by ID |
| `bee_update` | Edit an existing memory |
| `bee_status` | Hive health snapshot |

## Weekly improvement

```bash
bun run improve
```

Cull stale cells, decay confidence on unused ones, promote hot memories, auto-resolve old contradictions. Schedule it, Mondays at 04:00 for example:

```
0 4 * * 1 cd $HOME/.membee && /home/you/.bun/bin/bun run improve >> data/improve.log 2>&1
```

Decay is 0.01/week after 7 days untouched. Culling needs an unaccessed cell under 0.2 confidence and 90 days old. Ten accesses earn +0.1. Contradictions pending 14 days resolve by access count.

## Configuration

| Variable | Default | Meaning |
|----------|---------|---------|
| `MEMBEE_PORT` | `8082` | HTTP port |
| `MEMBEE_HOST` | `127.0.0.1` | Bind address; Docker sets `0.0.0.0` |
| `MEMBEE_DB_PATH` | `./data/membee.db` | Hive file, resolved against the repo |
| `MEMBEE_INFERENCE_CMD` | unset | CLI provider |
| `MEMBEE_LLM_BASE_URL` | unset | OpenAI-compatible provider |
| `MEMBEE_LLM_MODEL` | `llama3.1` | Model for the HTTP provider |
| `MEMBEE_LLM_API_KEY` | unset | Bearer token for the HTTP provider |

## Security notes

- No auth on the HTTP surface. The loopback bind is the boundary; put a reverse proxy in front before exposing it.
- The dashboard injects stored content into HTML. Review rendered cells for content you did not write.
- `data/` is gitignored. Back up with `GET /api/export`, or copy `data/membee.db` with the server stopped.

## Test

```bash
bun test        # provider order and fallback behaviour
bun run smoke   # boots a throwaway hive, exercises every public route
```

## BYOC import format

```json
[
  {
    "content": "User prefers TypeScript over JavaScript",
    "source_ai": "claude",
    "valid_until": null
  }
]
```

ChatGPT memory exports and Claude markdown memories (one fact per line) adapt with light editing.

## Bee metaphor glossary

| Term | Meaning |
|------|---------|
| **Hive** | The SQLite database (`data/membee.db`) |
| **Cells** | Individual memory records |
| **Honey** | Enriched memories (metadata, tags, confidence) |
| **Nectar** | Raw input before processing |
| **Workers** | Background processes (contradiction detector, decay engine) |
| **Queen** | User intent model (preferences table) |
| **Drone** | hiveMIND, the MCP interface AIs talk to |
| **hiveMIND** | The MCP server name (`bee_recall`, `bee_remember`, ...) |

## Architecture

```
memBEE/
  db.ts               SQLite WAL, FTS5 index + triggers, queries
  server.ts           Hono HTTP surface + dashboard
  lib/inference.ts    provider chain with heuristic fallback
  lib/write.ts        intake, hashing, contradiction checks
  lib/recall.ts       FTS5 search, LIKE fallback, access telemetry
  lib/improve.ts      weekly cull / decay / promote cycle
  mcp/index.ts        hiveMIND stdio MCP server
  crons/improve.ts    cron entry point
  scripts/            mcp-config, smoke
```

## Competitive position

| System | LongMemEval | Portability | Write-side |
|--------|-------------|-------------|------------|
| Mem0 | 49% | API lock-in | None |
| Zep | 63.8% | Neo4j required | Temporal only |
| **memBEE** | target 75%+ | your SQLite | full reasoning |

LongMemEval is a target until this repo ships its own harness and run.

## License

MIT. See [LICENSE](LICENSE).
