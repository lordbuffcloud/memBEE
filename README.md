# memBEE — Your Hive, Any AI

BYOC (Bring Your Own Context) auto-improving AI memory. Portable, self-hosted, write-side reasoning.

## Bee Metaphor Glossary

| Term | Meaning |
|------|---------|
| **Hive** | The SQLite database (`data/membee.db`) |
| **Cells** | Individual memory records |
| **Honey** | Enriched memories (with metadata, tags, confidence) |
| **Nectar** | Raw input before processing |
| **Workers** | Background processes (contradiction detector, decay engine) |
| **Queen** | User intent model (preferences table) |
| **Drone** | The hiveMIND MCP server — interfaces with any AI |
| **hiveMIND** | The MCP server name (`bee_recall`, `bee_remember`, etc.) |

## Quick Start

```bash
cd ~/.claude/memBEE
bun install

# Start HTTP server on port 8082
bun run dev

# Start MCP stdio server (for Claude Code / Cursor)
bun run mcp

# Run weekly improvement cycle
bun run improve
```

## HTTP API

| Method | Path | Description |
|--------|------|-------------|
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

## MCP Tools (hiveMIND)

Add to `.mcp.json`:

```json
{
  "mcpServers": {
    "hiveMIND": {
      "command": "bun",
      "args": ["run", "/home/x3y5x/.claude/memBEE/mcp/index.ts"]
    }
  }
}
```

| Tool | Description |
|------|-------------|
| `bee_recall` | Retrieve memories by query |
| `bee_remember` | Store a new memory with auto-metadata |
| `bee_forget` | Soft-delete a memory by ID |
| `bee_update` | Edit an existing memory |
| `bee_status` | Hive health snapshot |

## BYOC Import/Export Format

```json
[
  {
    "content": "User prefers TypeScript over JavaScript",
    "source_ai": "claude",
    "valid_until": null
  }
]
```

Compatible with: ChatGPT memory export (adapt format), Claude markdown memories (one fact per line).

## Architecture

```
memBEE/
  db.ts              — SQLite WAL, FTS5, all schemas
  server.ts          — Hono HTTP server (port 8082)
  lib/
    recall.ts        — FTS5 search + LIKE fallback + access telemetry
    write.ts         — Contradiction detection, dedup, confidence scoring
    improve.ts       — Weekly: stale culling, decay, promotion, auto-resolve
  mcp/
    index.ts         — hiveMIND stdio JSON-RPC 2.0 MCP server
  crons/
    improve.ts       — Runs improvement cycle (schedule via cron/systemd)
  data/
    membee.db        — Your hive (SQLite)
```

## Self-Improvement Loop

Runs weekly via `bun run improve`:

1. **Confidence decay** — cells not accessed in 7+ days lose 0.01/week
2. **Stale culling** — cells with 0 access, confidence < 0.2, and 90+ days old are soft-deleted
3. **Significance promotion** — cells accessed 10+ times get +0.1 confidence bump
4. **Auto contradiction resolution** — contradictions pending 14+ days resolved by access count

## Competitive Position

| System | LongMemEval | Portability | Write-Side |
|--------|------------|-------------|------------|
| Mem0 | 49% | API lock-in | None |
| Zep | 63.8% | Neo4j required | Temporal only |
| **memBEE** | Target: 75%+ | Your SQLite | Full reasoning |

---

Port: 8082 | Part of CK42X infrastructure | MIT License
