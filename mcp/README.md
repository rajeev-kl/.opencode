# pitlane-mcp — code intelligence for every agent

Shared tree-sitter symbol + call-graph index served over MCP. One install per
machine (`~/.local/bin/`), one index cache per project (`~/.pitlane/indexes/`).

## Client wiring

| Client | How the server reaches it |
| ------ | ------------------------- |
| opencode | `mcp.servers.pitlane` in `opencode.json` — `command: ["pitlane-mcp"]`, resolved via PATH (Manager + `qwen`) |
| codex (`cli-codex`) | run-scoped override in `plugins/cli-agents/`: `-c mcp_servers.pitlane.command="pitlane-mcp"`. No global `~/.codex/config.toml` change |
| agy (`cli-antigravity`) | headless runs use the wrapper below; interactive `agy` needs a `pitlane` entry in `~/.gemini/antigravity-cli/mcp_config.json` |
| cursor (`cli-cursor`) | **not wired** — the plugin only passes `--approve-mcps` (which auto-approves MCP servers, it does not register one), so pitlane is unavailable inside `cli-cursor` runs |
| claude | legacy only: `pitlane.json` + the `claude --mcp-config` probe in `setup.sh --verify`. The `cli-claude` tool was removed, so nothing consumes this path |

## Layout

| Path | What |
| ---- | ---- |
| `~/.local/bin/pitlane` | CLI (index / search / stats / investigate / wait-embeddings / …) |
| `~/.local/bin/pitlane-mcp-bin` | real pitlane-mcp server binary |
| `~/.local/bin/pitlane-mcp` | python wrapper (discovery interception + env injection) |
| `~/.pitlane/env` | machine-local **copy** of this dir's `pitlane.env`, synced by `setup.sh` |
| `~/.pitlane/indexes/<hash>/` | per-project index (`index.bin`, `embeddings.bin`) |
| `<repo>/.opencode/mcp/pitlane.env` | source of truth for semantic-search config |

The wrapper exists because agy sends `server/discover` before `initialize`
(pitlane answers it by closing the connection); the wrapper replies `-32601`
so agy falls back to the standard flow, and relays everything else
transparently. It also loads `~/.pitlane/env` into the server process
environment so every client gets identical config.

`~/.pitlane/env` is only refreshed when `setup.sh` runs — after editing
`pitlane.env`, re-run it (or `diff` the two) or the MCP server keeps using the
old values.

## Commands

```bash
.opencode/mcp/setup.sh            # install binaries + sync env + build index for CWD project
.opencode/mcp/setup.sh --verify   # binaries, wrapper relay, embedding server, client integrations
.opencode/mcp/setup.sh --uninstall
```

Two independent exclusion knobs:

- `PITLANE_EXCLUDES` — space-separated **globs**, read by `setup.sh` at index
  time only (`PITLANE_EXCLUDES="extra/** .venv/**"`).
- `PITLANE_EXCLUDE_DIRS` — comma-separated directory **names** in `pitlane.env`,
  applied process-wide by the MCP server itself, including MCP-triggered
  re-indexes. Currently `not-used`.

`PITLANE_INDEX_FORCE=1` forces a full rebuild.

Only source files are indexed — today that means `bash`, `python`,
`typescript`. Markdown, JSON and YAML are not in the graph (this repo indexes
to ~6 files / ~37 symbols), so `search_content` cannot find prose or config
values.

## Semantic search

Hybrid ranking (vector + BM25) is enabled when an embedding endpoint is
configured in `pitlane.env`. Current setup:

- **Server:** Unsloth Studio on `127.0.0.1:1235` (loopback only) running
  `embeddinggemma-2-Q8_0` — 768-dim, L2-normalised embeddings. Launched by
  `~/Projects/unsloth/embedding.sh`; see `~/Projects/unsloth/AGENTS.md` for the
  flag rationale.
- **`-b` / `-ub` are correctness flags, not tuning.** The model is non-causal
  (mean pooling), so each input must sit in a single batch; above `n_batch` it
  is silently truncated with no error. The script therefore runs
  `-b 8192 -ub 8192` with `-c 16384 --parallel 2`. Lowering these clips long
  documents without any warning.
- **No start ordering with the chat servers.** `:1233`, `:1234` and `:1235` are
  independent Studio processes and run concurrently; `qwen4.sh` does **not**
  stop other instances (older `qwen.sh` did, which is where the "start
  embedding last" advice came from — that script no longer exists). Nothing
  restarts the embedding server for you: if it is down, semantic search
  degrades and stays degraded until you start `embedding.sh` yourself.
- **Auth:** bearer token from `PITLANE_EMBED_API_KEY_FILE`
  (`~/.unsloth/harness.key`). Any request without it gets
  `401 Not authenticated` — a bare `curl .../v1/models` therefore looks broken
  when the server is fine. Never commit key material to the repo.
- **Prefixes:** embeddinggemma task instructions are passed verbatim via
  `PITLANE_EMBED_QUERY_PREFIX` / `PITLANE_EMBED_DOCUMENT_PREFIX` (pitlane has
  no built-in "embeddinggemma" mode; only `nomic` is special-cased). Trailing
  spaces are significant.
- **Index-time:** `setup.sh` sources the env and blocks on
  `pitlane wait-embeddings --timeout-secs 900`, warning if vectors are still
  incomplete. Generating vectors for a repo this size takes seconds.
- **Query-time:** the MCP server embeds queries through the same endpoint,
  guarded by `PITLANE_SEMANTIC_QUERY_TIMEOUT_MS` (60 s — the box also serves
  LLMs, so embedding requests can queue behind generation). If `:1235` is down,
  ranking degrades to BM25 with no hard failure.

Confirm vector state with `pitlane_get_index_stats` (`embeddings_stored` /
`embeddings_total` / `embeddings_percent`, status `ok` when complete) or from
the CLI:

```bash
set -a; source ~/.pitlane/env; set +a
export PITLANE_EMBED_API_KEY="$(tr -d '[:space:]' < ~/.unsloth/harness.key)"
pitlane wait-embeddings .          # block until vectors are done
pitlane search . "how does webhook intake work" --mode semantic
```

## Tool contract gotchas

| Tool | Behaviour |
| ---- | --------- |
| `read_code_unit` | Requires `symbol_id` (from `locate_code` / `investigate`) **or** `file_path`. A bare natural-language `query` returns `INTERNAL_ERROR: read_code_unit requires symbol_id or file_path`. |
| `locate_code` | Symbol/file/snippet lookup. A fuzzy prose question (e.g. "spawning a child process and capturing stderr") can return zero results. |
| `investigate` | Use this for natural-language questions — it does discovery + source read + synthesis in one call. |
| `search_content` | Literal/regex over indexed source only (no Markdown/JSON), so a term that only exists in docs returns 0 matches. |

## Troubleshooting

| Symptom | Fix |
| ------- | --- |
| `No embeddings found for this project` (CLI) or `embeddings_percent: 0` in stats | Endpoint was down while vectors were generated. Start `~/Projects/unsloth/embedding.sh`, then call `ensure_project_ready` again (or `pitlane wait-embeddings .`) to run the vector pass |
| `--mode semantic` returns bm25-ranked results | Embedding server down or vectors incomplete — check `get_index_stats`, then `curl` :1235 **with** the bearer token (an unauthenticated curl returns 401 and looks like an outage) |
| `401 Not authenticated` from :1235 | Expected without a key. Use `Authorization: Bearer $(cat ~/.unsloth/harness.key)` |
| `input (N tokens) is too large to process`, or long documents silently missing | `-b` / `-ub` below the longest input — keep `-b 8192 -ub 8192` in `embedding.sh` |
| Index contains `not-used/` files | Stale pre-exclude index → `PITLANE_INDEX_FORCE=1 .opencode/mcp/setup.sh` |
| opencode reports pitlane disconnected | Restart opencode after (re)installing binaries |
| Embeddings regenerate from scratch repeatedly | `PITLANE_EMBED_*` change alters the fingerprint (one-time rebuild is expected); also `diff <(...) ~/.pitlane/env` — a stale copy keeps feeding the old config |
| `read_code_unit` → `INTERNAL_ERROR` | Pass `symbol_id` or `file_path`, not a prose query |

`mcp/pitlane.json` and the `claude` arm of `setup.sh --verify` are leftovers
from the removed `cli-claude` tool; they are harmless but unused.
