//! Unified Kernel Protocol & VAS Daemon JSON-RPC 2.0 wire types.
//!
//! Mirrors `src/shared/protocol.ts` and `src/shared/shell.ts` so the GPUI
//! frontend can talk to either the Node headless `vas-daemon` or a future
//! pure-Rust `vas-core` without UI changes.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;

/// Kernel identifier: builtin ids (`pi`, `dsh`, `kimi`, `opencode`, `workflow`,
/// `llm`, `claude`, `codex`, `gemini`, `qwen`, `agy`, `cursor`, `mock`) or
/// `custom:<slug>`.
pub type KernelId = String;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text {
        text: String,
    },
    Image {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    EndTurn,
    MaxTokens,
    MaxTurnRequests,
    Refusal,
    Cancelled,
    Error,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Think,
    Fetch,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ToolLocation {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolContent {
    Text {
        text: String,
    },
    Diff {
        path: String,
        #[serde(rename = "oldText", default, skip_serializing_if = "Option::is_none")]
        old_text: Option<String>,
        #[serde(rename = "newText", default, skip_serializing_if = "Option::is_none")]
        new_text: Option<String>,
    },
    Image {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallState {
    pub id: String,
    pub title: String,
    pub kind: ToolKind,
    pub status: ToolStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locations: Option<Vec<ToolLocation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<Vec<ToolContent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<String>,
    #[serde(default)]
    pub started_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<ToolKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ToolStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locations: Option<Vec<ToolLocation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<Vec<ToolContent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanEntry {
    pub content: String,
    pub priority: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    pub id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub options: Vec<PermissionOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentModeInfo {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TurnPhase {
    Deliberating,
    Answering,
    Acting,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TurnTiming {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_ms: Option<u64>,
}

/// Unified AgentEvent pushed from daemon/core to the GPUI frontend.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum AgentEvent {
    #[serde(rename = "session.started")]
    SessionStarted {
        #[serde(rename = "sessionId")]
        session_id: String,
        kernel: KernelId,
        cwd: String,
    },
    #[serde(rename = "session.config")]
    SessionConfig {
        #[serde(default)]
        models: Option<Vec<ModelInfo>>,
        #[serde(rename = "currentModel", default)]
        current_model: Option<String>,
        #[serde(default)]
        modes: Option<Vec<AgentModeInfo>>,
        #[serde(rename = "currentMode", default)]
        current_mode: Option<String>,
    },
    #[serde(rename = "turn.started")]
    TurnStarted,
    #[serde(rename = "turn.phase")]
    TurnPhase {
        phase: TurnPhase,
        #[serde(default)]
        timing: TurnTiming,
    },
    #[serde(rename = "user.message")]
    UserMessage { text: String },
    #[serde(rename = "assistant.chunk")]
    AssistantChunk { text: String },
    #[serde(rename = "assistant.done")]
    AssistantDone { text: String },
    #[serde(rename = "thought.chunk")]
    ThoughtChunk { text: String },
    #[serde(rename = "tool.started")]
    ToolStarted { tool: ToolCallState },
    #[serde(rename = "tool.updated")]
    ToolUpdated {
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        patch: ToolCallPatch,
    },
    #[serde(rename = "plan.updated")]
    PlanUpdated { entries: Vec<PlanEntry> },
    #[serde(rename = "permission.requested")]
    PermissionRequested { request: PermissionRequest },
    #[serde(rename = "permission.resolved")]
    PermissionResolved {
        id: String,
        #[serde(rename = "optionId")]
        option_id: Option<String>,
    },
    #[serde(rename = "turn.completed")]
    TurnCompleted {
        #[serde(rename = "stopReason")]
        stop_reason: StopReason,
        #[serde(default)]
        timing: Option<TurnTiming>,
    },
    #[serde(rename = "context.usage")]
    ContextUsage {
        #[serde(rename = "usedTokens")]
        used_tokens: u64,
        #[serde(rename = "contextWindow", default)]
        context_window: Option<u64>,
    },
    #[serde(rename = "status")]
    Status { busy: bool },
    #[serde(rename = "session.closed")]
    SessionClosed {
        #[serde(default)]
        reason: Option<String>,
    },
    /// Forward-compatible fallback for workflow / extension events.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SequencedAgentEvent {
    pub protocol_version: u32,
    pub session_id: String,
    pub epoch: u64,
    pub seq: u64,
    pub event: AgentEvent,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeta {
    pub session_id: String,
    pub kernel: KernelId,
    pub cwd: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KernelAvailability {
    pub kernel: KernelId,
    pub label: String,
    pub protocol: String,
    pub available: bool,
    #[serde(default)]
    pub default_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedSessionSummary {
    pub session_id: String,
    pub kernel: KernelId,
    pub cwd: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub archived_at: u64,
    #[serde(default)]
    pub item_count: usize,
    #[serde(default)]
    pub kernel_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitChangeFile {
    pub path: String,
    pub status: String,
    #[serde(default)]
    pub insertions: Option<u64>,
    #[serde(default)]
    pub deletions: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSnapshot {
    #[serde(default)]
    pub is_repo: bool,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub ahead: Option<u64>,
    #[serde(default)]
    pub behind: Option<u64>,
    #[serde(default)]
    pub files: Vec<GitChangeFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileReadResult {
    pub rel_path: String,
    pub size: u64,
    #[serde(default)]
    pub truncated: bool,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    pub name: String,
    pub size: u64,
    #[serde(default)]
    pub mtime: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowListEntry {
    pub name: String,
    pub scope: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageLedgerEntry {
    pub session_id: String,
    pub provider_id: String,
    #[serde(default)]
    pub model_id: Option<String>,
    pub used_tokens: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CockpitSummary {
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub arch: String,
    #[serde(default)]
    pub cpu_count: usize,
    #[serde(default)]
    pub total_mem_mb: u64,
    #[serde(default)]
    pub free_mem_mb: u64,
    #[serde(default)]
    pub daemon_rss_mb: u64,
    #[serde(default)]
    pub daemon_uptime_sec: u64,
    #[serde(default)]
    pub active_session_count: usize,
    #[serde(default)]
    pub available_kernel_count: usize,
    #[serde(default)]
    pub total_kernel_count: usize,
    #[serde(default)]
    pub usage_ledger_count: usize,
    #[serde(default)]
    pub usage_entries: Vec<UsageLedgerEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ShellConsoleEvent {
    Stdout {
        #[serde(rename = "consoleId")]
        console_id: String,
        data: String,
    },
    Stderr {
        #[serde(rename = "consoleId")]
        console_id: String,
        data: String,
    },
    Exit {
        #[serde(rename = "consoleId")]
        console_id: String,
        #[serde(default)]
        code: Option<i32>,
    },
    Cwd {
        #[serde(rename = "consoleId")]
        console_id: String,
        cwd: String,
    },
    Error {
        #[serde(rename = "consoleId")]
        console_id: String,
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateInfo {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocInfo {
    pub id: String,
    pub scope: String,
    pub title: String,
    #[serde(default)]
    pub source_path: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeChunkInfo {
    pub id: String,
    pub doc_id: String,
    pub scope: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchHit {
    pub chunk: KnowledgeChunkInfo,
    #[serde(default)]
    pub score: f64,
    #[serde(default)]
    pub doc_title: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchResult {
    #[serde(default)]
    pub hits: Vec<KnowledgeSearchHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudyFileInfo {
    pub name: String,
    pub rel_path: String,
    pub ext: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudyFilesResponse {
    #[serde(default)]
    pub files: Vec<StudyFileInfo>,
    #[serde(default)]
    pub saved_keys: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntryInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub root: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpProbeResultInfo {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub latency_ms: Option<u64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointFileInfo {
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointTurnInfo {
    pub turn_no: u32,
    #[serde(default)]
    pub ts: u64,
    #[serde(default)]
    pub files: Vec<CheckpointFileInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRewindResult {
    #[serde(default)]
    pub restored: Vec<String>,
    #[serde(default)]
    pub deleted: Vec<String>,
    #[serde(default)]
    pub unrestorable: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResult {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub diff: String,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntryInfo {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub kernel: String,
    #[serde(default)]
    pub deleted_at: u64,
    #[serde(default)]
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntryInfo {
    #[serde(default)]
    pub ts: u64,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRuleInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub workflow_name: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub schedule: Value,
    #[serde(default)]
    pub schedule_text: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub last_status: Option<String>,
    #[serde(default)]
    pub last_run_at: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunRecordInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub rule_id: String,
    #[serde(default)]
    pub rule_name: String,
    #[serde(default)]
    pub started_at: u64,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutomationListResponse {
    #[serde(default)]
    pub rules: Vec<AutomationRuleInfo>,
    #[serde(default)]
    pub history: Vec<AutomationRunRecordInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VasAgentPersonaInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VasAgentMessageInfo {
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub content: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VasAgentPersonasResponse {
    #[serde(default)]
    pub active_id: String,
    #[serde(default)]
    pub personas: Vec<VasAgentPersonaInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VasAgentSendResult {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub reply: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub messages: Vec<VasAgentMessageInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub head: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub is_main: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntryInfo {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub skill_count: usize,
    #[serde(default)]
    pub mcp_count: usize,
    #[serde(default)]
    pub command_count: usize,
    #[serde(default)]
    pub hook_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudyBookmarkInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub location: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudyTranslateResult {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub translation: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BdIssueInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub owner: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIssuesResult {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub issues: Vec<BdIssueInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeTagCount {
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeStatsInfo {
    #[serde(default)]
    pub total_docs: usize,
    #[serde(default)]
    pub project_docs: usize,
    #[serde(default)]
    pub global_docs: usize,
    #[serde(default)]
    pub tags: Vec<KnowledgeTagCount>,
}

// ── JSON-RPC 2.0 over stdio frames ────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcRequest {
    pub jsonrpc: String,
    pub id: u64,
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

impl RpcRequest {
    pub fn new(id: u64, method: impl Into<String>, params: Option<Value>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            method: method.into(),
            params,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcResponse {
    pub jsonrpc: String,
    pub id: u64,
    #[serde(default)]
    pub result: Option<Value>,
    #[serde(default)]
    pub error: Option<RpcError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcNotification {
    pub jsonrpc: String,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RpcIncoming {
    Response(RpcResponse),
    Notification(RpcNotification),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_sequenced_assistant_chunk() {
        let raw = r#"{"protocolVersion":1,"sessionId":"s-1","epoch":1,"seq":42,"event":{"type":"assistant.chunk","text":"hello"}}"#;
        let parsed: SequencedAgentEvent = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.seq, 42);
        assert_eq!(
            parsed.event,
            AgentEvent::AssistantChunk {
                text: "hello".into()
            }
        );
    }

    #[test]
    fn unknown_extension_event_is_forward_compatible() {
        let raw = r#"{"type":"workflow.run.started","runId":"r-1"}"#;
        let parsed: AgentEvent = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed, AgentEvent::Unknown);
    }
}
