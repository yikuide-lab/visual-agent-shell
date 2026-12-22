//! JSON-RPC 2.0 over stdio client for `scripts/vas-daemon.mjs`.
//!
//! Uses strict LF (`0x0A`) framing (never splitting on U+2028/U+2029) to match
//! `src/main/kernels/jsonl-process.ts` semantics.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, anyhow};
use async_channel::{Receiver, Sender};
use serde_json::{Value, json};
use vas_protocol::{
    ArchivedSessionSummary, AuditEntryInfo, AutomationListResponse, CheckpointRewindResult,
    CheckpointTurnInfo, CockpitSummary, ContentBlock, DirEntryInfo, FileReadResult, GitDiffResult,
    GitStatusSnapshot, KernelAvailability, KnowledgeDocInfo, KnowledgeSearchResult,
    KnowledgeStatsInfo, McpProbeResultInfo, NoteInfo, PluginEntryInfo, ProjectIssuesResult,
    RpcIncoming, RpcRequest, SequencedAgentEvent, SessionMeta, ShellConsoleEvent, SkillEntryInfo,
    StudyBookmarkInfo, StudyFilesResponse, StudyTranslateResult, TrashEntryInfo,
    VasAgentMessageInfo, VasAgentPersonasResponse, VasAgentSendResult, WorkflowListEntry,
    WorkflowTemplateInfo, WorktreeInfo,
};

type PendingMap = Arc<Mutex<HashMap<u64, Sender<Result<Value>>>>>;

#[derive(Debug, Clone)]
pub struct DaemonSpawnConfig {
    pub node_bin: PathBuf,
    pub daemon_script: PathBuf,
    pub cwd: PathBuf,
    pub mock_only: bool,
}

impl DaemonSpawnConfig {
    pub fn from_repo_root(repo_root: impl AsRef<Path>) -> Self {
        let root = repo_root.as_ref().to_path_buf();
        Self {
            node_bin: PathBuf::from("node"),
            daemon_script: root.join("scripts").join("vas-daemon.mjs"),
            cwd: root,
            mock_only: false,
        }
    }
}

pub struct VasDaemonClient {
    child: Mutex<Option<Child>>,
    stdin: Mutex<ChildStdin>,
    next_id: AtomicU64,
    pending: PendingMap,
    events_rx: Receiver<SequencedAgentEvent>,
    shell_events_rx: Receiver<ShellConsoleEvent>,
}

impl VasDaemonClient {
    /// Spawn `vas-daemon.mjs` with `shell: false` (direct execve / CreateProcess).
    pub fn spawn(cfg: &DaemonSpawnConfig) -> Result<Arc<Self>> {
        let mut cmd = Command::new(&cfg.node_bin);
        cmd.arg(&cfg.daemon_script)
            .current_dir(&cfg.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        if cfg.mock_only {
            cmd.arg("--mock");
        }

        let mut child = cmd
            .spawn()
            .with_context(|| format!("failed to spawn vas-daemon: {:?}", cfg.daemon_script))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("vas-daemon stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("vas-daemon stdout unavailable"))?;

        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let (events_tx, events_rx) = async_channel::unbounded();
        let (shell_tx, shell_events_rx) = async_channel::unbounded();

        let pending_reader = Arc::clone(&pending);
        std::thread::Builder::new()
            .name("vas-daemon-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut buf = Vec::with_capacity(4096);
                loop {
                    buf.clear();
                    match reader.read_until(b'\n', &mut buf) {
                        Ok(0) => break, // EOF
                        Ok(_) => {
                            let line = match std::str::from_utf8(&buf) {
                                Ok(s) => s.trim_end_matches(['\r', '\n']),
                                Err(err) => {
                                    tracing::warn!("vas-daemon non-utf8 frame: {err}");
                                    continue;
                                }
                            };
                            if line.is_empty() {
                                continue;
                            }
                            match serde_json::from_str::<RpcIncoming>(line) {
                                Ok(RpcIncoming::Response(resp)) => {
                                    let waiter = pending_reader
                                        .lock()
                                        .ok()
                                        .and_then(|mut map| map.remove(&resp.id));
                                    if let Some(tx) = waiter {
                                        let outcome = if let Some(err) = resp.error {
                                            Err(anyhow!("rpc error {}: {}", err.code, err.message))
                                        } else {
                                            Ok(resp.result.unwrap_or(Value::Null))
                                        };
                                        let _ = tx.send_blocking(outcome);
                                    }
                                }
                                Ok(RpcIncoming::Notification(note)) => {
                                    if note.method == "agent/event" {
                                        if let Some(params) = note.params {
                                            match serde_json::from_value::<SequencedAgentEvent>(
                                                params,
                                            ) {
                                                Ok(ev) => {
                                                    let _ = events_tx.send_blocking(ev);
                                                }
                                                Err(err) => {
                                                    tracing::warn!(
                                                        "invalid agent/event payload: {err}"
                                                    );
                                                }
                                            }
                                        }
                                    } else if note.method == "shell/event" {
                                        if let Some(params) = note.params {
                                            if let Ok(ev) =
                                                serde_json::from_value::<ShellConsoleEvent>(params)
                                            {
                                                let _ = shell_tx.send_blocking(ev);
                                            }
                                        }
                                    }
                                }
                                Err(err) => {
                                    tracing::warn!("invalid jsonrpc frame from daemon: {err}");
                                }
                            }
                        }
                        Err(err) => {
                            tracing::error!("vas-daemon stdout read error: {err}");
                            break;
                        }
                    }
                }

                // Fail all in-flight RPC callers on EOF.
                if let Ok(mut map) = pending_reader.lock() {
                    for (_, tx) in map.drain() {
                        let _ = tx.send_blocking(Err(anyhow!("vas-daemon disconnected")));
                    }
                }
            })
            .context("failed to start vas-daemon reader thread")?;

        Ok(Arc::new(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(stdin),
            next_id: AtomicU64::new(1),
            pending,
            events_rx,
            shell_events_rx,
        }))
    }

    pub fn events(&self) -> Receiver<SequencedAgentEvent> {
        self.events_rx.clone()
    }

    pub fn shell_events(&self) -> Receiver<ShellConsoleEvent> {
        self.shell_events_rx.clone()
    }

    pub async fn request(&self, method: &str, params: Option<Value>) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = async_channel::bounded(1);

        {
            let mut map = self
                .pending
                .lock()
                .map_err(|_| anyhow!("pending map poisoned"))?;
            map.insert(id, tx);
        }

        let frame = serde_json::to_string(&RpcRequest::new(id, method, params))?;
        {
            let mut stdin = self
                .stdin
                .lock()
                .map_err(|_| anyhow!("stdin lock poisoned"))?;
            stdin.write_all(frame.as_bytes())?;
            stdin.write_all(b"\n")?;
            stdin.flush()?;
        }

        rx.recv()
            .await
            .map_err(|_| anyhow!("rpc waiter closed before response"))?
    }

    pub async fn ping(&self) -> Result<Value> {
        self.request("daemon/ping", None).await
    }

    pub async fn kernel_list(&self) -> Result<Vec<KernelAvailability>> {
        let val = self.request("kernel/list", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_create(&self, kernel: &str, cwd: &str) -> Result<SessionMeta> {
        let val = self
            .request(
                "session/create",
                Some(json!({ "kernel": kernel, "cwd": cwd })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_prompt(&self, session_id: &str, text: &str) -> Result<()> {
        let blocks = vec![ContentBlock::Text {
            text: text.to_string(),
        }];
        self.request(
            "session/prompt",
            Some(json!({ "sessionId": session_id, "blocks": blocks })),
        )
        .await?;
        Ok(())
    }

    pub async fn session_cancel(&self, session_id: &str) -> Result<()> {
        self.request("session/cancel", Some(json!({ "sessionId": session_id })))
            .await?;
        Ok(())
    }

    pub async fn session_permission_respond(
        &self,
        session_id: &str,
        request_id: &str,
        option_id: Option<&str>,
    ) -> Result<()> {
        self.request(
            "session/permission_respond",
            Some(json!({
                "sessionId": session_id,
                "requestId": request_id,
                "optionId": option_id,
            })),
        )
        .await?;
        Ok(())
    }

    pub async fn session_close(&self, session_id: &str) -> Result<()> {
        self.request("session/close", Some(json!({ "sessionId": session_id })))
            .await?;
        Ok(())
    }

    pub async fn session_list(&self) -> Result<Vec<SessionMeta>> {
        let val = self.request("session/list", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_create_with_resume(
        &self,
        kernel: &str,
        cwd: &str,
        resume_kernel_session: Option<&str>,
    ) -> Result<SessionMeta> {
        let mut payload = json!({ "kernel": kernel, "cwd": cwd });
        if let Some(rk) = resume_kernel_session {
            payload["resumeKernelSession"] = Value::String(rk.to_string());
        }
        let val = self.request("session/create", Some(payload)).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn settings_get(&self) -> Result<Value> {
        self.request("settings/get", None).await
    }

    pub async fn settings_set(&self, patch: Value) -> Result<Value> {
        self.request("settings/set", Some(json!({ "patch": patch })))
            .await
    }

    pub async fn session_archives(&self) -> Result<Vec<ArchivedSessionSummary>> {
        let val = self.request("session/archives", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_archive_load(&self, session_id: &str) -> Result<Value> {
        self.request(
            "session/archive_load",
            Some(json!({ "sessionId": session_id })),
        )
        .await
    }

    pub async fn session_delete_archive(&self, session_id: &str) -> Result<()> {
        self.request(
            "session/delete_archive",
            Some(json!({ "sessionId": session_id })),
        )
        .await?;
        Ok(())
    }

    pub async fn study_get_note(&self, rel_path: &str) -> Result<String> {
        let val = self
            .request("study/get_note", Some(json!({ "relPath": rel_path })))
            .await?;
        Ok(val
            .get("note")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string())
    }

    pub async fn study_save_note(&self, rel_path: &str, note: &str) -> Result<usize> {
        let val = self
            .request(
                "study/save_note",
                Some(json!({ "relPath": rel_path, "note": note })),
            )
            .await?;
        Ok(val
            .get("savedKeys")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize)
    }

    pub async fn git_info(&self, cwd: &str) -> Result<Value> {
        self.request("git/info", Some(json!({ "cwd": cwd }))).await
    }

    pub async fn git_status(&self, cwd: &str) -> Result<GitStatusSnapshot> {
        let val = self
            .request("git/status", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn fs_list_dir(&self, cwd: &str, rel_path: Option<&str>) -> Result<Vec<DirEntryInfo>> {
        let val = self
            .request(
                "fs/list_dir",
                Some(json!({ "cwd": cwd, "relPath": rel_path.unwrap_or("") })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn fs_read_file(&self, cwd: &str, rel_path: &str) -> Result<FileReadResult> {
        let val = self
            .request(
                "fs/read_file",
                Some(json!({ "cwd": cwd, "relPath": rel_path })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn notes_list(&self, cwd: &str) -> Result<Vec<NoteInfo>> {
        let val = self
            .request("notes/list", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn notes_read(&self, cwd: &str, name: &str) -> Result<String> {
        let val = self
            .request("notes/read", Some(json!({ "cwd": cwd, "name": name })))
            .await?;
        Ok(val
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string())
    }

    pub async fn notes_write(&self, cwd: &str, name: &str, content: &str) -> Result<()> {
        self.request(
            "notes/write",
            Some(json!({ "cwd": cwd, "name": name, "content": content })),
        )
        .await?;
        Ok(())
    }

    pub async fn workflow_list(&self, cwd: &str) -> Result<Vec<WorkflowListEntry>> {
        let val = self
            .request("workflow/list", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn workflow_read(&self, cwd: &str, scope: &str, name: &str) -> Result<String> {
        let val = self
            .request(
                "workflow/read",
                Some(json!({ "cwd": cwd, "scope": scope, "name": name })),
            )
            .await?;
        Ok(val
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string())
    }

    pub async fn cockpit_summary(&self) -> Result<CockpitSummary> {
        let val = self.request("cockpit/summary", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_set_model(&self, session_id: &str, model_id: &str) -> Result<()> {
        self.request(
            "session/set_model",
            Some(json!({ "sessionId": session_id, "modelId": model_id })),
        )
        .await?;
        Ok(())
    }

    pub async fn session_set_mode(&self, session_id: &str, mode_id: &str) -> Result<()> {
        self.request(
            "session/set_mode",
            Some(json!({ "sessionId": session_id, "modeId": mode_id })),
        )
        .await?;
        Ok(())
    }

    pub async fn session_set_effort(&self, session_id: &str, effort: &str) -> Result<()> {
        self.request(
            "session/set_effort",
            Some(json!({ "sessionId": session_id, "effort": effort })),
        )
        .await?;
        Ok(())
    }

    pub async fn session_set_permission_mode(&self, session_id: &str, mode: &str) -> Result<()> {
        self.request(
            "session/set_permission_mode",
            Some(json!({ "sessionId": session_id, "mode": mode })),
        )
        .await?;
        Ok(())
    }

    pub async fn shell_exec(&self, console_id: &str, cwd: &str, command: &str) -> Result<()> {
        self.request(
            "shell/exec",
            Some(json!({ "consoleId": console_id, "cwd": cwd, "command": command })),
        )
        .await?;
        Ok(())
    }

    pub async fn shell_kill(&self, console_id: &str) -> Result<()> {
        self.request("shell/kill", Some(json!({ "consoleId": console_id })))
            .await?;
        Ok(())
    }

    pub async fn shell_open_external(&self, cwd: &str) -> Result<Value> {
        self.request("shell/open_external", Some(json!({ "cwd": cwd })))
            .await
    }

    pub async fn workflow_write(
        &self,
        cwd: &str,
        scope: &str,
        name: &str,
        content: &str,
    ) -> Result<()> {
        self.request(
            "workflow/write",
            Some(json!({ "cwd": cwd, "scope": scope, "name": name, "content": content })),
        )
        .await?;
        Ok(())
    }

    pub async fn workflow_templates(&self) -> Result<Vec<WorkflowTemplateInfo>> {
        let val = self.request("workflow/templates", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn workflow_apply_template(&self, id: &str, cwd: &str) -> Result<Value> {
        self.request(
            "workflow/apply_template",
            Some(json!({ "id": id, "cwd": cwd })),
        )
        .await
    }

    pub async fn knowledge_list(&self, cwd: &str, scope: &str) -> Result<Vec<KnowledgeDocInfo>> {
        let val = self
            .request("knowledge/list", Some(json!({ "cwd": cwd, "scope": scope })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn knowledge_search(
        &self,
        cwd: &str,
        query: &str,
        scope: &str,
    ) -> Result<KnowledgeSearchResult> {
        let val = self
            .request(
                "knowledge/search",
                Some(json!({ "cwd": cwd, "query": query, "scope": scope })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn knowledge_upsert(
        &self,
        cwd: &str,
        scope: &str,
        title: &str,
        content: &str,
    ) -> Result<KnowledgeDocInfo> {
        let val = self
            .request(
                "knowledge/upsert",
                Some(json!({ "cwd": cwd, "scope": scope, "title": title, "content": content })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn knowledge_delete(&self, cwd: &str, scope: &str, id: &str) -> Result<()> {
        self.request(
            "knowledge/delete",
            Some(json!({ "cwd": cwd, "scope": scope, "id": id })),
        )
        .await?;
        Ok(())
    }

    pub async fn study_list_files(&self, cwd: &str) -> Result<StudyFilesResponse> {
        let val = self
            .request("study/list_files", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn skills_list(&self, cwd: &str) -> Result<Vec<SkillEntryInfo>> {
        let val = self
            .request("skills/list", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn skills_toggle(
        &self,
        cwd: &str,
        id: &str,
        enabled: bool,
    ) -> Result<Vec<SkillEntryInfo>> {
        let val = self
            .request(
                "skills/toggle",
                Some(json!({ "cwd": cwd, "id": id, "enabled": enabled })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn mcp_probe(&self, name: &str) -> Result<McpProbeResultInfo> {
        let val = self
            .request("mcp/probe", Some(json!({ "name": name })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_rename(&self, session_id: &str, title: &str) -> Result<()> {
        self.request(
            "session/rename",
            Some(json!({ "sessionId": session_id, "title": title })),
        )
        .await?;
        Ok(())
    }

    pub async fn checkpoints_list(
        &self,
        session_id: &str,
        cwd: &str,
    ) -> Result<Vec<CheckpointTurnInfo>> {
        let val = self
            .request(
                "checkpoints/list",
                Some(json!({ "sessionId": session_id, "cwd": cwd })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn checkpoints_rewind(
        &self,
        session_id: &str,
        cwd: &str,
        turn_no: u32,
    ) -> Result<CheckpointRewindResult> {
        let val = self
            .request(
                "checkpoints/rewind",
                Some(json!({ "sessionId": session_id, "cwd": cwd, "turnNo": turn_no })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn git_diff(&self, cwd: &str, path: Option<&str>) -> Result<GitDiffResult> {
        let val = self
            .request("git/diff", Some(json!({ "cwd": cwd, "path": path })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn session_raw_log(&self, session_id: &str) -> Result<Vec<String>> {
        let val = self
            .request("session/raw_log", Some(json!({ "sessionId": session_id })))
            .await?;
        let lines = val
            .get("lines")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        Ok(lines)
    }

    pub async fn dialog_pick_folder(&self) -> Result<Option<String>> {
        let val = self.request("dialog/pick_folder", None).await?;
        Ok(val.get("path").and_then(|v| v.as_str()).map(String::from))
    }

    pub async fn workspace_stats(&self) -> Result<Value> {
        self.request("workspace/stats", None).await
    }

    pub async fn workspace_clear(&self, category: &str) -> Result<u64> {
        let val = self
            .request("workspace/clear", Some(json!({ "category": category })))
            .await?;
        Ok(val.get("count").and_then(|v| v.as_u64()).unwrap_or(0))
    }

    pub async fn trash_list(&self) -> Result<Vec<TrashEntryInfo>> {
        let val = self.request("trash/list", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn trash_restore(&self, session_id: &str) -> Result<bool> {
        let val = self
            .request("trash/restore", Some(json!({ "sessionId": session_id })))
            .await?;
        Ok(val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false))
    }

    pub async fn trash_purge(&self, session_id: Option<&str>) -> Result<u64> {
        let val = self
            .request("trash/purge", Some(json!({ "sessionId": session_id })))
            .await?;
        Ok(val.get("count").and_then(|v| v.as_u64()).unwrap_or(0))
    }

    pub async fn audit_recent(&self, limit: usize) -> Result<Vec<AuditEntryInfo>> {
        let val = self
            .request("audit/recent", Some(json!({ "limit": limit })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn workflow_delete(&self, scope: &str, cwd: &str, name: &str) -> Result<()> {
        self.request(
            "workflow/delete",
            Some(json!({ "scope": scope, "cwd": cwd, "name": name })),
        )
        .await?;
        Ok(())
    }

    pub async fn workflow_copy_to_project(&self, cwd: &str, name: &str) -> Result<()> {
        self.request(
            "workflow/copy_to_project",
            Some(json!({ "cwd": cwd, "name": name })),
        )
        .await?;
        Ok(())
    }

    pub async fn automation_list(&self) -> Result<AutomationListResponse> {
        let val = self.request("automation/list", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn automation_save(&self, rule: Value) -> Result<AutomationListResponse> {
        let val = self
            .request("automation/save", Some(json!({ "rule": rule })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn automation_delete(&self, id: &str) -> Result<AutomationListResponse> {
        let val = self
            .request("automation/delete", Some(json!({ "id": id })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn automation_run_now(&self, id: &str) -> Result<Value> {
        self.request("automation/run_now", Some(json!({ "id": id })))
            .await
    }

    pub async fn vas_agent_list_personas(&self) -> Result<VasAgentPersonasResponse> {
        let val = self.request("vas_agent/list_personas", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn vas_agent_set_persona(&self, persona_id: &str) -> Result<()> {
        self.request(
            "vas_agent/set_persona",
            Some(json!({ "personaId": persona_id })),
        )
        .await?;
        Ok(())
    }

    pub async fn vas_agent_history(&self, mode: &str) -> Result<Vec<VasAgentMessageInfo>> {
        let val = self
            .request("vas_agent/history", Some(json!({ "mode": mode })))
            .await?;
        let msgs = val
            .get("messages")
            .cloned()
            .unwrap_or_else(|| json!([]));
        Ok(serde_json::from_value(msgs)?)
    }

    pub async fn vas_agent_send(&self, mode: &str, text: &str) -> Result<VasAgentSendResult> {
        let val = self
            .request("vas_agent/send", Some(json!({ "mode": mode, "text": text })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn vas_agent_clear(&self, mode: &str) -> Result<()> {
        self.request("vas_agent/clear", Some(json!({ "mode": mode })))
            .await?;
        Ok(())
    }

    pub async fn worktree_list(&self, cwd: &str) -> Result<Vec<WorktreeInfo>> {
        let val = self
            .request("worktree/list", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn worktree_create(&self, cwd: &str, branch: &str) -> Result<Value> {
        self.request(
            "worktree/create",
            Some(json!({ "cwd": cwd, "branch": branch })),
        )
        .await
    }

    pub async fn worktree_remove(&self, cwd: &str, path: &str, force: bool) -> Result<()> {
        self.request(
            "worktree/remove",
            Some(json!({ "cwd": cwd, "path": path, "force": force })),
        )
        .await?;
        Ok(())
    }

    pub async fn plugins_list(&self) -> Result<Vec<PluginEntryInfo>> {
        let val = self.request("plugins/list", None).await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn plugins_toggle(&self, name: &str, enabled: bool) -> Result<Vec<PluginEntryInfo>> {
        let val = self
            .request("plugins/toggle", Some(json!({ "name": name, "enabled": enabled })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn plugins_uninstall(&self, name: &str) -> Result<bool> {
        let val = self
            .request("plugins/uninstall", Some(json!({ "name": name })))
            .await?;
        Ok(val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false))
    }

    pub async fn skills_create(
        &self,
        cwd: &str,
        name: &str,
        description: &str,
        content: &str,
    ) -> Result<String> {
        let val = self
            .request(
                "skills/create",
                Some(json!({
                    "cwd": cwd,
                    "name": name,
                    "description": description,
                    "content": content,
                })),
            )
            .await?;
        Ok(val
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string())
    }

    pub async fn study_translate(
        &self,
        text: &str,
        target_lang: &str,
    ) -> Result<StudyTranslateResult> {
        let val = self
            .request(
                "study/translate",
                Some(json!({ "text": text, "targetLang": target_lang })),
            )
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn study_get_bookmarks(&self, rel_path: &str) -> Result<Vec<StudyBookmarkInfo>> {
        let val = self
            .request("study/get_bookmarks", Some(json!({ "relPath": rel_path })))
            .await?;
        let arr = val.get("bookmarks").cloned().unwrap_or_else(|| json!([]));
        Ok(serde_json::from_value(arr)?)
    }

    pub async fn study_save_bookmarks(
        &self,
        rel_path: &str,
        bookmarks: &[StudyBookmarkInfo],
    ) -> Result<()> {
        self.request(
            "study/save_bookmarks",
            Some(json!({ "relPath": rel_path, "bookmarks": bookmarks })),
        )
        .await?;
        Ok(())
    }

    pub async fn cockpit_issues(&self, cwd: &str) -> Result<ProjectIssuesResult> {
        let val = self
            .request("cockpit/issues", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub async fn knowledge_stats(&self, cwd: &str) -> Result<KnowledgeStatsInfo> {
        let val = self
            .request("knowledge/stats", Some(json!({ "cwd": cwd })))
            .await?;
        Ok(serde_json::from_value(val)?)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for VasDaemonClient {
    fn drop(&mut self) {
        self.shutdown();
    }
}
