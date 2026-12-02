import { ensureTables, countCells, getAvgConfidence, getPendingContradictions, getCell, softDeleteCell, updateCell } from "../db";
import { recall } from "../lib/recall";
import { remember } from "../lib/write";
import pkg from "../package.json";

ensureTables();

interface MCPRequest {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface MCPResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const TOOLS = [
  {
    name: "bee_recall",
    description: "Retrieve memories from the hive matching a query. Returns relevant cells sorted by relevance × confidence.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language search query" },
        limit: { type: "number", description: "Max results (default 10, max 50)" },
        category: { type: "string", description: "Filter by category (e.g. preferences, people, projects)" },
        min_confidence: { type: "number", description: "Minimum confidence threshold 0.0-1.0" },
        source_ai: { type: "string", description: "Filter by which AI wrote the memory" },
      },
      required: ["query"],
    },
  },
  {
    name: "bee_remember",
    description: "Store a new memory in the hive. Auto-detects duplicates, extracts metadata, checks for contradictions.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "The fact or memory to store (one complete sentence or paragraph)" },
        context: { type: "string", description: "Optional conversation context to help classify the memory" },
        source_ai: { type: "string", description: "Which AI is writing this memory (e.g. claude, gpt-4, gemini)" },
        valid_until: { type: "string", description: "ISO date string if this fact expires (e.g. 2026-12-01)" },
      },
      required: ["content"],
    },
  },
  {
    name: "bee_forget",
    description: "Soft-delete a memory by ID (sets valid_until to today, does not hard-delete).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Memory cell ID to forget" },
        reason: { type: "string", description: "Why this memory is being forgotten" },
      },
      required: ["id"],
    },
  },
  {
    name: "bee_update",
    description: "Update the content of an existing memory cell.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Memory cell ID to update" },
        content: { type: "string", description: "New content for the memory" },
      },
      required: ["id", "content"],
    },
  },
  {
    name: "bee_status",
    description: "Get hive health: total cells, active cells, average confidence, pending contradictions.",
    inputSchema: { type: "object", properties: {} },
  },
];

function ok(id: string | number | null, result: unknown): MCPResponse {
  return { jsonrpc: "2.0", id, result };
}

function err(id: string | number | null, code: number, message: string): MCPResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "bee_recall": {
      const results = recall(
        String(args.query || ""),
        Math.min(50, Number(args.limit) || 10),
        {
          category: args.category ? String(args.category) : undefined,
          min_confidence: args.min_confidence !== undefined ? Number(args.min_confidence) : undefined,
          source_ai: args.source_ai ? String(args.source_ai) : undefined,
          active_only: true,
        }
      );
      return {
        count: results.length,
        cells: results.map(r => ({
          id: r.id,
          content: r.content,
          summary: r.summary,
          tags: r.tags ? JSON.parse(r.tags) : [],
          category: r.category,
          source_ai: r.source_ai,
          confidence: r.confidence,
          access_count: r.access_count,
          created_at: r.created_at,
        })),
      };
    }

    case "bee_remember": {
      const result = await remember(String(args.content || ""), {
        context: args.context ? String(args.context) : undefined,
        source_ai: args.source_ai ? String(args.source_ai) : "hiveMIND",
        valid_until: args.valid_until ? String(args.valid_until) : undefined,
      });
      return result;
    }

    case "bee_forget": {
      const cell = getCell(String(args.id || ""));
      if (!cell) return { ok: false, error: "Cell not found" };
      softDeleteCell(cell.id);
      return { ok: true, id: cell.id, reason: args.reason || null };
    }

    case "bee_update": {
      const id = String(args.id || "");
      const content = String(args.content || "").trim();
      if (!content) return { ok: false, error: "content required" };
      const cell = getCell(id);
      if (!cell) return { ok: false, error: "Cell not found" };
      updateCell(id, { content, updated_at: new Date().toISOString() });
      return { ok: true, id };
    }

    case "bee_status": {
      const { total, active } = countCells();
      const avg_confidence = getAvgConfidence();
      const pending_contradictions = getPendingContradictions();
      return { total_cells: total, active_cells: active, avg_confidence, pending_contradictions };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(req: MCPRequest): Promise<MCPResponse> {
  const { id, method, params } = req;

  switch (method) {
    case "initialize":
      return ok(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "hiveMIND", version: pkg.version },
      });

    case "tools/list":
      return ok(id, { tools: TOOLS });

    case "tools/call": {
      const toolName = params?.name as string;
      const toolArgs = (params?.arguments || {}) as Record<string, unknown>;
      try {
        const result = await handleToolCall(toolName, toolArgs);
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        });
      } catch (e) {
        return err(id, -32603, (e as Error).message);
      }
    }

    case "notifications/initialized":
      return ok(id, {});

    default:
      return err(id, -32601, `Method not found: ${method}`);
  }
}

const decoder = new TextDecoder();
let buffer = "";

process.stdin.on("data", async (chunk: Buffer) => {
  buffer += decoder.decode(chunk, { stream: true });
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const req = JSON.parse(trimmed) as MCPRequest;
      const response = await handleRequest(req);
      process.stdout.write(JSON.stringify(response) + "\n");
    } catch {
      const errResp: MCPResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      process.stdout.write(JSON.stringify(errResp) + "\n");
    }
  }
});

process.stdin.resume();
