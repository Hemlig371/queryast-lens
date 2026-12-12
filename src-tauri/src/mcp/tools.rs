use rmcp::{
    handler::server::{tool::ToolRouter, wrapper::Parameters},
    model::{CallToolResult, Content, ServerCapabilities, ServerInfo},
    tool, tool_handler, tool_router, ErrorData, ServerHandler,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{future::Future, pin::Pin, sync::Arc};

pub const MAX_RESPONSE: usize = 8 * 1024 * 1024;
type Reply = Result<Value, String>;
pub type Dispatch =
    Arc<dyn Fn(Command) -> Pin<Box<dyn Future<Output = Reply> + Send>> + Send + Sync>;

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Range {
    /// Inclusive start in CodeMirror UTF-16 offsets.
    from: u32,
    /// Exclusive end in CodeMirror UTF-16 offsets.
    to: u32,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum EditOperation {
    ReplaceAll,
    ReplaceRange,
    Append,
    ReplaceSelection,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    operation: EditOperation,
    text: String,
    /// Inclusive UTF-16 start, required for replace_range.
    from: Option<u32>,
    /// Exclusive UTF-16 end, required for replace_range.
    to: Option<u32>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Table {
    database_name: String,
    schema_name: String,
    table_name: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Schema {
    /// Omit for the schema tree. Supply existing names from tables for one object's metadata.
    table: Option<Table>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum ExecutionScope { All }

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    /// Use "all" for the entire active document. Mutually exclusive with range.
    scope: Option<ExecutionScope>,
    /// Omit to use the current selection. An empty selection is an error.
    range: Option<Range>,
    /// Exact selected SQL text, before variable or secret substitution.
    sql: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ResultRequest {
    /// Omit to read the current active tab's visible result.
    query_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Query {
    query_id: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Wait {
    query_id: String,
    /// Default and maximum 10000 milliseconds. A timeout does not cancel the query.
    #[schemars(range(min = 0, max = 10000))]
    timeout_ms: Option<u16>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "tool", content = "args", rename_all = "snake_case")]
pub enum Command {
    GetActiveTab,
    EditTab(Edit),
    GetSchema(Schema),
    ExecuteSelection(Selection),
    GetQueryResult(ResultRequest),
    WaitForQuery(Wait),
    CancelQuery(Query),
}

#[derive(Clone)]
pub struct LensTools {
    dispatch: Dispatch,
    token: Arc<str>,
    tool_router: ToolRouter<Self>,
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for LensTools {
    fn get_info(&self) -> ServerInfo {
        ServerInfo {
            capabilities: ServerCapabilities::builder().enable_tools().build(),
            instructions: Some("Operate on the current SQL tab and connection in QueryAST Lens. Editor positions use UTF-16 offsets.".into()),
            ..Default::default()
        }
    }
}

#[tool_router(router = tool_router)]
impl LensTools {
    pub fn new(dispatch: Dispatch, token: Arc<str>) -> Self {
        Self {
            dispatch,
            token,
            tool_router: Self::tool_router(),
        }
    }

    async fn run(&self, command: Command) -> Result<CallToolResult, ErrorData> {
        let result = match (self.dispatch)(command).await {
            Ok(value) if value.is_object() => CallToolResult::structured(value),
            Ok(value) => CallToolResult::structured(serde_json::json!({ "payload": value })),
            Err(error) => CallToolResult::error(vec![Content::text(error)]),
        };
        match serde_json::to_string(&result) {
            Ok(body) if body.contains(self.token.as_ref()) => {
                Ok(CallToolResult::error(vec![Content::text(
                    "RESPONSE_CONTAINS_RESERVED_TOKEN",
                )]))
            }
            Ok(body) if body.len() <= MAX_RESPONSE => Ok(result),
            _ => Ok(CallToolResult::error(vec![Content::text(
                "RESPONSE_TOO_LARGE",
            )])),
        }
    }

    #[tool(description = "Read the active SQL tab's title, unsaved SQL and selection.")]
    async fn get_active_tab(
        &self,
        Parameters(_): Parameters<Empty>,
    ) -> Result<CallToolResult, ErrorData> {
        self.run(Command::GetActiveTab).await
    }

    #[tool(
        description = "Edit the active SQL tab as one undoable editor action. Range offsets are in UTF-16."
    )]
    async fn edit_tab(
        &self,
        Parameters(args): Parameters<Edit>,
    ) -> Result<CallToolResult, ErrorData> {
        let valid = if args.operation == EditOperation::ReplaceRange {
            args.from.is_some() && args.to.is_some()
        } else {
            args.from.is_none() && args.to.is_none()
        };
        if !valid {
            return Ok(CallToolResult::error(vec![Content::text("INVALID_RANGE")]));
        }
        self.run(Command::EditTab(args)).await
    }

    #[tool(description = "Read schema metadata: tables and available databases/schemas, or one object's fields, columns, key flags and available indexes/projections. Missing fields mean unavailable metadata; empty arrays mean known empty results.")]
    async fn get_schema(
        &self,
        Parameters(args): Parameters<Schema>,
    ) -> Result<CallToolResult, ErrorData> {
        self.run(Command::GetSchema(args)).await
    }

    #[tool(
        description = "Run a non-empty SQL selection in Lens, or set scope to all without range to select the entire tab. Required sql must exactly match the selected editor text before execution. Review the SQL before approving. Lens applies normal substitutions and query settings. Uses the active connection's permissions. Returns a query ID immediately."
    )]
    async fn execute_selection(
        &self,
        Parameters(args): Parameters<Selection>,
    ) -> Result<CallToolResult, ErrorData> {
        if args.scope.is_some() && args.range.is_some() {
            return Err(ErrorData::invalid_params("scope and range are mutually exclusive", None));
        }
        self.run(Command::ExecuteSelection(args)).await
    }

    #[tool(
        description = "Read the current result page in Lens or the result captured for a specific query ID."
    )]
    async fn get_query_result(
        &self,
        Parameters(args): Parameters<ResultRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        self.run(Command::GetQueryResult(args)).await
    }

    #[tool(
        description = "Wait up to ten seconds for a query. Repeat if its status is running or cancelling."
    )]
    async fn wait_for_query(
        &self,
        Parameters(args): Parameters<Wait>,
    ) -> Result<CallToolResult, ErrorData> {
        self.run(Command::WaitForQuery(args)).await
    }

    #[tool(description = "Request cancellation using the Lens cancel button's action.")]
    async fn cancel_query(
        &self,
        Parameters(args): Parameters<Query>,
    ) -> Result<CallToolResult, ErrorData> {
        self.run(Command::CancelQuery(args)).await
    }
}

#[cfg(test)]
mod tests {
    use super::Selection;
    use serde_json::json;

    #[test]
    fn execution_requires_sql_but_range_remains_optional() {
        assert!(serde_json::from_value::<Selection>(json!({})).is_err());
        assert!(serde_json::from_value::<Selection>(json!({"range":{"from":0,"to":9}})).is_err());
        assert!(serde_json::from_value::<Selection>(json!({"sql":null})).is_err());
        let selection = serde_json::from_value::<Selection>(json!({"sql":"SELECT 1;"})).unwrap();
        assert_eq!(selection.sql, "SELECT 1;");
        assert!(selection.range.is_none());
        assert!(serde_json::from_value::<Selection>(json!({"scope":"other","sql":"x"})).is_err());
        assert!(serde_json::from_value::<Selection>(json!({"scope":"all","range":null,"sql":"x"})).is_ok());
    }
}
