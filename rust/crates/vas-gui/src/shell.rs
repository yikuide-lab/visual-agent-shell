//! Top-level VAS GPUI application shell (real RPC wiring).
//!
//! Layout: NavRail (primary modules + sidebar toggle) + collapsible Sidebar
//! (project cwd picker, kernel selector, active sessions & archives) +
//! routed Main Column (Chat+Drawer / Workflow / Cockpit / Settings / Study / Knowledge) + StatusBar.

use std::path::PathBuf;
use std::sync::Arc;

use gpui::*;
use gpui::prelude::FluentBuilder;
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    input::{Input, InputEvent, InputState},
    v_flex,
};
use serde_json::json;
use vas_client::{DaemonSpawnConfig, VasDaemonClient};
use vas_protocol::ShellConsoleEvent;

use crate::state::{
    AppState, DrawerTab, EffortLevel, NavPage, PermissionMode, SessionViewState, SettingsTab,
    SidebarTab, TimelineRow,
};
use crate::views::{
    chat::render_chat_view,
    cockpit::render_cockpit_view,
    knowledge::render_knowledge_view,
    settings::render_settings_view,
    study::render_study_view,
    vas_agent::render_vas_agent_panel,
    workflow::render_workflow_view,
};

const DEFAULT_CONSOLE_ID: &str = "drawer-console";

actions!(
    vas_gui,
    [
        ToggleCommandPalette,
        NewSession,
        ToggleSidebar,
        ToggleDrawer,
        NavChat,
        NavWorkflow,
        NavStudy,
        NavKnowledge,
        NavCockpit,
        NavSettings,
        DismissOverlay,
    ]
);

pub fn register_keybindings(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("ctrl-k", ToggleCommandPalette, None),
        KeyBinding::new("cmd-k", ToggleCommandPalette, None),
        KeyBinding::new("ctrl-n", NewSession, None),
        KeyBinding::new("cmd-n", NewSession, None),
        KeyBinding::new("ctrl-b", ToggleSidebar, None),
        KeyBinding::new("cmd-b", ToggleSidebar, None),
        KeyBinding::new("ctrl-\\", ToggleDrawer, None),
        KeyBinding::new("cmd-\\", ToggleDrawer, None),
        KeyBinding::new("ctrl-1", NavChat, None),
        KeyBinding::new("cmd-1", NavChat, None),
        KeyBinding::new("ctrl-2", NavWorkflow, None),
        KeyBinding::new("cmd-2", NavWorkflow, None),
        KeyBinding::new("ctrl-3", NavStudy, None),
        KeyBinding::new("cmd-3", NavStudy, None),
        KeyBinding::new("ctrl-4", NavKnowledge, None),
        KeyBinding::new("cmd-4", NavKnowledge, None),
        KeyBinding::new("ctrl-5", NavCockpit, None),
        KeyBinding::new("cmd-5", NavCockpit, None),
        KeyBinding::new("ctrl-6", NavSettings, None),
        KeyBinding::new("cmd-6", NavSettings, None),
        KeyBinding::new("escape", DismissOverlay, None),
    ]);
}

pub struct VasShellView {
    pub state: AppState,
    client: Option<Arc<VasDaemonClient>>,
    daemon_status: SharedString,
    composer: Entity<InputState>,
    cwd_input: Entity<InputState>,
    note_title_input: Entity<InputState>,
    note_body_input: Entity<InputState>,
    terminal_input: Entity<InputState>,
    workflow_yaml_input: Entity<InputState>,
    kb_search_input: Entity<InputState>,
    kb_title_input: Entity<InputState>,
    kb_content_input: Entity<InputState>,
    proxy_host_input: Entity<InputState>,
    proxy_port_input: Entity<InputState>,
    prov_name_input: Entity<InputState>,
    prov_url_input: Entity<InputState>,
    prov_key_input: Entity<InputState>,
    mcp_name_input: Entity<InputState>,
    mcp_cmd_input: Entity<InputState>,
    mcp_args_input: Entity<InputState>,
    rename_input: Entity<InputState>,
    cmd_palette_input: Entity<InputState>,
    sidebar_search_input: Entity<InputState>,
    study_note_input: Entity<InputState>,
    auto_name_input: Entity<InputState>,
    auto_prompt_input: Entity<InputState>,
    vas_agent_input: Entity<InputState>,
    worktree_branch_input: Entity<InputState>,
    study_translate_input: Entity<InputState>,
    study_bookmark_input: Entity<InputState>,
    skill_name_input: Entity<InputState>,
    skill_desc_input: Entity<InputState>,
    _subscriptions: Vec<Subscription>,
}

impl VasShellView {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let repo_root = resolve_repo_root();
        let initial_cwd = repo_root.to_string_lossy().to_string();

        let composer = cx.new(|cx| {
            InputState::new(window, cx).placeholder("向当前智能体内核发送指令（Enter 发送）...")
        });
        let cwd_input = cx.new(|cx| {
            let mut st = InputState::new(window, cx).placeholder("项目目录路径...");
            st.set_value(initial_cwd.clone(), window, cx);
            st
        });
        let note_title_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("笔记文件名，如 notes.md")
        });
        let note_body_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("输入笔记 Markdown 内容...")
        });
        let terminal_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("输入命令后回车运行...")
        });
        let workflow_yaml_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("选择左侧工作流加载 YAML，修改后点击保存...")
        });
        let kb_search_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("输入关键词检索项目与全局知识库（Enter 搜索）...")
        });
        let kb_title_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("知识条目标题...")
        });
        let kb_content_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("输入知识正文（自动按段落切分索引）...")
        });
        let proxy_host_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("代理主机，如 127.0.0.1")
        });
        let proxy_port_input = cx.new(|cx| {
            let mut st = InputState::new(window, cx).placeholder("端口");
            st.set_value("7890", window, cx);
            st
        });
        let prov_name_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("供应商名称，如 DeepSeek")
        });
        let prov_url_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("Base URL，如 https://api.deepseek.com/v1")
        });
        let prov_key_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("API Key（落盘加密保存）")
        });
        let mcp_name_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("名称，如 filesystem")
        });
        let mcp_cmd_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("命令，如 npx")
        });
        let mcp_args_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("空格分隔参数，如 -y @modelcontextprotocol/server-filesystem .")
        });
        let rename_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("输入新的会话标题（Enter 保存）...")
        });
        let cmd_palette_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("搜索命令、页面或主题（如：工作流 / 主题 / 导出 / 新建）...")
        });
        let sidebar_search_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("过滤会话或归档...")
        });
        let study_note_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("记录当前文档的研读心得、关键页码或待问问题...")
        });
        let auto_name_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("规则名称，如 每日代码巡检")
        });
        let auto_prompt_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("要执行的提示词或工作流目标...")
        });
        let vas_agent_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("向常驻 VAS Agent 提问（Enter 发送）...")
        });
        let worktree_branch_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("新分支名，如 feat/gpui-test")
        });
        let study_translate_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("粘贴或输入需要翻译的文档片段...")
        });
        let study_bookmark_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("书签，如 p.12 核心架构 或 直接输入标签")
        });
        let skill_name_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("Skill 名称，如 code-audit")
        });
        let skill_desc_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("Skill 简介（将写入 SKILL.md frontmatter）")
        });

        let spawn_cfg = DaemonSpawnConfig::from_repo_root(&repo_root);
        let (client, daemon_status) = match VasDaemonClient::spawn(&spawn_cfg) {
            Ok(client) => (Some(client), SharedString::from("vas-daemon 已连接")),
            Err(err) => (
                None,
                SharedString::from(format!("vas-daemon 启动失败: {err}")),
            ),
        };

        let _subscriptions = vec![
            cx.subscribe_in(&composer, window, {
                move |this, _, ev: &InputEvent, window, cx| {
                    if matches!(ev, InputEvent::PressEnter { secondary: false, shift: false }) {
                        this.send_current_prompt(window, cx);
                    }
                }
            }),
            cx.subscribe_in(&cwd_input, window, {
                move |this, _, ev: &InputEvent, _, cx| {
                    if matches!(ev, InputEvent::PressEnter { secondary: false, shift: false }) {
                        this.apply_workspace_cwd(cx);
                    }
                }
            }),
            cx.subscribe_in(&terminal_input, window, {
                move |this, _, ev: &InputEvent, window, cx| {
                    if matches!(ev, InputEvent::PressEnter { secondary: false, shift: false }) {
                        this.run_terminal_command(window, cx);
                    }
                }
            }),
            cx.subscribe_in(&kb_search_input, window, {
                move |this, _, ev: &InputEvent, _, cx| {
                    if matches!(ev, InputEvent::PressEnter { secondary: false, shift: false }) {
                        this.search_knowledge(cx);
                    }
                }
            }),
            cx.subscribe_in(&rename_input, window, {
                move |this, _, ev: &InputEvent, _, cx| {
                    if matches!(ev, InputEvent::PressEnter { secondary: false, shift: false }) {
                        this.commit_rename_session(cx);
                    }
                }
            }),
            cx.subscribe_in(&vas_agent_input, window, {
                move |this, _, ev: &InputEvent, window, cx| {
                    if matches!(ev, InputEvent::PressEnter { secondary: false, shift: false }) {
                        this.send_vas_agent_message(window, cx);
                    }
                }
            }),
        ];

        let mut view = Self {
            state: AppState::new(initial_cwd),
            client: client.clone(),
            daemon_status,
            composer,
            cwd_input,
            note_title_input,
            note_body_input,
            terminal_input,
            workflow_yaml_input,
            kb_search_input,
            kb_title_input,
            kb_content_input,
            proxy_host_input,
            proxy_port_input,
            prov_name_input,
            prov_url_input,
            prov_key_input,
            mcp_name_input,
            mcp_cmd_input,
            mcp_args_input,
            rename_input,
            cmd_palette_input,
            sidebar_search_input,
            study_note_input,
            auto_name_input,
            auto_prompt_input,
            vas_agent_input,
            worktree_branch_input,
            study_translate_input,
            study_bookmark_input,
            skill_name_input,
            skill_desc_input,
            _subscriptions,
        };

        if let Some(client) = client {
            let rx = client.events();
            let reply_client = client.clone();
            cx.spawn(async move |this, cx| {
                while let Ok(seq_event) = rx.recv().await {
                    let mut auto_reply: Option<(String, String, Option<String>)> = None;
                    let _ = this.update(cx, |view, cx| {
                        let outcome = view.state.apply_sequenced_event(seq_event);
                        if let Some(status) = outcome.status_text {
                            view.daemon_status = SharedString::from(status);
                        }
                        auto_reply = outcome.auto_permission_reply;
                        cx.notify();
                    });
                    if let Some((sid, req_id, opt_id)) = auto_reply {
                        let _ = reply_client
                            .session_permission_respond(&sid, &req_id, opt_id.as_deref())
                            .await;
                    }
                }
            })
            .detach();

            let shell_rx = client.shell_events();
            cx.spawn(async move |this, cx| {
                while let Ok(ev) = shell_rx.recv().await {
                    let _ = this.update(cx, |view, cx| {
                        match ev {
                            ShellConsoleEvent::Stdout { data, .. } => {
                                for line in data.lines() {
                                    view.state.push_terminal_line(line.to_string());
                                }
                            }
                            ShellConsoleEvent::Stderr { data, .. } => {
                                for line in data.lines() {
                                    view.state.push_terminal_line(format!("[stderr] {line}"));
                                }
                            }
                            ShellConsoleEvent::Cwd { cwd, .. } => {
                                view.state.terminal_cwd = cwd;
                            }
                            ShellConsoleEvent::Exit { code, .. } => {
                                view.state.terminal_running = false;
                                view.state.push_terminal_line(format!(
                                    "[进程退出 code={}]",
                                    code.map(|c| c.to_string()).unwrap_or_else(|| "null".into())
                                ));
                            }
                            ShellConsoleEvent::Error { message, .. } => {
                                view.state.terminal_running = false;
                                view.state.push_terminal_line(format!("[错误] {message}"));
                            }
                        }
                        cx.notify();
                    });
                }
            })
            .detach();

            view.refresh_bootstrap(cx);
        }

        view
    }

    pub fn refresh_bootstrap(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            let kernels = client.kernel_list().await.ok();
            let settings = client.settings_get().await.ok();
            let sessions = client.session_list().await.ok();
            let archives = client.session_archives().await.ok();
            let git_branch = client
                .git_info(&cwd)
                .await
                .ok()
                .and_then(|v| v.get("branch").and_then(|b| b.as_str()).map(String::from));

            let _ = this.update(cx, |view, cx| {
                if let Some(list) = kernels {
                    if !list.iter().any(|k| k.kernel == view.state.selected_kernel && k.available)
                        && let Some(first_avail) = list.iter().find(|k| k.available)
                    {
                        view.state.selected_kernel = first_avail.kernel.clone();
                    }
                    view.state.kernels = list;
                }
                if let Some(s) = settings {
                    if let Some(ui) = s.get("ui") {
                        if let Some(tid) = ui.get("theme").and_then(|t| t.as_str()) {
                            view.state.theme_id = tid.to_string();
                            crate::theme::apply_gpui_theme(tid, None, cx);
                        }
                        if let Some(w) = ui.get("gpuiSidebarWidth").and_then(|v| v.as_f64()) {
                            view.state.sidebar_width = (w as f32).clamp(220.0, 420.0);
                        }
                        if let Some(w) = ui.get("gpuiDrawerWidth").and_then(|v| v.as_f64()) {
                            view.state.drawer_width = (w as f32).clamp(280.0, 560.0);
                        }
                        if let Some(c) = ui.get("gpuiNavCompact").and_then(|v| v.as_bool()) {
                            view.state.nav_compact = c;
                        }
                    }
                    view.state.settings_snapshot = Some(s);
                }
                if let Some(list) = sessions {
                    view.state.sessions = list;
                }
                if let Some(list) = archives {
                    view.state.archives = list;
                }
                view.state.git_branch = git_branch;
                let avail_count = view.state.kernels.iter().filter(|k| k.available).count();
                view.daemon_status =
                    SharedString::from(format!("vas-daemon 就绪 · {avail_count} 个可用内核"));
                cx.notify();
            });
        })
        .detach();
    }

    pub fn apply_workspace_cwd(&mut self, cx: &mut Context<Self>) {
        let next = self.cwd_input.read(cx).value().trim().to_string();
        if next.is_empty() {
            return;
        }
        self.state.workspace_cwd = next.clone();
        self.state.terminal_cwd = next.clone();
        self.state.fs_rel_dir.clear();
        self.state.fs_preview = None;
        self.daemon_status = SharedString::from(format!("已切换工作目录: {next}"));
        cx.notify();
        self.refresh_git_status(cx);
        if self.state.drawer_open {
            self.load_fs_dir(String::new(), cx);
            self.refresh_notes(cx);
        }
        match self.state.current_page() {
            NavPage::Workflow => self.refresh_workflows(cx),
            NavPage::Knowledge => self.refresh_knowledge(cx),
            NavPage::Study => self.refresh_study_files(cx),
            _ => {}
        }
    }

    pub fn navigate_to(&mut self, page: NavPage, cx: &mut Context<Self>) {
        self.state.nav_page = Some(page);
        cx.notify();
        match page {
            NavPage::Workflow => self.refresh_workflows(cx),
            NavPage::Knowledge => self.refresh_knowledge(cx),
            NavPage::Study => self.refresh_study_files(cx),
            NavPage::Cockpit => self.refresh_cockpit(cx),
            NavPage::Settings => self.refresh_bootstrap(cx),
            NavPage::Chat => {}
        }
    }

    pub fn create_session(&mut self, cx: &mut Context<Self>) {
        let kernel = self.state.selected_kernel.clone();
        self.create_session_for_kernel(kernel, None, cx);
    }

    pub fn create_session_for_kernel(
        &mut self,
        kernel: String,
        resume_kernel_session: Option<String>,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        self.daemon_status = SharedString::from(format!("正在启动 {kernel} 会话..."));
        cx.notify();

        cx.spawn(async move |this, cx| {
            match client
                .session_create_with_resume(&kernel, &cwd, resume_kernel_session.as_deref())
                .await
            {
                Ok(meta) => {
                    let _ = this.update(cx, |view, cx| {
                        let sid = meta.session_id.clone();
                        let show_thoughts = view
                            .state
                            .settings_snapshot
                            .as_ref()
                            .and_then(|s| s.get("ui"))
                            .and_then(|u| u.get("showThoughts"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(true);
                        view.state
                            .session_views
                            .entry(sid.clone())
                            .or_insert_with(|| SessionViewState {
                                thoughts_collapsed: !show_thoughts,
                                ..SessionViewState::default()
                            });
                        view.state.active_session_id = Some(sid);
                        view.state.renaming_session = false;
                        view.state.sessions.insert(0, meta);
                        view.state.nav_page = Some(NavPage::Chat);
                        view.state.sidebar_tab = SidebarTab::Active;
                        view.daemon_status = SharedString::from(format!("{kernel} 会话已就绪"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("创建失败: {err}"));
                        if let Some(sv) = view.state.active_view_mut() {
                            sv.timeline
                                .push(TimelineRow::Notice(format!("创建会话失败: {err}")));
                        }
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn close_session(&mut self, session_id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        self.state.sessions.retain(|s| s.session_id != session_id);
        self.state.session_views.remove(&session_id);
        if self.state.active_session_id.as_deref() == Some(&session_id) {
            self.state.active_session_id = self.state.sessions.first().map(|s| s.session_id.clone());
        }
        self.daemon_status = SharedString::from("会话已关闭");
        cx.notify();

        cx.spawn(async move |_, _| {
            let _ = client.session_close(&session_id).await;
        })
        .detach();
    }

    pub fn send_current_prompt(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.composer.read(cx).value().trim().to_string();
        if text.is_empty() {
            return;
        }
        let (Some(client), Some(session_id)) =
            (self.client.clone(), self.state.active_session_id.clone())
        else {
            self.daemon_status = SharedString::from("请先创建或选择一个会话");
            cx.notify();
            return;
        };

        if self.state.composer_history.last().map(|s| s.as_str()) != Some(text.as_str()) {
            self.state.composer_history.push(text.clone());
            if self.state.composer_history.len() > 50 {
                self.state.composer_history.remove(0);
            }
        }
        self.state.composer_history_idx = None;
        self.state.slash_menu_open = false;
        self.state.mention_menu_open = false;
        self.composer
            .update(cx, |input, cx| input.set_value("", window, cx));
        if let Some(sv) = self.state.active_view_mut() {
            sv.busy = true;
        }
        cx.notify();

        cx.spawn(async move |this, cx| {
            if let Err(err) = client.session_prompt(&session_id, &text).await {
                let _ = this.update(cx, |view, cx| {
                    if let Some(sv) = view.state.session_views.get_mut(&session_id) {
                        sv.busy = false;
                        sv.timeline
                            .push(TimelineRow::Notice(format!("发送失败: {err}")));
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn cancel_turn(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(session_id)) =
            (self.client.clone(), self.state.active_session_id.clone())
        else {
            return;
        };
        cx.spawn(async move |_, _| {
            let _ = client.session_cancel(&session_id).await;
        })
        .detach();
    }

    pub fn respond_permission(&mut self, option_id: Option<String>, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let req = self
            .state
            .active_view_mut()
            .and_then(|sv| sv.pending_permission.take());
        let Some(req) = req else {
            return;
        };
        cx.notify();
        cx.spawn(async move |_, _| {
            let _ = client
                .session_permission_respond(&req.session_id, &req.id, option_id.as_deref())
                .await;
        })
        .detach();
    }

    pub fn set_permission_mode(&mut self, mode: PermissionMode, cx: &mut Context<Self>) {
        let (Some(client), Some(session_id)) =
            (self.client.clone(), self.state.active_session_id.clone())
        else {
            return;
        };
        if let Some(sv) = self.state.active_view_mut() {
            sv.permission_mode = mode;
        }
        self.daemon_status = SharedString::from(format!("权限策略已切为: {}", mode.label()));
        cx.notify();
        cx.spawn(async move |_, _| {
            let _ = client
                .session_set_permission_mode(&session_id, mode.as_str())
                .await;
        })
        .detach();
    }

    pub fn set_effort(&mut self, effort: EffortLevel, cx: &mut Context<Self>) {
        let (Some(client), Some(session_id)) =
            (self.client.clone(), self.state.active_session_id.clone())
        else {
            return;
        };
        if let Some(sv) = self.state.active_view_mut() {
            sv.effort = effort;
        }
        self.daemon_status = SharedString::from(format!("思考力度: {}", effort.label()));
        cx.notify();
        cx.spawn(async move |_, _| {
            let _ = client.session_set_effort(&session_id, effort.as_str()).await;
        })
        .detach();
    }

    pub fn set_model(&mut self, model_id: String, cx: &mut Context<Self>) {
        let (Some(client), Some(session_id)) =
            (self.client.clone(), self.state.active_session_id.clone())
        else {
            return;
        };
        if let Some(sv) = self.state.active_view_mut() {
            sv.current_model = Some(model_id.clone());
        }
        self.daemon_status = SharedString::from(format!("切换模型: {model_id}"));
        cx.notify();
        cx.spawn(async move |_, _| {
            let _ = client.session_set_model(&session_id, &model_id).await;
        })
        .detach();
    }

    pub fn set_mode(&mut self, mode_id: String, cx: &mut Context<Self>) {
        let (Some(client), Some(session_id)) =
            (self.client.clone(), self.state.active_session_id.clone())
        else {
            return;
        };
        if let Some(sv) = self.state.active_view_mut() {
            sv.current_mode = Some(mode_id.clone());
        }
        self.daemon_status = SharedString::from(format!("切换模式: {mode_id}"));
        cx.notify();
        cx.spawn(async move |_, _| {
            let _ = client.session_set_mode(&session_id, &mode_id).await;
        })
        .detach();
    }

    // ── Companion Drawer ──────────────────────────────────────────────────

    pub fn toggle_drawer(&mut self, cx: &mut Context<Self>) {
        self.state.drawer_open = !self.state.drawer_open;
        cx.notify();
        if self.state.drawer_open {
            let tab = self.state.drawer_tab;
            self.switch_drawer_tab(tab, cx);
        }
    }

    pub fn switch_drawer_tab(&mut self, tab: DrawerTab, cx: &mut Context<Self>) {
        self.state.drawer_tab = tab;
        cx.notify();
        match tab {
            DrawerTab::Files => {
                let cur = self.state.fs_rel_dir.clone();
                self.load_fs_dir(cur, cx);
            }
            DrawerTab::Git => {
                self.refresh_git_status(cx);
                self.refresh_worktrees(cx);
            }
            DrawerTab::Notes => self.refresh_notes(cx),
            DrawerTab::Terminal => {
                if self.state.terminal_cwd.is_empty() {
                    self.state.terminal_cwd = self.state.active_cwd();
                }
            }
            DrawerTab::Checkpoints => self.refresh_checkpoints(cx),
            DrawerTab::RawLog => self.refresh_raw_log(cx),
        }
    }

    pub fn load_fs_dir(&mut self, rel_dir: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            if let Ok(entries) = client
                .fs_list_dir(&cwd, if rel_dir.is_empty() { None } else { Some(&rel_dir) })
                .await
            {
                let _ = this.update(cx, |view, cx| {
                    view.state.fs_rel_dir = rel_dir;
                    view.state.fs_entries = entries;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn open_fs_file(&mut self, rel_path: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            if let Ok(file) = client.fs_read_file(&cwd, &rel_path).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.fs_preview = Some(file);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn refresh_git_status(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            if let Ok(status) = client.git_status(&cwd).await {
                let _ = this.update(cx, |view, cx| {
                    if let Some(b) = status.branch.clone() {
                        view.state.git_branch = Some(b);
                    }
                    view.state.git_status = Some(status);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn refresh_notes(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            if let Ok(notes) = client.notes_list(&cwd).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.notes = notes;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn open_note(&mut self, name: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        self.note_title_input
            .update(cx, |i, cx| i.set_value(name.clone(), window, cx));
        let body_input = self.note_body_input.clone();
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(content) = client.notes_read(&cwd, &name).await {
                let _ = this.update_in(cx, |view, window, cx| {
                    view.state.active_note_name = Some(name);
                    view.state.active_note_content = content.clone();
                    body_input.update(cx, |i, cx| i.set_value(content, window, cx));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn save_current_note(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let mut name = self.note_title_input.read(cx).value().trim().to_string();
        if name.is_empty() {
            name = "note.md".to_string();
        } else if !name.ends_with(".md") {
            name.push_str(".md");
        }
        let content = self.note_body_input.read(cx).value().to_string();
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            match client.notes_write(&cwd, &name, &content).await {
                Ok(()) => {
                    let notes = client.notes_list(&cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        view.state.active_note_name = Some(name.clone());
                        if let Some(list) = notes {
                            view.state.notes = list;
                        }
                        view.daemon_status = SharedString::from(format!("笔记已保存: {name}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("保存笔记失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    // ── Embedded Terminal ─────────────────────────────────────────────────

    pub fn run_terminal_command(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let cmd = self.terminal_input.read(cx).value().trim().to_string();
        if cmd.is_empty() {
            return;
        }
        let Some(client) = self.client.clone() else {
            return;
        };
        self.terminal_input
            .update(cx, |i, cx| i.set_value("", window, cx));
        let cwd = if self.state.terminal_cwd.is_empty() {
            self.state.active_cwd()
        } else {
            self.state.terminal_cwd.clone()
        };
        self.state.push_terminal_line(format!("$ {cmd}"));
        self.state.terminal_running = true;
        cx.notify();

        cx.spawn(async move |this, cx| {
            if let Err(err) = client.shell_exec(DEFAULT_CONSOLE_ID, &cwd, &cmd).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.terminal_running = false;
                    view.state.push_terminal_line(format!("[执行失败] {err}"));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn kill_terminal_command(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            let _ = client.shell_kill(DEFAULT_CONSOLE_ID).await;
            let _ = this.update(cx, |view, cx| {
                view.state.terminal_running = false;
                view.state.push_terminal_line("[已发送终止信号]".to_string());
                cx.notify();
            });
        })
        .detach();
    }

    pub fn open_external_terminal(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            let res = client.shell_open_external(&cwd).await;
            let _ = this.update(cx, |view, cx| {
                match res {
                    Ok(_) => {
                        view.daemon_status = SharedString::from("已打开外部终端");
                    }
                    Err(err) => {
                        view.daemon_status = SharedString::from(format!("外部终端失败: {err}"));
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    // ── Workflow ──────────────────────────────────────────────────────────

    pub fn refresh_workflows(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            let list = client.workflow_list(&cwd).await.ok();
            let templates = client.workflow_templates().await.ok();
            let _ = this.update(cx, |view, cx| {
                if let Some(list) = list {
                    view.state.workflows = list;
                }
                if let Some(tpls) = templates {
                    view.state.workflow_templates = tpls;
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn open_workflow(
        &mut self,
        scope: String,
        name: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        let yaml_input = self.workflow_yaml_input.clone();
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(yaml) = client.workflow_read(&cwd, &scope, &name).await {
                let _ = this.update_in(cx, |view, window, cx| {
                    view.state.active_workflow_scope = scope;
                    view.state.active_workflow_name = Some(name);
                    view.state.active_workflow_yaml = yaml.clone();
                    yaml_input.update(cx, |i, cx| i.set_value(yaml, window, cx));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn save_active_workflow(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(name)) = (
            self.client.clone(),
            self.state.active_workflow_name.clone(),
        ) else {
            return;
        };
        let scope = self.state.active_workflow_scope.clone();
        let cwd = self.state.workspace_cwd.clone();
        let content = self.workflow_yaml_input.read(cx).value().to_string();
        cx.spawn(async move |this, cx| {
            match client.workflow_write(&cwd, &scope, &name, &content).await {
                Ok(()) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.active_workflow_yaml = content;
                        view.daemon_status = SharedString::from(format!("工作流已保存: {name}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("保存工作流失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn apply_workflow_template(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            match client.workflow_apply_template(&id, &cwd).await {
                Ok(_) => {
                    let list = client.workflow_list(&cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(list) = list {
                            view.state.workflows = list;
                        }
                        view.daemon_status = SharedString::from(format!("已应用模板: {id}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("应用模板失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    // ── Knowledge Base ────────────────────────────────────────────────────

    pub fn refresh_knowledge(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        let scope = self.state.kb_scope.clone();
        cx.spawn(async move |this, cx| {
            let docs = client.knowledge_list(&cwd, &scope).await.ok();
            let stats = client.knowledge_stats(&cwd).await.ok();
            let _ = this.update(cx, |view, cx| {
                if let Some(docs) = docs {
                    view.state.kb_docs = docs;
                }
                if let Some(stats) = stats {
                    view.state.kb_stats = Some(stats);
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn search_knowledge_with_query(
        &mut self,
        query: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.kb_search_input
            .update(cx, |i, cx| i.set_value(query, window, cx));
        self.search_knowledge(cx);
    }

    pub fn search_knowledge(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let query = self.kb_search_input.read(cx).value().trim().to_string();
        if query.is_empty() {
            self.state.kb_hits.clear();
            cx.notify();
            return;
        }
        let cwd = self.state.workspace_cwd.clone();
        let scope = self.state.kb_scope.clone();
        cx.spawn(async move |this, cx| {
            if let Ok(res) = client.knowledge_search(&cwd, &query, &scope).await {
                let _ = this.update(cx, |view, cx| {
                    let count = res.hits.len();
                    view.state.kb_hits = res.hits;
                    view.daemon_status = SharedString::from(format!("知识库命中 {count} 条片段"));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn upsert_knowledge_doc(
        &mut self,
        scope: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let title = self.kb_title_input.read(cx).value().trim().to_string();
        let content = self.kb_content_input.read(cx).value().trim().to_string();
        if title.is_empty() || content.is_empty() {
            self.daemon_status = SharedString::from("请填写知识标题与正文内容");
            cx.notify();
            return;
        }
        let cwd = self.state.workspace_cwd.clone();
        let list_scope = self.state.kb_scope.clone();
        self.kb_title_input
            .update(cx, |i, cx| i.set_value("", window, cx));
        self.kb_content_input
            .update(cx, |i, cx| i.set_value("", window, cx));
        cx.spawn(async move |this, cx| {
            match client.knowledge_upsert(&cwd, scope, &title, &content).await {
                Ok(_) => {
                    let docs = client.knowledge_list(&cwd, &list_scope).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(docs) = docs {
                            view.state.kb_docs = docs;
                        }
                        view.daemon_status = SharedString::from(format!("已写入知识条目: {title}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("写入知识库失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn delete_knowledge_doc(&mut self, scope: String, id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        let list_scope = self.state.kb_scope.clone();
        cx.spawn(async move |this, cx| {
            if client.knowledge_delete(&cwd, &scope, &id).await.is_ok() {
                let docs = client.knowledge_list(&cwd, &list_scope).await.ok();
                let _ = this.update(cx, |view, cx| {
                    if let Some(docs) = docs {
                        view.state.kb_docs = docs;
                    }
                    view.daemon_status = SharedString::from("已删除知识条目");
                    cx.notify();
                });
            }
        })
        .detach();
    }

    // ── Study Workspace ────────────────────────────────────────

    pub fn refresh_study_files(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            if let Ok(resp) = client.study_list_files(&cwd).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.study_files = resp.files;
                    view.state.study_saved_keys = resp.saved_keys;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn open_study_file(
        &mut self,
        rel_path: String,
        ext: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.state.active_study_rel = Some(rel_path.clone());
        let is_pdf = ext.eq_ignore_ascii_case("pdf") || ext.eq_ignore_ascii_case(".pdf");
        if is_pdf {
            self.state.active_study_preview = format!(
                "[PDF 文档] {rel_path}\n\n已扫描该 PDF，可在下方记录持久化研读笔记，或点击右上角「发起伴随研读问答」结合智能体内核研读。"
            );
            cx.notify();
        }
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        let note_input = self.study_note_input.clone();
        cx.spawn_in(window, async move |this, cx| {
            let file_res = if is_pdf {
                None
            } else {
                client.fs_read_file(&cwd, &rel_path).await.ok()
            };
            let saved_note = client.study_get_note(&rel_path).await.unwrap_or_default();
            let bookmarks = client.study_get_bookmarks(&rel_path).await.unwrap_or_default();
            let _ = this.update_in(cx, |view, window, cx| {
                if let Some(file) = file_res {
                    let excerpt: String = file.content.chars().take(12000).collect();
                    view.state.active_study_preview = excerpt;
                }
                view.state.study_bookmarks = bookmarks;
                view.state.study_translation.clear();
                note_input.update(cx, |i, cx| i.set_value(saved_note, window, cx));
                cx.notify();
            });
        })
        .detach();
    }

    pub fn save_study_note(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(rel)) = (self.client.clone(), self.state.active_study_rel.clone())
        else {
            return;
        };
        let note = self.study_note_input.read(cx).value().to_string();
        self.daemon_status = SharedString::from(format!("正在保存研读笔记: {rel}..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.study_save_note(&rel, &note).await {
                Ok(saved_keys) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.study_saved_keys = saved_keys;
                        view.daemon_status =
                            SharedString::from(format!("已保存研读笔记至 study-state.json: {rel}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("保存研读笔记失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn attach_preview_to_composer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(preview) = self.state.fs_preview.clone() else {
            return;
        };
        let excerpt: String = preview.content.chars().take(1800).collect();
        let existing = self.composer.read(cx).value().to_string();
        let snippet = format!("引用文件 `{}`：\n```\n{}\n```\n", preview.rel_path, excerpt);
        let next = if existing.trim().is_empty() {
            snippet
        } else {
            format!("{existing}\n\n{snippet}")
        };
        self.composer
            .update(cx, |i, cx| i.set_value(next, window, cx));
        self.daemon_status = SharedString::from(format!("已将 {} 引用到会话输入框", preview.rel_path));
        cx.notify();
    }

    pub fn preview_archive(
        &mut self,
        arch: vas_protocol::ArchivedSessionSummary,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let sid = arch.session_id.clone();
        self.daemon_status = SharedString::from(format!("正在加载归档回放: {sid}..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.session_archive_load(&sid).await {
                Ok(val) => {
                    let _ = this.update(cx, |view, cx| {
                        let preview_id = format!("archive-preview-{sid}");
                        let mut sv = SessionViewState::default();
                        sv.timeline.push(TimelineRow::Notice(format!(
                            "归档只读回放 · 原始内核 [{}] · 共 {} 条记录（点击左侧「恢复」可继续对话）",
                            arch.kernel, arch.item_count
                        )));
                        if let Some(items) = val.get("items").and_then(|v| v.as_array()) {
                            for item in items {
                                let kind = item.get("kind").and_then(|k| k.as_str()).unwrap_or("");
                                let text = item
                                    .get("text")
                                    .or_else(|| item.get("content"))
                                    .and_then(|t| t.as_str())
                                    .unwrap_or("");
                                match kind {
                                    "user" if !text.is_empty() => {
                                        sv.timeline.push(TimelineRow::User(text.to_string()));
                                    }
                                    "thought" if !text.is_empty() => {
                                        sv.timeline.push(TimelineRow::Thought(text.to_string()));
                                    }
                                    "assistant" if !text.is_empty() => {
                                        sv.timeline.push(TimelineRow::Assistant(text.to_string()));
                                    }
                                    "tool" => {
                                        let title = item
                                            .get("title")
                                            .and_then(|t| t.as_str())
                                            .unwrap_or("工具调用");
                                        sv.timeline.push(TimelineRow::Notice(format!("工具记录: {title}")));
                                    }
                                    _ if !text.is_empty() => {
                                        sv.timeline.push(TimelineRow::Notice(text.to_string()));
                                    }
                                    _ => {}
                                }
                            }
                        }
                        if !view.state.sessions.iter().any(|s| s.session_id == preview_id) {
                            view.state.sessions.insert(
                                0,
                                vas_protocol::SessionMeta {
                                    session_id: preview_id.clone(),
                                    kernel: format!("归档:{}", arch.kernel),
                                    cwd: arch.cwd.clone(),
                                    title: if arch.title.is_empty() {
                                        format!("回放 {sid}")
                                    } else {
                                        format!("回放 · {}", arch.title)
                                    },
                                    created_at: arch.archived_at,
                                },
                            );
                        }
                        view.state.session_views.insert(preview_id.clone(), sv);
                        view.state.active_session_id = Some(preview_id);
                        view.state.nav_page = Some(NavPage::Chat);
                        view.daemon_status = SharedString::from("归档历史已加载回放");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("加载归档失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn launch_study_companion_chat(
        &mut self,
        rel_path: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let prompt = format!("请帮我研读并总结项目中的文档 `{rel_path}`，提炼核心要点并列出值得深入探讨的问题。");
        self.composer
            .update(cx, |i, cx| i.set_value(prompt, window, cx));
        self.state.nav_page = Some(NavPage::Chat);
        if self.state.active_session_id.is_none() {
            self.create_session(cx);
        } else {
            self.daemon_status = SharedString::from(format!("已预填研读问答上下文: {rel_path}"));
            cx.notify();
        }
    }

    // ── Cockpit & Settings ───────────────────────────────────────────

    pub fn refresh_cockpit(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            let summary = client.cockpit_summary().await.ok();
            let audit = client.audit_recent(80).await.ok();
            let issues = client.cockpit_issues(&cwd).await.ok();
            let _ = this.update(cx, |view, cx| {
                if let Some(summary) = summary {
                    view.state.cockpit = Some(summary);
                }
                if let Some(audit) = audit {
                    view.state.audit_entries = audit;
                }
                if let Some(issues) = issues {
                    view.state.cockpit_issues = Some(issues);
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn switch_settings_tab(&mut self, tab: SettingsTab, cx: &mut Context<Self>) {
        self.state.settings_tab = tab;
        cx.notify();
        if tab == SettingsTab::Skills {
            self.refresh_skills(cx);
        } else if tab == SettingsTab::Storage {
            self.refresh_storage_and_trash(cx);
        } else if tab == SettingsTab::Automation {
            self.refresh_automations(cx);
        } else if tab == SettingsTab::Plugins {
            self.refresh_plugins(cx);
        } else if tab == SettingsTab::Kernels || tab == SettingsTab::Mcp || tab == SettingsTab::Hooks {
            self.refresh_bootstrap(cx);
        }
    }

    pub fn set_language(&mut self, lang: &'static str, cx: &mut Context<Self>) {
        self.update_settings_patch(
            json!({ "ui": { "language": lang } }),
            &format!("界面语言已保存: {lang}"),
            cx,
        );
    }

    pub fn update_settings_patch(
        &mut self,
        patch: serde_json::Value,
        ok_msg: &str,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let msg = ok_msg.to_string();
        cx.spawn(async move |this, cx| {
            match client.settings_set(patch).await {
                Ok(updated) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.settings_snapshot = Some(updated);
                        view.daemon_status = SharedString::from(msg);
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("保存配置失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn save_network_proxy(&mut self, cx: &mut Context<Self>) {
        let host = self.proxy_host_input.read(cx).value().trim().to_string();
        let port: u16 = self
            .proxy_port_input
            .read(cx)
            .value()
            .trim()
            .parse()
            .unwrap_or(7890);
        self.update_settings_patch(
            json!({ "networkProxy": { "host": host, "port": port } }),
            &format!("已保存代理地址 {host}:{port}"),
            cx,
        );
    }

    pub fn toggle_mcp_server(&mut self, name: String, enabled: bool, cx: &mut Context<Self>) {
        let mut servers = self
            .state
            .settings_snapshot
            .as_ref()
            .and_then(|v| v.get("mcpServers"))
            .and_then(|m| m.as_object())
            .cloned()
            .unwrap_or_default();
        if let Some(entry) = servers.get_mut(&name).and_then(|v| v.as_object_mut()) {
            entry.insert("enabled".to_string(), json!(enabled));
        }
        self.update_settings_patch(
            json!({ "mcpServers": servers }),
            &format!("MCP 服务器 {name} 已{}", if enabled { "启用" } else { "禁用" }),
            cx,
        );
    }

    pub fn probe_mcp_server(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        self.daemon_status = SharedString::from(format!("正在探测 MCP: {name}..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.mcp_probe(&name).await {
                Ok(res) => {
                    let _ = this.update(cx, |view, cx| {
                        let ok = res.ok;
                        view.state.mcp_probes.insert(name.clone(), res);
                        view.daemon_status = SharedString::from(format!(
                            "MCP {name} 探测{}",
                            if ok { "成功" } else { "失败" }
                        ));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("探测 MCP 失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn add_stdio_mcp_server(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let name = self.mcp_name_input.read(cx).value().trim().to_string();
        let cmd = self.mcp_cmd_input.read(cx).value().trim().to_string();
        let args_raw = self.mcp_args_input.read(cx).value().trim().to_string();
        if name.is_empty() || cmd.is_empty() {
            self.daemon_status = SharedString::from("请填写 MCP 名称与启动命令");
            cx.notify();
            return;
        }
        let args: Vec<String> = args_raw
            .split_whitespace()
            .map(String::from)
            .collect();
        let mut servers = self
            .state
            .settings_snapshot
            .as_ref()
            .and_then(|v| v.get("mcpServers"))
            .and_then(|m| m.as_object())
            .cloned()
            .unwrap_or_default();
        servers.insert(
            name.clone(),
            json!({
                "type": "stdio",
                "enabled": true,
                "command": cmd,
                "args": args,
            }),
        );
        self.mcp_name_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.mcp_cmd_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.mcp_args_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.update_settings_patch(
            json!({ "mcpServers": servers }),
            &format!("已添加 MCP 服务器: {name}"),
            cx,
        );
    }

    pub fn refresh_skills(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            if let Ok(list) = client.skills_list(&cwd).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.skills = list;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn toggle_skill(&mut self, id: String, enabled: bool, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            if let Ok(list) = client.skills_toggle(&cwd, &id, enabled).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.skills = list;
                    view.daemon_status = SharedString::from(if enabled {
                        "已启用 Skill"
                    } else {
                        "已禁用 Skill"
                    });
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn toggle_hook(&mut self, index: usize, enabled: bool, cx: &mut Context<Self>) {
        let mut hooks = self
            .state
            .settings_snapshot
            .as_ref()
            .and_then(|v| v.get("hooks"))
            .and_then(|h| h.as_array())
            .cloned()
            .unwrap_or_default();
        if let Some(item) = hooks.get_mut(index).and_then(|v| v.as_object_mut()) {
            item.insert("enabled".to_string(), json!(enabled));
        }
        self.update_settings_patch(
            json!({ "hooks": hooks }),
            if enabled { "已启用 Hook" } else { "已禁用 Hook" },
            cx,
        );
    }

    pub fn set_theme(
        &mut self,
        theme_id: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.state.theme_id = theme_id.to_string();
        crate::theme::apply_gpui_theme(theme_id, Some(window), cx);
        cx.notify();
        let label = crate::theme::vas_theme_by_id(theme_id).label;
        self.update_settings_patch(
            json!({ "ui": { "theme": theme_id } }),
            &format!("主题已切换为: {label}"),
            cx,
        );
    }

    pub fn begin_rename_session(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(meta) = self.state.active_meta().cloned() else {
            return;
        };
        let current = if meta.title.is_empty() {
            meta.session_id.clone()
        } else {
            meta.title.clone()
        };
        self.rename_input
            .update(cx, |i, cx| i.set_value(current, window, cx));
        self.state.renaming_session = true;
        cx.notify();
    }

    pub fn cancel_rename_session(&mut self, cx: &mut Context<Self>) {
        self.state.renaming_session = false;
        cx.notify();
    }

    pub fn commit_rename_session(&mut self, cx: &mut Context<Self>) {
        let next_title = self.rename_input.read(cx).value().trim().to_string();
        self.state.renaming_session = false;
        if next_title.is_empty() {
            cx.notify();
            return;
        }
        let (Some(client), Some(sid)) = (self.client.clone(), self.state.active_session_id.clone())
        else {
            cx.notify();
            return;
        };
        if let Some(meta) = self.state.sessions.iter_mut().find(|s| s.session_id == sid) {
            meta.title = next_title.clone();
        }
        self.daemon_status = SharedString::from(format!("会话已重命名为: {next_title}"));
        cx.notify();
        cx.spawn(async move |this, cx| {
            if let Err(err) = client.session_rename(&sid, &next_title).await {
                let _ = this.update(cx, |view, cx| {
                    view.daemon_status = SharedString::from(format!("重命名失败: {err}"));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn export_session_markdown(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(meta), Some(sv)) = (
            self.client.clone(),
            self.state.active_meta().cloned(),
            self.state.active_view().cloned(),
        ) else {
            self.daemon_status = SharedString::from("没有可导出的当前会话");
            cx.notify();
            return;
        };
        let title = if meta.title.is_empty() {
            meta.session_id.clone()
        } else {
            meta.title.clone()
        };
        let safe_slug: String = title
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '-'
                }
            })
            .take(40)
            .collect();
        let trimmed = safe_slug.trim_matches('-');
        let file_name = format!(
            "session-{}.md",
            if trimmed.is_empty() { "export" } else { trimmed }
        );

        let mut md = format!(
            "# {title}\n\n- 内核: `{}`\n- 工作目录: `{}`\n\n---\n\n",
            meta.kernel, meta.cwd
        );
        for row in &sv.timeline {
            match row {
                TimelineRow::User(t) => md.push_str(&format!("## 用户\n\n{t}\n\n")),
                TimelineRow::Thought(t) => md.push_str(&format!(
                    "<details><summary>思考过程</summary>\n\n{t}\n\n</details>\n\n"
                )),
                TimelineRow::Assistant(t) => md.push_str(&format!("## 助手\n\n{t}\n\n")),
                TimelineRow::Tool(tool) => md.push_str(&format!(
                    "> 工具 `{}` ({:?})\n\n",
                    tool.title, tool.status
                )),
                TimelineRow::Notice(n) => md.push_str(&format!("> 提示: {n}\n\n")),
            }
        }
        let cwd = self.state.active_cwd();
        self.daemon_status = SharedString::from(format!("正在导出 {file_name}..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.notes_write(&cwd, &file_name, &md).await {
                Ok(_) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status =
                            SharedString::from(format!("会话已导出到工作区笔记: {file_name}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("导出笔记失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn toggle_command_palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.state.command_palette_open = !self.state.command_palette_open;
        if self.state.command_palette_open {
            self.cmd_palette_input
                .update(cx, |i, cx| i.set_value("", window, cx));
        }
        cx.notify();
    }

    pub fn delete_archive(&mut self, session_id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        self.state.archives.retain(|a| a.session_id != session_id);
        self.daemon_status = SharedString::from("正在删除历史归档...");
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.session_delete_archive(&session_id).await {
                Ok(_) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from("历史归档已删除");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("删除归档失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn save_study_to_knowledge(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(rel)) = (self.client.clone(), self.state.active_study_rel.clone())
        else {
            return;
        };
        let content = self.state.active_study_preview.trim().to_string();
        if content.is_empty() {
            self.daemon_status = SharedString::from("当前文档无可入库的文本内容");
            cx.notify();
            return;
        }
        let cwd = self.state.workspace_cwd.clone();
        self.daemon_status = SharedString::from(format!("正在将 {rel} 索引至知识库..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client
                .knowledge_upsert(&cwd, "project", &rel, &content)
                .await
            {
                Ok(_) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status =
                            SharedString::from(format!("已收入项目知识库: {rel}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("收入知识库失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn toggle_provider(&mut self, id: String, enabled: bool, cx: &mut Context<Self>) {
        let mut providers = self
            .state
            .settings_snapshot
            .as_ref()
            .and_then(|v| v.get("providers"))
            .and_then(|p| p.as_object())
            .cloned()
            .unwrap_or_default();
        if let Some(entry) = providers.get_mut(&id).and_then(|v| v.as_object_mut()) {
            entry.insert("enabled".to_string(), json!(enabled));
        }
        self.update_settings_patch(
            json!({ "providers": providers }),
            &format!("模型供应商 {id} 已{}", if enabled { "启用" } else { "禁用" }),
            cx,
        );
    }

    pub fn add_provider(
        &mut self,
        kind: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let name = self.prov_name_input.read(cx).value().trim().to_string();
        let base_url = self.prov_url_input.read(cx).value().trim().to_string();
        let api_key = self.prov_key_input.read(cx).value().trim().to_string();
        if name.is_empty() || base_url.is_empty() {
            self.daemon_status = SharedString::from("请填写供应商名称与 Base URL");
            cx.notify();
            return;
        }
        let id_slug: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
            .collect();
        let id = format!("custom-{id_slug}");
        let mut providers = self
            .state
            .settings_snapshot
            .as_ref()
            .and_then(|v| v.get("providers"))
            .and_then(|p| p.as_object())
            .cloned()
            .unwrap_or_default();
        providers.insert(
            id.clone(),
            json!({
                "id": id,
                "name": name,
                "kind": kind,
                "enabled": true,
                "source": "custom",
                "options": {
                    "baseURL": base_url,
                    "apiKey": api_key,
                },
                "models": {},
            }),
        );
        self.prov_name_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.prov_url_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.prov_key_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.update_settings_patch(
            json!({ "providers": providers }),
            &format!("已添加模型供应商: {name}"),
            cx,
        );
    }

    pub fn refresh_checkpoints(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(sid)) = (self.client.clone(), self.state.active_session_id.clone())
        else {
            self.state.checkpoints.clear();
            cx.notify();
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            if let Ok(turns) = client.checkpoints_list(&sid, &cwd).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.checkpoints = turns;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn rewind_checkpoint(&mut self, turn_no: u32, cx: &mut Context<Self>) {
        let (Some(client), Some(sid)) = (self.client.clone(), self.state.active_session_id.clone())
        else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            match client.checkpoints_rewind(&sid, &cwd, turn_no).await {
                Ok(res) => {
                    let turns = client.checkpoints_list(&sid, &cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(turns) = turns {
                            view.state.checkpoints = turns;
                        }
                        let summary = format!(
                            "已回滚至回合 #{turn_no}（恢复 {} / 删除 {} / 无法恢复 {}）",
                            res.restored.len(),
                            res.deleted.len(),
                            res.unrestorable.len()
                        );
                        view.daemon_status = SharedString::from(summary.clone());
                        if let Some(sv) = view.state.active_view_mut() {
                            sv.timeline.push(TimelineRow::Notice(summary));
                        }
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("快照回滚失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn run_active_workflow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(name) = self.state.active_workflow_name.clone() else {
            return;
        };
        let scope = self.state.active_workflow_scope.clone();
        let prompt = format!("请运行 [{scope}] 工作流 `{name}` 并实时汇报各节点执行状态与产出。");
        self.composer
            .update(cx, |i, cx| i.set_value(prompt, window, cx));
        self.create_session_for_kernel("workflow".to_string(), None, cx);
    }

    // ── Core Parity Methods ─────────────────────────────────────────

    pub fn copy_text_to_clipboard(
        &mut self,
        text: String,
        ok_msg: &'static str,
        cx: &mut Context<Self>,
    ) {
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        self.daemon_status = SharedString::from(ok_msg);
        cx.notify();
    }

    pub fn quick_start_prompt(
        &mut self,
        prompt: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.composer
            .update(cx, |i, cx| i.set_value(prompt, window, cx));
        self.state.nav_page = Some(NavPage::Chat);
        if self.state.active_session_id.is_none() {
            self.create_session(cx);
        } else {
            self.daemon_status = SharedString::from("已填入快捷指令，按 Enter 发送");
            cx.notify();
        }
    }

    pub fn load_git_diff(&mut self, path: Option<String>, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        self.state.git_diff_path = path.clone();
        self.daemon_status = SharedString::from("正在读取 Git Diff...");
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.git_diff(&cwd, path.as_deref()).await {
                Ok(res) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.git_diff_text = if res.diff.trim().is_empty() {
                            res.error.unwrap_or_else(|| "该文件暂无未提交的文本差异。".to_string())
                        } else {
                            res.diff
                        };
                        view.daemon_status = SharedString::from("Git Diff 已加载");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.git_diff_text = format!("读取 Diff 失败: {err}");
                        view.daemon_status = SharedString::from(format!("读取 Diff 失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn refresh_raw_log(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(sid)) = (self.client.clone(), self.state.active_session_id.clone())
        else {
            self.state.raw_log_lines.clear();
            cx.notify();
            return;
        };
        cx.spawn(async move |this, cx| {
            if let Ok(lines) = client.session_raw_log(&sid).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.raw_log_lines = lines;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn pick_workspace_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd_input = self.cwd_input.clone();
        self.daemon_status = SharedString::from("正在打开系统文件夹选择框...");
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            match client.dialog_pick_folder().await {
                Ok(Some(picked)) if !picked.trim().is_empty() => {
                    let _ = this.update_in(cx, |view, window, cx| {
                        cwd_input.update(cx, |i, cx| i.set_value(picked.clone(), window, cx));
                        view.apply_workspace_cwd(cx);
                    });
                }
                Ok(_) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from("已取消文件夹选择");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("打开目录选择框失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn refresh_storage_and_trash(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            let stats = client.workspace_stats().await.ok();
            let trash = client.trash_list().await.ok();
            let _ = this.update(cx, |view, cx| {
                if let Some(s) = stats {
                    view.state.workspace_stats = Some(s);
                }
                if let Some(t) = trash {
                    view.state.trash_entries = t;
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn clear_workspace_category(&mut self, category: &'static str, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        self.daemon_status = SharedString::from(format!("正在清理 {category}..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.workspace_clear(category).await {
                Ok(count) => {
                    let stats = client.workspace_stats().await.ok();
                    let trash = client.trash_list().await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(s) = stats {
                            view.state.workspace_stats = Some(s);
                        }
                        if let Some(t) = trash {
                            view.state.trash_entries = t;
                        }
                        view.daemon_status =
                            SharedString::from(format!("已清理 {category}（共 {count} 项）"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("清理失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn restore_trash(&mut self, session_id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            match client.trash_restore(&session_id).await {
                Ok(true) => {
                    let trash = client.trash_list().await.ok();
                    let archives = client.session_archives().await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(t) = trash {
                            view.state.trash_entries = t;
                        }
                        if let Some(a) = archives {
                            view.state.archives = a;
                        }
                        view.daemon_status = SharedString::from("已从回收站恢复归档");
                        cx.notify();
                    });
                }
                Ok(false) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from("未找到可恢复的回收站条目");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("恢复失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn purge_trash(&mut self, session_id: Option<String>, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            match client.trash_purge(session_id.as_deref()).await {
                Ok(count) => {
                    let trash = client.trash_list().await.ok();
                    let stats = client.workspace_stats().await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(t) = trash {
                            view.state.trash_entries = t;
                        }
                        if let Some(s) = stats {
                            view.state.workspace_stats = Some(s);
                        }
                        view.daemon_status = SharedString::from(format!("已彻底清除 {count} 项回收站条目"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("清空回收站失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn delete_active_workflow(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(name)) = (
            self.client.clone(),
            self.state.active_workflow_name.clone(),
        ) else {
            return;
        };
        let scope = self.state.active_workflow_scope.clone();
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            match client.workflow_delete(&scope, &cwd, &name).await {
                Ok(()) => {
                    let list = client.workflow_list(&cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(list) = list {
                            view.state.workflows = list;
                        }
                        view.state.active_workflow_name = None;
                        view.state.active_workflow_yaml.clear();
                        view.daemon_status = SharedString::from(format!("已删除工作流: {name}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("删除工作流失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn copy_active_workflow_to_project(&mut self, cx: &mut Context<Self>) {
        let (Some(client), Some(name)) = (
            self.client.clone(),
            self.state.active_workflow_name.clone(),
        ) else {
            return;
        };
        let cwd = self.state.workspace_cwd.clone();
        cx.spawn(async move |this, cx| {
            match client.workflow_copy_to_project(&cwd, &name).await {
                Ok(()) => {
                    let list = client.workflow_list(&cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(list) = list {
                            view.state.workflows = list;
                        }
                        view.daemon_status =
                            SharedString::from(format!("已复制全局工作流到当前项目: {name}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("复制工作流失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    // ── Automation Rules ─────────────────────────────────────────────────

    pub fn refresh_automations(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            if let Ok(res) = client.automation_list().await {
                let _ = this.update(cx, |view, cx| {
                    view.state.automation_rules = res.rules;
                    view.state.automation_history = res.history;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn create_automation_rule(
        &mut self,
        schedule_preset: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let name = self.auto_name_input.read(cx).value().trim().to_string();
        let prompt = self.auto_prompt_input.read(cx).value().trim().to_string();
        if name.is_empty() || prompt.is_empty() {
            self.daemon_status = SharedString::from("请填写规则名称与执行提示词");
            cx.notify();
            return;
        }
        let schedule = match schedule_preset {
            "hourly" => json!({ "kind": "interval", "minutes": 60 }),
            "daily" => json!({ "kind": "daily", "hour": 9, "minute": 0 }),
            _ => json!({ "kind": "manual" }),
        };
        let rule = json!({
            "name": name,
            "cwd": self.state.workspace_cwd,
            "prompt": prompt,
            "schedule": schedule,
            "enabled": true,
        });
        self.auto_name_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.auto_prompt_input.update(cx, |i, cx| i.set_value("", window, cx));
        cx.spawn(async move |this, cx| {
            match client.automation_save(rule).await {
                Ok(res) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.automation_rules = res.rules;
                        view.state.automation_history = res.history;
                        view.daemon_status = SharedString::from("自动化规则已保存");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("保存规则失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn toggle_automation_rule(
        &mut self,
        rule: vas_protocol::AutomationRuleInfo,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let next = json!({
            "id": rule.id,
            "name": rule.name,
            "cwd": rule.cwd,
            "workflowName": rule.workflow_name,
            "prompt": rule.prompt,
            "schedule": rule.schedule,
            "enabled": !rule.enabled,
        });
        cx.spawn(async move |this, cx| {
            if let Ok(res) = client.automation_save(next).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.automation_rules = res.rules;
                    view.state.automation_history = res.history;
                    view.daemon_status = SharedString::from("已更新自动化规则状态");
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn delete_automation_rule(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            if let Ok(res) = client.automation_delete(&id).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.automation_rules = res.rules;
                    view.state.automation_history = res.history;
                    view.daemon_status = SharedString::from("已删除自动化规则");
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn run_automation_now(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        self.daemon_status = SharedString::from("正在触发自动化任务...");
        cx.notify();
        cx.spawn(async move |this, cx| {
            let _ = client.automation_run_now(&id).await;
            let list = client.automation_list().await.ok();
            let _ = this.update(cx, |view, cx| {
                if let Some(res) = list {
                    view.state.automation_rules = res.rules;
                    view.state.automation_history = res.history;
                }
                view.daemon_status = SharedString::from("自动化任务已触发运行");
                cx.notify();
            });
        })
        .detach();
    }

    // ── Persistent VAS Agent Companion ───────────────────────────────────

    pub fn toggle_vas_agent_panel(&mut self, cx: &mut Context<Self>) {
        self.state.vas_agent_open = !self.state.vas_agent_open;
        cx.notify();
        if self.state.vas_agent_open {
            self.refresh_vas_agent(cx);
        }
    }

    pub fn refresh_vas_agent(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let mode = self.state.vas_agent_mode.clone();
        cx.spawn(async move |this, cx| {
            let personas = client.vas_agent_list_personas().await.ok();
            let history = client.vas_agent_history(&mode).await.ok();
            let _ = this.update(cx, |view, cx| {
                if let Some(p) = personas {
                    view.state.vas_agent_active_persona = p.active_id;
                    view.state.vas_agent_personas = p.personas;
                }
                if let Some(h) = history {
                    view.state.vas_agent_messages = h;
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn switch_vas_agent_mode(&mut self, mode: &'static str, cx: &mut Context<Self>) {
        self.state.vas_agent_mode = mode.to_string();
        cx.notify();
        self.refresh_vas_agent(cx);
    }

    pub fn set_vas_agent_persona(&mut self, persona_id: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        self.state.vas_agent_active_persona = persona_id.clone();
        cx.notify();
        cx.spawn(async move |this, cx| {
            if client.vas_agent_set_persona(&persona_id).await.is_ok() {
                let _ = this.update(cx, |view, cx| {
                    view.daemon_status = SharedString::from("已切换 VAS Agent 人设");
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn clear_vas_agent_history(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let mode = self.state.vas_agent_mode.clone();
        self.state.vas_agent_messages.clear();
        cx.notify();
        cx.spawn(async move |this, cx| {
            if client.vas_agent_clear(&mode).await.is_ok() {
                let _ = this.update(cx, |view, cx| {
                    view.daemon_status = SharedString::from("已清空伴随助手历史");
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn send_vas_agent_message(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.vas_agent_input.read(cx).value().trim().to_string();
        if text.is_empty() || self.state.vas_agent_busy {
            return;
        }
        let Some(client) = self.client.clone() else {
            return;
        };
        let mode = self.state.vas_agent_mode.clone();
        self.vas_agent_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.state.vas_agent_busy = true;
        self.state.vas_agent_messages.push(vas_protocol::VasAgentMessageInfo {
            role: "user".to_string(),
            content: text.clone(),
        });
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.vas_agent_send(&mode, &text).await {
                Ok(res) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.vas_agent_busy = false;
                        if !res.messages.is_empty() {
                            view.state.vas_agent_messages = res.messages;
                        } else if let Some(reply) = res.reply {
                            view.state.vas_agent_messages.push(vas_protocol::VasAgentMessageInfo {
                                role: "assistant".to_string(),
                                content: reply,
                            });
                        } else if let Some(err) = res.error {
                            view.state.vas_agent_messages.push(vas_protocol::VasAgentMessageInfo {
                                role: "assistant".to_string(),
                                content: format!("[提示] {err}"),
                            });
                        }
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.state.vas_agent_busy = false;
                        view.state.vas_agent_messages.push(vas_protocol::VasAgentMessageInfo {
                            role: "assistant".to_string(),
                            content: format!("[错误] {err}"),
                        });
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    // ── Composer Advanced Interactions ───────────────────────────────────

    pub fn apply_slash_command(
        &mut self,
        cmd: &'static str,
        hint: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.state.slash_menu_open = false;
        self.composer
            .update(cx, |i, cx| i.set_value(format!("{cmd} {hint}"), window, cx));
        cx.notify();
    }

    pub fn toggle_mention_menu(&mut self, cx: &mut Context<Self>) {
        self.state.mention_menu_open = !self.state.mention_menu_open;
        self.state.slash_menu_open = false;
        if self.state.mention_menu_open && self.state.fs_entries.is_empty() {
            let cur = self.state.fs_rel_dir.clone();
            self.load_fs_dir(cur, cx);
        }
        cx.notify();
    }

    pub fn insert_composer_mention(
        &mut self,
        rel_path: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let existing = self.composer.read(cx).value().to_string();
        let next = if existing.trim().is_empty() {
            format!("@{rel_path} ")
        } else {
            format!("{existing} @{rel_path} ")
        };
        self.composer
            .update(cx, |i, cx| i.set_value(next, window, cx));
        self.state.mention_menu_open = false;
        cx.notify();
    }

    pub fn cycle_composer_history(
        &mut self,
        older: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let len = self.state.composer_history.len();
        if len == 0 {
            return;
        }
        let next_idx = match (self.state.composer_history_idx, older) {
            (None, true) => Some(len - 1),
            (None, false) => None,
            (Some(i), true) => Some(i.saturating_sub(1)),
            (Some(i), false) if i + 1 < len => Some(i + 1),
            (Some(_), false) => None,
        };
        self.state.composer_history_idx = next_idx;
        let val = next_idx
            .and_then(|i| self.state.composer_history.get(i).cloned())
            .unwrap_or_default();
        self.composer.update(cx, |i, cx| i.set_value(val, window, cx));
        cx.notify();
    }

    // ── Git Worktree Isolation ───────────────────────────────────────────

    pub fn refresh_worktrees(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            if let Ok(list) = client.worktree_list(&cwd).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.worktrees = list;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn create_worktree(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let branch = self.worktree_branch_input.read(cx).value().trim().to_string();
        if branch.is_empty() {
            self.daemon_status = SharedString::from("请输入要创建的 Worktree 分支名");
            cx.notify();
            return;
        }
        let cwd = self.state.active_cwd();
        self.worktree_branch_input.update(cx, |i, cx| i.set_value("", window, cx));
        self.daemon_status = SharedString::from(format!("正在创建 Worktree 分支 {branch}..."));
        cx.notify();
        cx.spawn(async move |this, cx| {
            match client.worktree_create(&cwd, &branch).await {
                Ok(_) => {
                    let list = client.worktree_list(&cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(list) = list {
                            view.state.worktrees = list;
                        }
                        view.daemon_status = SharedString::from(format!("已创建 Worktree: {branch}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("创建 Worktree 失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn switch_to_worktree(&mut self, path: String, window: &mut Window, cx: &mut Context<Self>) {
        self.cwd_input.update(cx, |i, cx| i.set_value(path, window, cx));
        self.apply_workspace_cwd(cx);
    }

    pub fn remove_worktree(&mut self, wt_path: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let cwd = self.state.active_cwd();
        cx.spawn(async move |this, cx| {
            match client.worktree_remove(&cwd, &wt_path, false).await {
                Ok(()) => {
                    let list = client.worktree_list(&cwd).await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(list) = list {
                            view.state.worktrees = list;
                        }
                        view.daemon_status = SharedString::from("已移除 Worktree");
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("移除 Worktree 失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    // ── Workflow AI, Plugins, Skill Create, Study Translate & Bookmarks ──

    pub fn ask_agent_about_workflow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(name) = self.state.active_workflow_name.clone() else {
            return;
        };
        let yaml: String = self.state.active_workflow_yaml.chars().take(4000).collect();
        self.state.vas_agent_open = true;
        self.state.vas_agent_mode = "chat".to_string();
        let prompt = format!(
            "请帮我评审并优化工作流 `{name}` 的 YAML 步骤设计与依赖编排：\n```yaml\n{yaml}\n```"
        );
        self.vas_agent_input
            .update(cx, |i, cx| i.set_value(prompt, window, cx));
        self.send_vas_agent_message(window, cx);
    }

    pub fn refresh_plugins(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            if let Ok(plugins) = client.plugins_list().await {
                let _ = this.update(cx, |view, cx| {
                    view.state.plugins = plugins;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn toggle_plugin(&mut self, name: String, enabled: bool, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            if let Ok(plugins) = client.plugins_toggle(&name, enabled).await {
                let _ = this.update(cx, |view, cx| {
                    view.state.plugins = plugins;
                    view.daemon_status = SharedString::from(format!(
                        "插件 {name} 已{}",
                        if enabled { "启用" } else { "禁用" }
                    ));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn uninstall_plugin(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        cx.spawn(async move |this, cx| {
            match client.plugins_uninstall(&name).await {
                Ok(true) => {
                    let plugins = client.plugins_list().await.ok();
                    let _ = this.update(cx, |view, cx| {
                        if let Some(plugins) = plugins {
                            view.state.plugins = plugins;
                        }
                        view.daemon_status = SharedString::from(format!("已卸载插件: {name}"));
                        cx.notify();
                    });
                }
                _ => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("卸载插件失败: {name}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn create_project_skill(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let name = self.skill_name_input.read(cx).value().trim().to_string();
        let desc = self.skill_desc_input.read(cx).value().trim().to_string();
        if name.is_empty() {
            self.daemon_status = SharedString::from("请输入 Skill 名称");
            cx.notify();
            return;
        }
        let cwd = self.state.workspace_cwd.clone();
        let name_in = self.skill_name_input.clone();
        let desc_in = self.skill_desc_input.clone();
        cx.spawn_in(window, async move |this, cx| {
            match client.skills_create(&cwd, &name, &desc, "").await {
                Ok(path) => {
                    let skills = client.skills_list(&cwd).await.ok();
                    let _ = this.update_in(cx, |view, window, cx| {
                        if let Some(skills) = skills {
                            view.state.skills = skills;
                        }
                        name_in.update(cx, |i, cx| i.set_value("", window, cx));
                        desc_in.update(cx, |i, cx| i.set_value("", window, cx));
                        view.daemon_status = SharedString::from(format!("已创建 Skill: {path}"));
                        cx.notify();
                    });
                }
                Err(err) => {
                    let _ = this.update(cx, |view, cx| {
                        view.daemon_status = SharedString::from(format!("创建 Skill 失败: {err}"));
                        cx.notify();
                    });
                }
            }
        })
        .detach();
    }

    pub fn translate_study_snippet(&mut self, target_lang: String, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else {
            return;
        };
        let text = self.study_translate_input.read(cx).value().trim().to_string();
        if text.is_empty() {
            self.daemon_status = SharedString::from("请先输入或粘贴需要翻译的文本片段");
            cx.notify();
            return;
        }
        self.state.study_translating = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = client.study_translate(&text, &target_lang).await;
            let _ = this.update(cx, |view, cx| {
                view.state.study_translating = false;
                match res {
                    Ok(r) if r.ok => {
                        view.state.study_translation = r.translation.unwrap_or_default();
                        view.daemon_status = SharedString::from(format!("已完成翻译（{target_lang}）"));
                    }
                    Ok(r) => {
                        view.state.study_translation = r.error.unwrap_or_else(|| "翻译失败".to_string());
                    }
                    Err(err) => {
                        view.state.study_translation = format!("翻译请求异常: {err}");
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn add_study_bookmark(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(client), Some(rel)) = (self.client.clone(), self.state.active_study_rel.clone())
        else {
            return;
        };
        let raw = self.study_bookmark_input.read(cx).value().trim().to_string();
        if raw.is_empty() {
            return;
        }
        let (location, label) = match raw.split_once(' ') {
            Some((loc, lbl)) if !lbl.trim().is_empty() => (loc.trim().to_string(), lbl.trim().to_string()),
            _ => (String::new(), raw),
        };
        let id = format!("bm-{}", self.state.study_bookmarks.len() + 1);
        self.state.study_bookmarks.push(vas_protocol::StudyBookmarkInfo {
            id,
            label,
            location,
        });
        let next_bms = self.state.study_bookmarks.clone();
        self.study_bookmark_input
            .update(cx, |i, cx| i.set_value("", window, cx));
        cx.notify();
        cx.spawn(async move |this, cx| {
            if client.study_save_bookmarks(&rel, &next_bms).await.is_ok() {
                let _ = this.update(cx, |view, cx| {
                    view.daemon_status = SharedString::from("研读书签已保存");
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn remove_study_bookmark(&mut self, bm_id: String, cx: &mut Context<Self>) {
        let (Some(client), Some(rel)) = (self.client.clone(), self.state.active_study_rel.clone())
        else {
            return;
        };
        self.state.study_bookmarks.retain(|b| b.id != bm_id);
        let next_bms = self.state.study_bookmarks.clone();
        cx.notify();
        cx.spawn(async move |_, _| {
            let _ = client.study_save_bookmarks(&rel, &next_bms).await;
        })
        .detach();
    }

    // ── Resizable Panels, Compact NavRail, Rewind Preview & Quit Guard ──

    pub fn adjust_sidebar_width(&mut self, delta: f32, cx: &mut Context<Self>) {
        let next = (self.state.sidebar_width + delta).clamp(220.0, 420.0);
        self.state.sidebar_width = next;
        cx.notify();
        self.update_settings_patch(
            json!({ "ui": { "gpuiSidebarWidth": next } }),
            &format!("侧栏宽度已调整为 {}px", next as i32),
            cx,
        );
    }

    pub fn adjust_drawer_width(&mut self, delta: f32, cx: &mut Context<Self>) {
        let next = (self.state.drawer_width + delta).clamp(280.0, 560.0);
        self.state.drawer_width = next;
        cx.notify();
        self.update_settings_patch(
            json!({ "ui": { "gpuiDrawerWidth": next } }),
            &format!("抽屉宽度已调整为 {}px", next as i32),
            cx,
        );
    }

    pub fn toggle_nav_compact(&mut self, cx: &mut Context<Self>) {
        let next = !self.state.nav_compact;
        self.state.nav_compact = next;
        cx.notify();
        self.update_settings_patch(
            json!({ "ui": { "gpuiNavCompact": next } }),
            if next { "导航栏已切换为图标精简态" } else { "导航栏已切换为文字展开态" },
            cx,
        );
    }

    pub fn open_rewind_preview(
        &mut self,
        turn: vas_protocol::CheckpointTurnInfo,
        cx: &mut Context<Self>,
    ) {
        self.state.pending_rewind_turn = Some(turn);
        cx.notify();
    }

    pub fn confirm_pending_rewind(&mut self, cx: &mut Context<Self>) {
        if let Some(turn) = self.state.pending_rewind_turn.take() {
            self.rewind_checkpoint(turn.turn_no, cx);
        }
    }

    pub fn jump_to_busy_session(&mut self, cx: &mut Context<Self>) {
        if let Some((sid, _)) = self
            .state
            .session_views
            .iter()
            .find(|(_, v)| v.busy || v.pending_permission.is_some())
        {
            self.state.active_session_id = Some(sid.clone());
            self.state.nav_page = Some(NavPage::Chat);
            cx.notify();
        }
    }

    pub fn request_safe_quit(&mut self, cx: &mut Context<Self>) {
        let has_busy = self.state.session_views.values().any(|v| v.busy)
            || self.state.terminal_running
            || self.state.vas_agent_busy;
        if has_busy {
            self.state.quit_guard_open = true;
            cx.notify();
        } else {
            cx.quit();
        }
    }
}

impl Render for VasShellView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let vas = crate::theme::vas_theme_by_id(&self.state.theme_id);
        let bg = vas.bg_1;
        let sidebar_bg = vas.bg_0;
        let border = vas.border;
        let muted = vas.text_2;
        let page = self.state.current_page();

        v_flex()
            .relative()
            .size_full()
            .bg(bg)
            .text_color(vas.text_0)
            .on_action(cx.listener(|this, _: &ToggleCommandPalette, window, cx| {
                this.toggle_command_palette(window, cx);
            }))
            .on_action(cx.listener(|this, _: &NewSession, _, cx| {
                this.create_session(cx);
            }))
            .on_action(cx.listener(|this, _: &ToggleSidebar, _, cx| {
                this.state.sidebar_collapsed = !this.state.sidebar_collapsed;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleDrawer, _, cx| {
                this.toggle_drawer(cx);
            }))
            .on_action(cx.listener(|this, _: &NavChat, _, cx| {
                this.navigate_to(NavPage::Chat, cx);
            }))
            .on_action(cx.listener(|this, _: &NavWorkflow, _, cx| {
                this.navigate_to(NavPage::Workflow, cx);
            }))
            .on_action(cx.listener(|this, _: &NavStudy, _, cx| {
                this.navigate_to(NavPage::Study, cx);
            }))
            .on_action(cx.listener(|this, _: &NavKnowledge, _, cx| {
                this.navigate_to(NavPage::Knowledge, cx);
            }))
            .on_action(cx.listener(|this, _: &NavCockpit, _, cx| {
                this.navigate_to(NavPage::Cockpit, cx);
            }))
            .on_action(cx.listener(|this, _: &NavSettings, _, cx| {
                this.navigate_to(NavPage::Settings, cx);
            }))
            .on_action(cx.listener(|this, _: &DismissOverlay, _, cx| {
                if this.state.command_palette_open {
                    this.state.command_palette_open = false;
                    cx.notify();
                } else if this.state.renaming_session {
                    this.state.renaming_session = false;
                    cx.notify();
                }
            }))
            // Body: NavRail + optional Sidebar + Main Column
            .child(
                h_flex()
                    .flex_1()
                    .w_full()
                    // 1. Primary NavRail (compact / expanded toggle)
                    .child({
                        let compact = self.state.nav_compact;
                        v_flex()
                            .w(px(if compact { 52. } else { 96. }))
                            .h_full()
                            .bg(sidebar_bg)
                            .border_r_1()
                            .border_color(border)
                            .py_3()
                            .px_1()
                            .gap_1()
                            .items_center()
                            .child(
                                div()
                                    .pb_2()
                                    .font_weight(FontWeight::BOLD)
                                    .text_sm()
                                    .text_color(vas.accent)
                                    .child(if compact { "V" } else { "VAS" }),
                            )
                            .children({
                                let pending_perm_count = self
                                    .state
                                    .session_views
                                    .values()
                                    .filter(|v| v.pending_permission.is_some())
                                    .count();
                                NavPage::ALL
                                    .iter()
                                    .copied()
                                    .map(|p| {
                                        let active = page == p;
                                        let base = if compact {
                                            p.short_icon().to_string()
                                        } else {
                                            format!("{} {}", p.short_icon(), p.label())
                                        };
                                        let label = if p == NavPage::Chat && pending_perm_count > 0
                                        {
                                            format!("{base}·{pending_perm_count}")
                                        } else {
                                            base
                                        };
                                        let btn = Button::new(p.id()).xsmall().label(label);
                                        let btn = if active { btn.primary() } else { btn.ghost() };
                                        btn.on_click(cx.listener(move |this, _, _, cx| {
                                            this.navigate_to(p, cx);
                                        }))
                                    })
                                    .collect::<Vec<_>>()
                            })
                            .child(div().flex_1())
                            .child({
                                let btn = Button::new("toggle-vas-agent")
                                    .xsmall()
                                    .label(if compact { "🤖" } else { "🤖 助手" });
                                let btn = if self.state.vas_agent_open {
                                    btn.primary()
                                } else {
                                    btn.ghost()
                                };
                                btn.on_click(cx.listener(|this, _, _, cx| {
                                    this.toggle_vas_agent_panel(cx);
                                }))
                            })
                            .child(
                                Button::new("open-cmd-palette")
                                    .xsmall()
                                    .ghost()
                                    .label(if compact { "⌘" } else { "⌘ 命令" })
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.toggle_command_palette(window, cx);
                                    })),
                            )
                            .when(page == NavPage::Chat, |el| {
                                el.child(
                                    Button::new("toggle-sidebar")
                                        .xsmall()
                                        .ghost()
                                        .label(if compact {
                                            if self.state.sidebar_collapsed { "▸" } else { "◂" }
                                        } else if self.state.sidebar_collapsed {
                                            "展开侧栏"
                                        } else {
                                            "收起侧栏"
                                        })
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.state.sidebar_collapsed =
                                                !this.state.sidebar_collapsed;
                                            cx.notify();
                                        })),
                                )
                            })
                            .child(
                                Button::new("toggle-nav-compact")
                                    .xsmall()
                                    .ghost()
                                    .label(if compact { "»" } else { "« 精简" })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.toggle_nav_compact(cx);
                                    })),
                            )
                    })
                    // 2. Session Sidebar (shown in Chat mode when not collapsed, resizable)
                    .when(page == NavPage::Chat && !self.state.sidebar_collapsed, |el| {
                        let available_kernels: Vec<_> = self
                            .state
                            .kernels
                            .iter()
                            .filter(|k| k.available)
                            .cloned()
                            .collect();
                        let tab = self.state.sidebar_tab;
                        el.child(
                            v_flex()
                                .w(px(self.state.sidebar_width))
                                .h_full()
                                .bg(sidebar_bg)
                                .border_r_1()
                                .border_color(border)
                                .p_3()
                                .gap_2()
                                // Project directory picker + width controls
                                .child(
                                    h_flex()
                                        .gap_1()
                                        .items_center()
                                        .child(
                                            Button::new("sidebar-narrow")
                                                .xsmall()
                                                .ghost()
                                                .label("‹")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.adjust_sidebar_width(-32.0, cx);
                                                })),
                                        )
                                        .child(
                                            Button::new("sidebar-widen")
                                                .xsmall()
                                                .ghost()
                                                .label("›")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.adjust_sidebar_width(32.0, cx);
                                                })),
                                        )
                                        .child(div().flex_1().child(Input::new(&self.cwd_input)))
                                        .child(
                                            Button::new("pick-cwd-folder")
                                                .xsmall()
                                                .ghost()
                                                .label("浏览")
                                                .on_click(cx.listener(|this, _, window, cx| {
                                                    this.pick_workspace_folder(window, cx);
                                                })),
                                        )
                                        .child(
                                            Button::new("apply-cwd")
                                                .xsmall()
                                                .ghost()
                                                .label("切换")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.apply_workspace_cwd(cx);
                                                })),
                                        ),
                                )
                                // New session header
                                .child(
                                    h_flex()
                                        .items_center()
                                        .justify_between()
                                        .child(
                                            h_flex()
                                                .gap_1()
                                                .child({
                                                    let btn = Button::new("stab-active")
                                                        .xsmall()
                                                        .label(format!(
                                                            "活跃({})",
                                                            self.state.sessions.len()
                                                        ));
                                                    let btn = if tab == SidebarTab::Active {
                                                        btn.primary()
                                                    } else {
                                                        btn.ghost()
                                                    };
                                                    btn.on_click(cx.listener(|this, _, _, cx| {
                                                        this.state.sidebar_tab = SidebarTab::Active;
                                                        cx.notify();
                                                    }))
                                                })
                                                .child({
                                                    let btn = Button::new("stab-archives")
                                                        .xsmall()
                                                        .label(format!(
                                                            "归档({})",
                                                            self.state.archives.len()
                                                        ));
                                                    let btn = if tab == SidebarTab::Archives {
                                                        btn.primary()
                                                    } else {
                                                        btn.ghost()
                                                    };
                                                    btn.on_click(cx.listener(|this, _, _, cx| {
                                                        this.state.sidebar_tab =
                                                            SidebarTab::Archives;
                                                        this.refresh_bootstrap(cx);
                                                    }))
                                                }),
                                        )
                                        .child(
                                            Button::new("new-session")
                                                .primary()
                                                .xsmall()
                                                .label(format!("+ {}", self.state.selected_kernel))
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.create_session(cx);
                                                })),
                                        ),
                                )
                                // Available kernel chips
                                .child(
                                    h_flex()
                                        .flex_wrap()
                                        .gap_1()
                                        .children(available_kernels.into_iter().map(|k| {
                                            let kid = k.kernel.clone();
                                            let selected = self.state.selected_kernel == kid;
                                            let btn = Button::new(SharedString::from(format!(
                                                "kchip-{}",
                                                kid
                                            )))
                                            .xsmall()
                                            .label(kid.clone());
                                            let btn = if selected {
                                                btn.primary()
                                            } else {
                                                btn.ghost()
                                            };
                                            btn.on_click(cx.listener(move |this, _, _, cx| {
                                                this.state.selected_kernel = kid.clone();
                                                cx.notify();
                                            }))
                                        })),
                                )
                                // Sidebar search filter
                                .child(Input::new(&self.sidebar_search_input))
                                // Sessions or Archives list
                                .child({
                                    let q = self
                                        .sidebar_search_input
                                        .read(cx)
                                        .value()
                                        .trim()
                                        .to_lowercase();
                                    let filtered_sessions: Vec<_> = self
                                        .state
                                        .sessions
                                        .iter()
                                        .filter(|s| {
                                            q.is_empty()
                                                || s.title.to_lowercase().contains(&q)
                                                || s.kernel.to_lowercase().contains(&q)
                                                || s.session_id.to_lowercase().contains(&q)
                                        })
                                        .cloned()
                                        .collect();
                                    let filtered_archives: Vec<_> = self
                                        .state
                                        .archives
                                        .iter()
                                        .filter(|a| {
                                            q.is_empty()
                                                || a.title.to_lowercase().contains(&q)
                                                || a.kernel.to_lowercase().contains(&q)
                                                || a.session_id.to_lowercase().contains(&q)
                                        })
                                        .take(40)
                                        .cloned()
                                        .collect();
                                    v_flex()
                                        .id("sidebar-sessions-scroll")
                                        .flex_1()
                                        .overflow_y_scroll()
                                        .gap_1()
                                        .when(tab == SidebarTab::Active, |list| {
                                            let mut groups: Vec<(String, Vec<vas_protocol::SessionMeta>)> = Vec::new();
                                            for s in filtered_sessions {
                                                if let Some((_, items)) = groups.iter_mut().find(|(cwd, _)| cwd == &s.cwd) {
                                                    items.push(s);
                                                } else {
                                                    groups.push((s.cwd.clone(), vec![s]));
                                                }
                                            }
                                            list.children(groups.into_iter().map(|(cwd, items)| {
                                                let folder_name = std::path::Path::new(&cwd)
                                                    .file_name()
                                                    .and_then(|n| n.to_str())
                                                    .filter(|n| !n.is_empty())
                                                    .unwrap_or(&cwd)
                                                    .to_string();
                                                v_flex()
                                                    .gap_1()
                                                    .pb_1()
                                                    .child(
                                                        div()
                                                            .px_1()
                                                            .pt_1()
                                                            .text_xs()
                                                            .font_weight(FontWeight::SEMIBOLD)
                                                            .text_color(muted)
                                                            .child(format!("📁 {folder_name} ({})", items.len())),
                                                    )
                                                    .children(items.into_iter().map(|s| {
                                                        let is_active = self
                                                            .state
                                                            .active_session_id
                                                            .as_deref()
                                                            == Some(&s.session_id);
                                                        let dot_color = self
                                                            .state
                                                            .session_views
                                                            .get(&s.session_id)
                                                            .map(|sv| {
                                                                if sv.pending_permission.is_some() {
                                                                    vas.amber
                                                                } else if sv.busy {
                                                                    vas.accent
                                                                } else {
                                                                    vas.green
                                                                }
                                                            })
                                                            .unwrap_or(vas.green);
                                                        let sid = s.session_id.clone();
                                                        let close_sid = s.session_id.clone();
                                                        let label = format!(
                                                            "{} [{}]",
                                                            if s.title.is_empty() {
                                                                &s.session_id
                                                            } else {
                                                                &s.title
                                                            },
                                                            s.kernel
                                                        );
                                                        let btn = Button::new(SharedString::from(format!(
                                                            "sess-{}",
                                                            s.session_id
                                                        )))
                                                        .small()
                                                        .label(label);
                                                        let btn = if is_active {
                                                            btn.primary()
                                                        } else {
                                                            btn.ghost()
                                                        };
                                                        h_flex()
                                                            .gap_1()
                                                            .items_center()
                                                            .child(
                                                                div()
                                                                    .w(px(7.))
                                                                    .h(px(7.))
                                                                    .rounded_full()
                                                                    .bg(dot_color),
                                                            )
                                                            .child(div().flex_1().child(btn.on_click(
                                                                cx.listener(move |this, _, _, cx| {
                                                                    this.state.active_session_id =
                                                                        Some(sid.clone());
                                                                    this.state.renaming_session = false;
                                                                    cx.notify();
                                                                }),
                                                            )))
                                                            .child(
                                                                Button::new(SharedString::from(format!(
                                                                    "close-{}",
                                                                    s.session_id
                                                                )))
                                                                .xsmall()
                                                                .ghost()
                                                                .label("×")
                                                                .on_click(cx.listener(
                                                                    move |this, _, _, cx| {
                                                                        this.close_session(
                                                                            close_sid.clone(),
                                                                            cx,
                                                                        );
                                                                    },
                                                                )),
                                                            )
                                                    }))
                                            }))
                                        })
                                        .when(tab == SidebarTab::Archives, |list| {
                                            list.when(filtered_archives.is_empty(), |e| {
                                                e.child(
                                                    div()
                                                        .text_xs()
                                                        .text_color(muted)
                                                        .child("暂无匹配的历史会话归档。"),
                                                )
                                            })
                                            .children(filtered_archives.into_iter().map(|arch| {
                                                let kernel = arch.kernel.clone();
                                                let resume = arch.kernel_session_id.clone();
                                                let del_sid = arch.session_id.clone();
                                                let preview_arch = arch.clone();
                                                let title = if arch.title.is_empty() {
                                                    arch.session_id.clone()
                                                } else {
                                                    arch.title.clone()
                                                };
                                                h_flex()
                                                    .gap_1()
                                                    .items_center()
                                                    .child(
                                                        div().flex_1().child(
                                                            Button::new(SharedString::from(
                                                                format!("arch-{}", arch.session_id),
                                                            ))
                                                            .xsmall()
                                                            .ghost()
                                                            .label(format!(
                                                                "恢复: {title} [{} · {}条]",
                                                                arch.kernel, arch.item_count
                                                            ))
                                                            .on_click(cx.listener(
                                                                move |this, _, _, cx| {
                                                                    this.create_session_for_kernel(
                                                                        kernel.clone(),
                                                                        resume.clone(),
                                                                        cx,
                                                                    );
                                                                },
                                                            )),
                                                        ),
                                                    )
                                                    .child(
                                                        Button::new(SharedString::from(format!(
                                                            "prev-arch-{}",
                                                            arch.session_id
                                                        )))
                                                        .xsmall()
                                                        .ghost()
                                                        .label("回放")
                                                        .on_click(cx.listener(
                                                            move |this, _, _, cx| {
                                                                this.preview_archive(
                                                                    preview_arch.clone(),
                                                                    cx,
                                                                );
                                                            },
                                                        )),
                                                    )
                                                    .child(
                                                        Button::new(SharedString::from(format!(
                                                            "del-arch-{}",
                                                            arch.session_id
                                                        )))
                                                        .xsmall()
                                                        .ghost()
                                                        .label("×")
                                                        .on_click(cx.listener(
                                                            move |this, _, _, cx| {
                                                                this.delete_archive(
                                                                    del_sid.clone(),
                                                                    cx,
                                                                );
                                                            },
                                                        )),
                                                    )
                                            }))
                                        })
                                }),
                        )
                    })
                    // 3. Routed Main View
                    .child(match page {
                        NavPage::Chat => render_chat_view(
                            self,
                            &self.composer,
                            &self.rename_input,
                            &self.note_title_input,
                            &self.note_body_input,
                            &self.terminal_input,
                            &self.worktree_branch_input,
                            cx,
                        )
                        .into_any_element(),
                        NavPage::Workflow => {
                            render_workflow_view(self, &self.workflow_yaml_input, cx)
                                .into_any_element()
                        }
                        NavPage::Study => render_study_view(
                            self,
                            &self.study_note_input,
                            &self.study_translate_input,
                            &self.study_bookmark_input,
                            cx,
                        )
                        .into_any_element(),
                        NavPage::Knowledge => render_knowledge_view(
                            self,
                            &self.kb_search_input,
                            &self.kb_title_input,
                            &self.kb_content_input,
                            cx,
                        )
                        .into_any_element(),
                        NavPage::Cockpit => render_cockpit_view(self, cx).into_any_element(),
                        NavPage::Settings => render_settings_view(
                            self,
                            &self.proxy_host_input,
                            &self.proxy_port_input,
                            &self.prov_name_input,
                            &self.prov_url_input,
                            &self.prov_key_input,
                            &self.mcp_name_input,
                            &self.mcp_cmd_input,
                            &self.mcp_args_input,
                            &self.auto_name_input,
                            &self.auto_prompt_input,
                            &self.skill_name_input,
                            &self.skill_desc_input,
                            cx,
                        )
                        .into_any_element(),
                    })
                    // 4. Persistent Global VAS Agent Companion Panel
                    .when(self.state.vas_agent_open, |el| {
                        el.child(render_vas_agent_panel(self, &self.vas_agent_input, cx))
                    }),
            )
            // Bottom StatusBar (background task pill & safe quit guard)
            .child({
                let busy_sessions = self
                    .state
                    .session_views
                    .values()
                    .filter(|v| v.busy)
                    .count();
                let bg_count = busy_sessions
                    + usize::from(self.state.terminal_running)
                    + usize::from(self.state.vas_agent_busy);
                h_flex()
                    .h(px(28.))
                    .w_full()
                    .px_3()
                    .border_t_1()
                    .border_color(border)
                    .bg(sidebar_bg)
                    .items_center()
                    .justify_between()
                    .text_xs()
                    .text_color(muted)
                    .child(
                        h_flex()
                            .gap_2()
                            .items_center()
                            .child(self.daemon_status.clone())
                            .when(bg_count > 0, |row| {
                                row.child(
                                    Button::new("statusbar-bg-pill")
                                        .xsmall()
                                        .ghost()
                                        .label(format!("⚡ {bg_count} 个后台任务运行中"))
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.jump_to_busy_session(cx);
                                        })),
                                )
                            }),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .items_center()
                            .child(format!(
                                "主题: {} · 活跃会话: {} · 内核: {}",
                                vas.label,
                                self.state.sessions.len(),
                                self.state.selected_kernel
                            ))
                            .child(
                                Button::new("statusbar-safe-quit")
                                    .xsmall()
                                    .ghost()
                                    .label("安全退出")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.request_safe_quit(cx);
                                    })),
                            ),
                    )
            })
            // Command Palette Overlay (theme polish)
            .when(self.state.command_palette_open, |root| {
                let q = self.cmd_palette_input.read(cx).value().trim().to_lowercase();
                let matches = |label: &str, kw: &str| -> bool {
                    q.is_empty()
                        || label.to_lowercase().contains(&q)
                        || kw.to_lowercase().contains(&q)
                };
                root.child(
                    div()
                        .id("cmd-palette-backdrop")
                        .absolute()
                        .inset_0()
                        .bg(Hsla { a: 0.62, ..vas.bg_0 })
                        .flex()
                        .items_start()
                        .justify_center()
                        .pt(px(72.))
                        .child(
                            v_flex()
                                .w(px(540.))
                                .max_h(px(520.))
                                .p_4()
                                .gap_3()
                                .rounded_lg()
                                .shadow_lg()
                                .border_1()
                                .border_color(vas.border_card)
                                .bg(vas.bg_1)
                                .text_color(vas.text_0)
                                .child(
                                    h_flex()
                                        .items_center()
                                        .justify_between()
                                        .child(
                                            div()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .child("快捷命令面板"),
                                        )
                                        .child(
                                            Button::new("close-cmd-palette")
                                                .xsmall()
                                                .ghost()
                                                .label("关闭")
                                                .on_click(cx.listener(|this, _, window, cx| {
                                                    this.toggle_command_palette(window, cx);
                                                })),
                                        ),
                                )
                                .child(Input::new(&self.cmd_palette_input))
                                .child(
                                    v_flex()
                                        .id("cmd-palette-scroll")
                                        .max_h(px(360.))
                                        .overflow_y_scroll()
                                        .gap_1()
                                        // Quick Actions
                                        .when(matches("新建会话", "new session chat"), |el| {
                                            el.child(
                                                Button::new("cmd-new-sess")
                                                    .small()
                                                    .ghost()
                                                    .label(format!(
                                                        "操作 · 新建 {} 会话",
                                                        self.state.selected_kernel
                                                    ))
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.state.command_palette_open = false;
                                                        this.create_session(cx);
                                                    })),
                                            )
                                        })
                                        .when(matches("切换右侧抽屉", "drawer files git notes terminal"), |el| {
                                            el.child(
                                                Button::new("cmd-toggle-drawer")
                                                    .small()
                                                    .ghost()
                                                    .label("操作 · 展开/收起右侧伴随抽屉")
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.state.command_palette_open = false;
                                                        this.toggle_drawer(cx);
                                                    })),
                                            )
                                        })
                                        .when(matches("导出当前会话为 Markdown 笔记", "export markdown note"), |el| {
                                            el.child(
                                                Button::new("cmd-export-md")
                                                    .small()
                                                    .ghost()
                                                    .label("操作 · 导出当前会话为 Markdown 笔记")
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.state.command_palette_open = false;
                                                        this.export_session_markdown(cx);
                                                    })),
                                            )
                                        })
                                        // Page navigation
                                        .children(
                                            NavPage::ALL
                                                .iter()
                                                .copied()
                                                .filter(|p| matches(p.label(), p.id()))
                                                .map(|p| {
                                                    Button::new(SharedString::from(format!(
                                                        "cmd-nav-{}",
                                                        p.id()
                                                    )))
                                                    .small()
                                                    .ghost()
                                                    .label(format!("页面 · 跳转到 {}", p.label()))
                                                    .on_click(cx.listener(move |this, _, _, cx| {
                                                        this.state.command_palette_open = false;
                                                        this.navigate_to(p, cx);
                                                    }))
                                                }),
                                        )
                                        // 6 VAS themes quick switch
                                        .children(
                                            crate::theme::ALL_THEME_IDS
                                                .iter()
                                                .copied()
                                                .filter(|tid| {
                                                    let t = crate::theme::vas_theme_by_id(tid);
                                                    matches(t.label, &format!("theme 主题 {tid}"))
                                                })
                                                .map(|tid| {
                                                    let t = crate::theme::vas_theme_by_id(tid);
                                                    let active = self.state.theme_id == tid;
                                                    let btn = Button::new(SharedString::from(
                                                        format!("cmd-theme-{tid}"),
                                                    ))
                                                    .small()
                                                    .label(format!(
                                                        "主题 · 切换为 {} ({tid})",
                                                        t.label
                                                    ));
                                                    let btn = if active {
                                                        btn.primary()
                                                    } else {
                                                        btn.ghost()
                                                    };
                                                    btn.on_click(cx.listener(
                                                        move |this, _, window, cx| {
                                                            this.state.command_palette_open = false;
                                                            this.set_theme(tid, window, cx);
                                                        },
                                                    ))
                                                }),
                                        ),
                                ),
                        ),
                )
            })
            // Checkpoint Rewind Preview Modal
            .when_some(self.state.pending_rewind_turn.clone(), |root, turn| {
                root.child(
                    div()
                        .id("rewind-preview-backdrop")
                        .absolute()
                        .inset_0()
                        .bg(Hsla { a: 0.62, ..vas.bg_0 })
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(
                            v_flex()
                                .w(px(480.))
                                .p_4()
                                .gap_3()
                                .rounded_lg()
                                .shadow_lg()
                                .border_1()
                                .border_color(vas.border_card)
                                .bg(vas.bg_1)
                                .text_color(vas.text_0)
                                .child(
                                    div()
                                        .text_base()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(vas.amber)
                                        .child(format!("确认回滚至回合 #{}？", turn.turn_no)),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(muted)
                                        .child(format!(
                                            "将恢复以下 {} 个文件的写前快照，此操作会覆盖当前工作区改动：",
                                            turn.files.len()
                                        )),
                                )
                                .child(
                                    v_flex()
                                        .id("rewind-preview-files-scroll")
                                        .max_h(px(220.))
                                        .overflow_y_scroll()
                                        .p_2()
                                        .rounded_sm()
                                        .border_1()
                                        .border_color(border)
                                        .bg(vas.bg_code)
                                        .gap_1()
                                        .children(turn.files.iter().map(|f| {
                                            let color = if f.kind == "created" {
                                                vas.red
                                            } else {
                                                vas.green
                                            };
                                            div()
                                                .text_xs()
                                                .text_color(color)
                                                .child(format!("[{}] {}", f.kind, f.path))
                                        })),
                                )
                                .child(
                                    h_flex()
                                        .justify_end()
                                        .gap_2()
                                        .child(
                                            Button::new("rewind-cancel")
                                                .small()
                                                .ghost()
                                                .label("取消")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.state.pending_rewind_turn = None;
                                                    cx.notify();
                                                })),
                                        )
                                        .child(
                                            Button::new("rewind-confirm")
                                                .small()
                                                .danger()
                                                .label("确认回滚")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.confirm_pending_rewind(cx);
                                                })),
                                        ),
                                ),
                        ),
                )
            })
            // Safe Quit Guard Modal
            .when(self.state.quit_guard_open, |root| {
                let busy_count = self
                    .state
                    .session_views
                    .values()
                    .filter(|v| v.busy)
                    .count();
                root.child(
                    div()
                        .id("quit-guard-backdrop")
                        .absolute()
                        .inset_0()
                        .bg(Hsla { a: 0.62, ..vas.bg_0 })
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(
                            v_flex()
                                .w(px(420.))
                                .p_4()
                                .gap_3()
                                .rounded_lg()
                                .shadow_lg()
                                .border_1()
                                .border_color(vas.border_card)
                                .bg(vas.bg_1)
                                .text_color(vas.text_0)
                                .child(
                                    div()
                                        .text_base()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(vas.amber)
                                        .child("当前仍有后台任务正在运行"),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(muted)
                                        .child(format!(
                                            "活跃推理会话: {} · 内置终端运行中: {} · 助手运行中: {}。直接退出将中断这些任务。",
                                            busy_count,
                                            if self.state.terminal_running { "是" } else { "否" },
                                            if self.state.vas_agent_busy { "是" } else { "否" }
                                        )),
                                )
                                .child(
                                    h_flex()
                                        .justify_end()
                                        .gap_2()
                                        .child(
                                            Button::new("quit-guard-cancel")
                                                .small()
                                                .primary()
                                                .label("继续运行")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.state.quit_guard_open = false;
                                                    cx.notify();
                                                })),
                                        )
                                        .child(
                                            Button::new("quit-guard-force")
                                                .small()
                                                .danger()
                                                .label("强制退出")
                                                .on_click(cx.listener(|_, _, _, cx| {
                                                    cx.quit();
                                                })),
                                        ),
                                ),
                        ),
                )
            })
    }
}

fn resolve_repo_root() -> PathBuf {
    if let Ok(val) = std::env::var("VAS_REPO_ROOT") {
        let p = PathBuf::from(val);
        if p.join("scripts").join("vas-daemon.mjs").exists() {
            return p;
        }
    }
    if let Ok(mut cur) = std::env::current_dir() {
        for _ in 0..5 {
            if cur.join("scripts").join("vas-daemon.mjs").exists() {
                return cur;
            }
            if !cur.pop() {
                break;
            }
        }
    }
    PathBuf::from(".")
}
