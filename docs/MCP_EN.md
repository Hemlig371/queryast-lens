# Local MCP in QueryAST Lens

Desktop Lens can let Jan work with the active SQL tab and its current native DuckDB or ClickHouse connection. MCP starts disabled every time Lens opens.

## Connect Jan

1. In Lens, open **Settings → UI Elements** and set up or unlock the Vault.
2. Turn on **MCP Integration → Enable local MCP server**. Use the Vault copy button for `__QUERYAST_LENS_MCP_AUTH_V1__`.
3. In Jan, open **Settings → MCP Servers → Add MCP Server**. Enter the name `queryast-lens`, select **HTTP**, set the URL to `http://127.0.0.1:48292/mcp`, and add an `Authorization` header with the value `Bearer YOUR_TOKEN`. Replace `YOUR_TOKEN` with the copied value.
4. For **Edit All Servers JSON**, add the entry to the existing `mcpServers` object.

```json
{
  "mcpServers": {
    "queryast-lens": {
      "type": "http",
      "url": "http://127.0.0.1:48292/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

Jan Desktop 0.8.8 uses this configuration format. Run Jan and Lens on the same computer. Locking the Vault after startup leaves the existing HTTP connection authorized. Deleting the reserved key generates a new token the next time MCP starts. Update the header in Jan after rotation.

## Tools

| Tool | Action |
| --- | --- |
| `get_active_tab` | Read the active SQL tab's title, current text and selection. |
| `edit_tab` | Use `replace_all`, `replace_range`, `append` or `replace_selection` with `text`. For `replace_range`, add `from` and `to`. |
| `get_schema` | Read the schema tree. To load one table's columns, pass `table` with `database_name`, `schema_name` and `table_name` from the tree. |
| `execute_selection` | Run the current selection or a nonempty `range` with `from` and `to`. Returns a `query_id` and status. |
| `get_query_result` | Read the result captured for `query_id` or omit it to read the active tab's current page. |
| `wait_for_query` | Wait up to 10 seconds for `query_id`. Use `timeout_ms` for a shorter wait. Repeat as needed. |
| `cancel_query` | Request cancellation for `query_id` using Lens's normal control. Keep the query's tab active when cancelling. |

Editor offsets are zero-based UTF-16 offsets with an exclusive end. Lens keeps the last eight MCP executions in memory until the server is switched off. An execution stays `cancelling` until the Lens execution function returns. For ClickHouse the existing cancellation path closes the client HTTP request. Server-side cancellation depends on ClickHouse.

`BUSY` means Lens is executing, loading schema, computing statistics, running a native Perspective query or finishing cancellation. Switching MCP off closes the HTTP listener and pending MCP calls. SQL already running continues and publishes its normal result in Lens.

## Access and limits

The server accepts HTTP only at `127.0.0.1:48292/mcp` and checks Bearer authorization, Host and Origin. Requests are limited to 1 MiB and serialized MCP tool replies to 8 MiB. Oversized messages return explicit errors. Lens controls SQL limits and pagination.

A trusted agent can perform operations allowed by the active connection, including writes, normal SQL variable and secret substitution, and existing SQL side effects. Loopback limits HTTP access. The database connection determines SQL privileges. SQL substitution excludes the reserved MCP token. Other secret substitutions depend on the Vault's current state.

[Jan Desktop documentation](https://docs.jan.ai/desktop/integrations/mcp-servers)

## Verify against native Lens

In a disposable test profile, connect a test database, open a SQL tab, enable MCP and provide the Vault token through the `LENS_MCP_TOKEN` environment variable. Run `node tests/mcp/native-smoke.mjs` for DuckDB or add `--clickhouse` for an active ClickHouse connection. The script runs SQL and edits the open test tab.
