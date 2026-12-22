//! Domain-partitioned UI state for VAS GPUI shell.
//!
//! Keeps per-session timelines, model/mode/permission/effort state, companion
//! drawer data (Files / Git / Notes), Workflow list, and Cockpit metrics isolated.

use std::collections::HashMap;

use serde_json::Value;
use vas_protocol::{
    AgentEvent, AgentModeInfo, ArchivedSessionSummary, AuditEntryInfo, AutomationRuleInfo,
    AutomationRunRecordInfo, CheckpointTurnInfo, CockpitSummary, DirEntryInfo, FileReadResult,
    GitStatusSnapshot, KernelAvailability, KnowledgeDocInfo, KnowledgeSearchHit,
    KnowledgeStatsInfo, McpProbeResultInfo, ModelInfo, NoteInfo, PermissionRequest, PlanEntry,
    PluginEntryInfo, ProjectIssuesResult, SequencedAgentEvent, SessionMeta, SkillEntryInfo,
    StudyBookmarkInfo, StudyFileInfo, ToolCallState, TrashEntryInfo, TurnPhase,
    VasAgentMessageInfo, VasAgentPersonaInfo, WorkflowListEntry, WorkflowTemplateInfo,
    WorktreeInfo,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavPage {
    Chat,
    Workflow,
    Study,
    Knowledge,
    Cockpit,
    Settings,
}

impl NavPage {
    pub const ALL: &'static [NavPage] = &[
        NavPage::Chat,
        NavPage::Workflow,
        NavPage::Study,
        NavPage::Knowledge,
        NavPage::Cockpit,
        NavPage::Settings,
    ];

    pub fn label(self) -> &'static str {
        match self {
            NavPage::Chat => "会话",
            NavPage::Workflow => "工作流",
            NavPage::Study => "研读",
            NavPage::Knowledge => "知识库",
            NavPage::Cockpit => "驾驶舱",
            NavPage::Settings => "设置",
        }
    }

    pub fn short_icon(self) -> &'static str {
        match self {
            NavPage::Chat => "💬",
            NavPage::Workflow => "⚡",
            NavPage::Study => "📖",
            NavPage::Knowledge => "📚",
            NavPage::Cockpit => "📊",
            NavPage::Settings => "⚙",
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            NavPage::Chat => "nav-chat",
            NavPage::Workflow => "nav-workflow",
            NavPage::Study => "nav-study",
            NavPage::Knowledge => "nav-knowledge",
            NavPage::Cockpit => "nav-cockpit",
            NavPage::Settings => "nav-settings",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SidebarTab {
    #[default]
    Active,
    Archives,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DrawerTab {
    #[default]
    Files,
    Git,
    Notes,
    Terminal,
    Checkpoints,
    RawLog,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SettingsTab {
    #[default]
    General,
    Kernels,
    Providers,
    Mcp,
    Skills,
    Hooks,
    Storage,
    Automation,
    Plugins,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PermissionMode {
    #[default]
    Default,
    AutoAccept,
    Readonly,
}

impl PermissionMode {
    pub const ALL: &'static [PermissionMode] = &[
        PermissionMode::Default,
        PermissionMode::AutoAccept,
        PermissionMode::Readonly,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            PermissionMode::Default => "default",
            PermissionMode::AutoAccept => "auto-accept",
            PermissionMode::Readonly => "readonly",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            PermissionMode::Default => "默认询问",
            PermissionMode::AutoAccept => "自动放行",
            PermissionMode::Readonly => "只读拦截",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum EffortLevel {
    Low,
    #[default]
    Medium,
    High,
}

impl EffortLevel {
    pub const ALL: &'static [EffortLevel] = &[
        EffortLevel::Low,
        EffortLevel::Medium,
        EffortLevel::High,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            EffortLevel::Low => "low",
            EffortLevel::Medium => "medium",
            EffortLevel::High => "high",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            EffortLevel::Low => "低",
            EffortLevel::Medium => "中",
            EffortLevel::High => "高",
        }
    }
}

#[derive(Debug, Clone)]
pub enum TimelineRow {
    User(String),
    Thought(String),
    Assistant(String),
    Tool(ToolCallState),
    Notice(String),
}

#[derive(Debug, Clone, Default)]
pub struct SessionViewState {
    pub timeline: Vec<TimelineRow>,
    pub plan: Vec<PlanEntry>,
    pub pending_permission: Option<PermissionRequest>,
    pub models: Vec<ModelInfo>,
    pub current_model: Option<String>,
    pub modes: Vec<AgentModeInfo>,
    pub current_mode: Option<String>,
    pub permission_mode: PermissionMode,
    pub effort: EffortLevel,
    pub thoughts_collapsed: bool,
    pub turn_phase: Option<TurnPhase>,
    pub used_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub busy: bool,
}

pub struct AppliedEventOutcome {
    pub status_text: Option<String>,
    /// When permission_mode is AutoAccept or Readonly, returns `(session_id, request_id, option_id)`
    /// so the shell can immediately send `session/permission_respond`.
    pub auto_permission_reply: Option<(String, String, Option<String>)>,
}

impl SessionViewState {
    pub fn apply_event(&mut self, event: AgentEvent) -> AppliedEventOutcome {
        let mut outcome = AppliedEventOutcome {
            status_text: None,
            auto_permission_reply: None,
        };
        match event {
            AgentEvent::SessionConfig {
                models,
                current_model,
                modes,
                current_mode,
            } => {
                if let Some(m) = models {
                    self.models = m;
                }
                if current_model.is_some() {
                    self.current_model = current_model;
                }
                if let Some(ms) = modes {
                    self.modes = ms;
                }
                if current_mode.is_some() {
                    self.current_mode = current_mode;
                }
            }
            AgentEvent::TurnPhase { phase, .. } => {
                self.turn_phase = Some(phase);
            }
            AgentEvent::ContextUsage {
                used_tokens,
                context_window,
            } => {
                self.used_tokens = Some(used_tokens);
                if context_window.is_some() {
                    self.context_window = context_window;
                }
            }
            AgentEvent::UserMessage { text } => {
                self.timeline.push(TimelineRow::User(text));
            }
            AgentEvent::ThoughtChunk { text } => {
                if let Some(TimelineRow::Thought(buf)) = self.timeline.last_mut() {
                    buf.push_str(&text);
                } else {
                    self.timeline.push(TimelineRow::Thought(text));
                }
            }
            AgentEvent::AssistantChunk { text } => {
                if let Some(TimelineRow::Assistant(buf)) = self.timeline.last_mut() {
                    buf.push_str(&text);
                } else {
                    self.timeline.push(TimelineRow::Assistant(text));
                }
            }
            AgentEvent::ToolStarted { tool } => {
                self.timeline.push(TimelineRow::Tool(tool));
            }
            AgentEvent::ToolUpdated {
                tool_call_id,
                patch,
            } => {
                for row in self.timeline.iter_mut().rev() {
                    if let TimelineRow::Tool(t) = row
                        && t.id == tool_call_id
                    {
                        if let Some(title) = patch.title {
                            t.title = title;
                        }
                        if let Some(status) = patch.status {
                            t.status = status;
                        }
                        if let Some(locations) = patch.locations {
                            t.locations = Some(locations);
                        }
                        if let Some(content) = patch.content {
                            t.content = Some(content);
                        }
                        if let Some(output) = patch.raw_output {
                            t.raw_output = Some(output);
                        }
                        break;
                    }
                }
            }
            AgentEvent::PlanUpdated { entries } => {
                self.plan = entries;
            }
            AgentEvent::PermissionRequested { request } => match self.permission_mode {
                PermissionMode::AutoAccept => {
                    let allow = request
                        .options
                        .iter()
                        .find(|o| o.option_id.contains("allow") || o.kind.contains("allow"))
                        .or_else(|| request.options.first())
                        .map(|o| o.option_id.clone());
                    self.timeline.push(TimelineRow::Notice(format!(
                        "已按「自动放行」策略响应权限请求: {}",
                        request.title
                    )));
                    outcome.auto_permission_reply =
                        Some((request.session_id.clone(), request.id.clone(), allow));
                    outcome.status_text = Some("已自动放行权限请求".to_string());
                }
                PermissionMode::Readonly => {
                    let reject = request
                        .options
                        .iter()
                        .find(|o| o.option_id.contains("reject") || o.kind.contains("reject"))
                        .map(|o| o.option_id.clone());
                    self.timeline.push(TimelineRow::Notice(format!(
                        "已按「只读拦截」策略拒绝权限请求: {}",
                        request.title
                    )));
                    outcome.auto_permission_reply =
                        Some((request.session_id.clone(), request.id.clone(), reject));
                    outcome.status_text = Some("已只读拦截权限请求".to_string());
                }
                PermissionMode::Default => {
                    self.pending_permission = Some(request);
                    outcome.status_text = Some("等待权限确认".to_string());
                }
            },
            AgentEvent::PermissionResolved { .. } => {
                self.pending_permission = None;
            }
            AgentEvent::Status { busy } => {
                self.busy = busy;
                if !busy {
                    self.turn_phase = None;
                }
            }
            AgentEvent::TurnCompleted { stop_reason, .. } => {
                self.busy = false;
                self.turn_phase = None;
                outcome.status_text = Some(format!("回合结束: {:?}", stop_reason));
            }
            AgentEvent::SessionClosed { reason } => {
                self.busy = false;
                self.turn_phase = None;
                self.timeline.push(TimelineRow::Notice(format!(
                    "会话已关闭{}",
                    reason.map(|r| format!(" ({r})")).unwrap_or_default()
                )));
                outcome.status_text = Some("会话已关闭".to_string());
            }
            _ => {}
        }
        outcome
    }
}

#[derive(Debug, Default)]
pub struct AppState {
    pub nav_page: Option<NavPage>,
    pub sidebar_collapsed: bool,
    pub sidebar_tab: SidebarTab,
    pub workspace_cwd: String,
    pub kernels: Vec<KernelAvailability>,
    pub selected_kernel: String,
    pub sessions: Vec<SessionMeta>,
    pub archives: Vec<ArchivedSessionSummary>,
    pub active_session_id: Option<String>,
    pub session_views: HashMap<String, SessionViewState>,
    pub settings_snapshot: Option<Value>,
    pub git_branch: Option<String>,
    // Companion drawer

    pub drawer_open: bool,
    pub drawer_tab: DrawerTab,
    pub fs_rel_dir: String,
    pub fs_entries: Vec<DirEntryInfo>,
    pub fs_preview: Option<FileReadResult>,
    pub git_status: Option<GitStatusSnapshot>,
    pub notes: Vec<NoteInfo>,
    pub active_note_name: Option<String>,
    pub active_note_content: String,
    pub terminal_lines: Vec<String>,
    pub terminal_running: bool,
    pub terminal_cwd: String,
    // Workflow Studio

    pub workflows: Vec<WorkflowListEntry>,
    pub workflow_templates: Vec<WorkflowTemplateInfo>,
    pub active_workflow_scope: String,
    pub active_workflow_name: Option<String>,
    pub active_workflow_yaml: String,
    // Knowledge Base

    pub kb_scope: String,
    pub kb_docs: Vec<KnowledgeDocInfo>,
    pub kb_hits: Vec<KnowledgeSearchHit>,
    // Study Workspace

    pub study_files: Vec<StudyFileInfo>,
    pub study_saved_keys: usize,
    pub active_study_rel: Option<String>,
    pub active_study_preview: String,
    // Checkpoints

    pub checkpoints: Vec<CheckpointTurnInfo>,
    // Cockpit

    pub cockpit: Option<CockpitSummary>,
    // Theme & Settings Center

    pub theme_id: String,
    pub settings_tab: SettingsTab,
    pub skills: Vec<SkillEntryInfo>,
    pub mcp_probes: HashMap<String, McpProbeResultInfo>,
    // Inline session rename & Command Palette 
    pub renaming_session: bool,
    pub command_palette_open: bool,
    // Git Diff, RawLog, Storage & Trash, Audit Log
    pub git_diff_path: Option<String>,
    pub git_diff_text: String,
    pub raw_log_lines: Vec<String>,
    pub workspace_stats: Option<Value>,
    pub trash_entries: Vec<TrashEntryInfo>,
    pub audit_entries: Vec<AuditEntryInfo>,
    // Automation Rules
    pub automation_rules: Vec<AutomationRuleInfo>,
    pub automation_history: Vec<AutomationRunRecordInfo>,
    // Persistent VAS Agent Companion
    pub vas_agent_open: bool,
    pub vas_agent_mode: String,
    pub vas_agent_personas: Vec<VasAgentPersonaInfo>,
    pub vas_agent_active_persona: String,
    pub vas_agent_messages: Vec<VasAgentMessageInfo>,
    pub vas_agent_busy: bool,
    // Composer history & quick menus
    pub composer_history: Vec<String>,
    pub composer_history_idx: Option<usize>,
    pub slash_menu_open: bool,
    pub mention_menu_open: bool,
    // Git Worktree Isolation
    pub worktrees: Vec<WorktreeInfo>,
    // Plugins
    pub plugins: Vec<PluginEntryInfo>,
    // Knowledge Stats & Tag Graph
    pub kb_stats: Option<KnowledgeStatsInfo>,
    // Study Translate & Bookmarks
    pub study_translation: String,
    pub study_translating: bool,
    pub study_bookmarks: Vec<StudyBookmarkInfo>,
    // Cockpit Project Issues
    pub cockpit_issues: Option<ProjectIssuesResult>,
    // Desktop Layout, Rewind Preview & Quit Guard
    pub sidebar_width: f32,
    pub drawer_width: f32,
    pub nav_compact: bool,
    pub pending_rewind_turn: Option<CheckpointTurnInfo>,
    pub quit_guard_open: bool,
}

impl AppState {
    pub fn new(initial_cwd: String) -> Self {
        Self {
            nav_page: Some(NavPage::Chat),
            sidebar_collapsed: false,
            sidebar_tab: SidebarTab::Active,
            terminal_cwd: initial_cwd.clone(),
            workspace_cwd: initial_cwd,
            kernels: Vec::new(),
            selected_kernel: "mock".to_string(),
            sessions: Vec::new(),
            archives: Vec::new(),
            active_session_id: None,
            session_views: HashMap::new(),
            settings_snapshot: None,
            git_branch: None,
            drawer_open: false,
            drawer_tab: DrawerTab::Files,
            fs_rel_dir: String::new(),
            fs_entries: Vec::new(),
            fs_preview: None,
            git_status: None,
            notes: Vec::new(),
            active_note_name: None,
            active_note_content: String::new(),
            terminal_lines: Vec::new(),
            terminal_running: false,
            workflows: Vec::new(),
            workflow_templates: Vec::new(),
            active_workflow_scope: "project".to_string(),
            active_workflow_name: None,
            active_workflow_yaml: String::new(),
            kb_scope: "all".to_string(),
            kb_docs: Vec::new(),
            kb_hits: Vec::new(),
            study_files: Vec::new(),
            study_saved_keys: 0,
            active_study_rel: None,
            active_study_preview: String::new(),
            checkpoints: Vec::new(),
            cockpit: None,
            theme_id: "ocean".to_string(),
            settings_tab: SettingsTab::General,
            skills: Vec::new(),
            mcp_probes: HashMap::new(),
            renaming_session: false,
            command_palette_open: false,
            git_diff_path: None,
            git_diff_text: String::new(),
            raw_log_lines: Vec::new(),
            workspace_stats: None,
            trash_entries: Vec::new(),
            audit_entries: Vec::new(),
            automation_rules: Vec::new(),
            automation_history: Vec::new(),
            vas_agent_open: false,
            vas_agent_mode: "chat".to_string(),
            vas_agent_personas: Vec::new(),
            vas_agent_active_persona: "builtin-default".to_string(),
            vas_agent_messages: Vec::new(),
            vas_agent_busy: false,
            composer_history: Vec::new(),
            composer_history_idx: None,
            slash_menu_open: false,
            mention_menu_open: false,
            worktrees: Vec::new(),
            plugins: Vec::new(),
            kb_stats: None,
            study_translation: String::new(),
            study_translating: false,
            study_bookmarks: Vec::new(),
            cockpit_issues: None,
            sidebar_width: 276.0,
            drawer_width: 360.0,
            nav_compact: false,
            pending_rewind_turn: None,
            quit_guard_open: false,
        }
    }

    pub fn push_terminal_line(&mut self, line: String) {
        self.terminal_lines.push(line);
        if self.terminal_lines.len() > 400 {
            let excess = self.terminal_lines.len() - 400;
            self.terminal_lines.drain(0..excess);
        }
    }

    pub fn current_page(&self) -> NavPage {
        self.nav_page.unwrap_or(NavPage::Chat)
    }

    pub fn active_meta(&self) -> Option<&SessionMeta> {
        let sid = self.active_session_id.as_deref()?;
        self.sessions.iter().find(|s| s.session_id == sid)
    }

    pub fn active_cwd(&self) -> String {
        self.active_meta()
            .map(|m| m.cwd.clone())
            .unwrap_or_else(|| self.workspace_cwd.clone())
    }

    pub fn active_view(&self) -> Option<&SessionViewState> {
        let sid = self.active_session_id.as_deref()?;
        self.session_views.get(sid)
    }

    pub fn active_view_mut(&mut self) -> Option<&mut SessionViewState> {
        let sid = self.active_session_id.as_deref()?;
        self.session_views.get_mut(sid)
    }

    pub fn apply_sequenced_event(&mut self, seq_ev: SequencedAgentEvent) -> AppliedEventOutcome {
        let view = self
            .session_views
            .entry(seq_ev.session_id.clone())
            .or_default();
        view.apply_event(seq_ev.event)
    }
}
