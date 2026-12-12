# Local MCP Integration

QueryAST Lens provides a local MCP server for working with the active SQL tab. Desktop Lens supports native DuckDB and ClickHouse connections.

---

## Table of Contents

1. [Connect an MCP Client](#1-connect-an-mcp-client)
2. [Tools & Query Execution](#2-tools--query-execution)
3. [Access & Limits](#3-access--limits)
4. [Verify the Connection](#4-verify-the-connection)

---

## 1. Connect an MCP Client

1. In Lens, open **Settings → UI Elements** and set up or unlock the [Vault](USER_GUIDE_EN.md#5-secure-vault--secret-substitution).
2. Turn on **Enable local MCP server** below the Vault section. Use the Vault copy button for `__QUERYAST_LENS_MCP_AUTH_V1__`.
3. Add the server to a client or agent on the same computer. The client must support MCP Streamable HTTP and sending an Authorization header.

| Setting | Value |
| :--- | :--- |
| Server name | `queryast-lens` |
| Transport | **Streamable HTTP** (some clients label it **HTTP**) |
| URL | `http://127.0.0.1:48292/mcp` |
| Authorization header | `Bearer YOUR_TOKEN`, with the value copied from the Vault |

Configuration file formats vary by client. After connecting, refresh the client's MCP tool list.

MCP starts disabled every time Lens opens. Locking the Vault after startup leaves the existing token valid. If you delete the reserved key, Lens generates a new token the next time MCP starts. Update the client's Authorization header after rotation.

---

## 2. Tools & Query Execution

| Tool | Action |
| --- | --- |
| `get_active_tab` | Read the active SQL tab's title, current text and selection. |
| `edit_tab` | Use `replace_all`, `replace_range`, `append` or `replace_selection` with `text`. For `replace_range`, add `from` and `to`. |
| `get_schema` | Read schema metadata or one object's details. For an object, pass `table` with `database_name`, `schema_name` and `table_name` from `tables`. |
| `execute_selection` | Run the current selection or a nonempty `range` with `from` and `to`. For the entire tab use `scope: "all"` without `range`. A null parameter is treated as omitted. The required `sql` argument must exactly match the selected editor text; otherwise returns `SQL_MISMATCH`. Returns a `query_id` and status. |
| `get_query_result` | Read the result captured for `query_id` or omit it to read the active tab's current page. |
| `wait_for_query` | Wait up to 10 seconds for `query_id`. Use `timeout_ms` for a shorter wait. Repeat as needed. |
| `cancel_query` | Request cancellation for `query_id` using Lens's normal control. Keep the query's tab active when cancelling. |

`get_schema` returns structured JSON (not an array or a `payload` wrapper). Without `table`, the result contains `tables` and, when available, `databases` and `schemas`. With `table`, it returns the object's fields from `tables` (including available size and estimated row count), `columns`, and the available `indexes` array (indexes and projections with `kind`, `name`, `type`, optional `expression` and `definition`). A column's `keys: []` means no keys; an omitted `keys` means key metadata is unavailable. Likewise, `indexes: []` means known empty, while an omitted field means unavailable or unloaded metadata. Macros retain their parameters, return type and description in `columns`; errors yield an uncached `macro()` placeholder. The schema tree, MCP and autocomplete share one cache; listing objects does not load all table details.

Editor offsets are zero-based UTF-16 offsets with an exclusive end. Lens keeps the last 16 MCP executions in memory until the server is switched off. An execution stays `cancelling` until the Lens execution function returns. For ClickHouse the existing cancellation path closes the client HTTP request. Server-side cancellation depends on ClickHouse.

`BUSY` means Lens is executing, loading schema, computing statistics, running a native Perspective query or finishing cancellation. Switching MCP off closes the HTTP listener and pending MCP calls. SQL already running continues and publishes its normal result in Lens.

---

## 3. Access & Limits

The server accepts HTTP only at `127.0.0.1:48292/mcp` and checks Bearer authorization, Host and Origin. Requests are limited to 4 MiB and serialized MCP tool replies to 8 MiB. Oversized messages return explicit errors. Lens controls SQL limits and pagination.

A trusted agent can perform operations allowed by the active connection, including writes, normal SQL variable and secret substitution, and existing SQL side effects. Loopback limits HTTP access. The database connection determines SQL privileges. SQL substitution excludes the reserved MCP token. Other secret substitutions depend on the Vault's current state.

---

## 4. Verify the Connection

In a disposable test profile, connect a test database, open a SQL tab, enable MCP and provide the Vault token through the `LENS_MCP_TOKEN` environment variable. Run `node tests/mcp/native-smoke.mjs` for DuckDB or add `--clickhouse` for an active ClickHouse connection. The script runs SQL and edits the open test tab.
