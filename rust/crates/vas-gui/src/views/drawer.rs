//! Companion right drawer for Chat view: Files, Git Status, Project Notes.

use gpui::*;
use gpui::prelude::FluentBuilder;
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    input::{Input, InputState},
    v_flex,
};

use crate::shell::VasShellView;
use crate::state::DrawerTab;

pub fn render_companion_drawer(
    shell: &VasShellView,
    note_title_input: &Entity<InputState>,
    note_body_input: &Entity<InputState>,
    terminal_input: &Entity<InputState>,
    worktree_branch_input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let sidebar_bg = vas.bg_0;
    let border = vas.border;
    let muted = vas.text_2;
    let secondary = vas.bg_code;
    let tab = shell.state.drawer_tab;

    v_flex()
        .w(px(shell.state.drawer_width))
        .h_full()
        .bg(sidebar_bg)
        .border_l_1()
        .border_color(border)
        .p_3()
        .gap_2()
        // Tab bar
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .pb_2()
                .border_b_1()
                .border_color(border)
                .child(
                    h_flex()
                        .flex_wrap()
                        .gap_1()
                        .child(tab_btn("drawer-tab-files", "文件", tab == DrawerTab::Files, DrawerTab::Files, cx))
                        .child(tab_btn("drawer-tab-git", "Git", tab == DrawerTab::Git, DrawerTab::Git, cx))
                        .child(tab_btn("drawer-tab-notes", "笔记", tab == DrawerTab::Notes, DrawerTab::Notes, cx))
                        .child(tab_btn("drawer-tab-term", "终端", tab == DrawerTab::Terminal, DrawerTab::Terminal, cx))
                        .child(tab_btn("drawer-tab-cp", "快照", tab == DrawerTab::Checkpoints, DrawerTab::Checkpoints, cx))
                        .child(tab_btn("drawer-tab-log", "日志", tab == DrawerTab::RawLog, DrawerTab::RawLog, cx)),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child(
                            Button::new("drawer-narrow")
                                .xsmall()
                                .ghost()
                                .label("›")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.adjust_drawer_width(-40.0, cx);
                                })),
                        )
                        .child(
                            Button::new("drawer-widen")
                                .xsmall()
                                .ghost()
                                .label("‹")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.adjust_drawer_width(40.0, cx);
                                })),
                        )
                        .child(
                            Button::new("drawer-close")
                                .xsmall()
                                .ghost()
                                .label("收起")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.state.drawer_open = false;
                                    cx.notify();
                                })),
                        ),
                ),
        )
        // Active tab content
        .child(match tab {
            DrawerTab::Files => render_files_tab(shell, vas, border, muted, secondary, cx).into_any_element(),
            DrawerTab::Git => render_git_tab(shell, worktree_branch_input, vas, border, muted, cx).into_any_element(),
            DrawerTab::Notes => {
                render_notes_tab(shell, note_title_input, note_body_input, border, muted, cx)
                    .into_any_element()
            }
            DrawerTab::Terminal => {
                render_terminal_tab(shell, terminal_input, border, muted, secondary, cx)
                    .into_any_element()
            }
            DrawerTab::Checkpoints => {
                render_checkpoints_tab(shell, border, muted, secondary, cx).into_any_element()
            }
            DrawerTab::RawLog => {
                render_raw_log_tab(shell, vas, border, muted, secondary, cx).into_any_element()
            }
        })
}

fn tab_btn(
    id: &'static str,
    label: &'static str,
    active: bool,
    target: DrawerTab,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let btn = Button::new(id).xsmall().label(label);
    let btn = if active { btn.primary() } else { btn.ghost() };
    btn.on_click(cx.listener(move |this, _, _, cx| {
        this.switch_drawer_tab(target, cx);
    }))
}

fn render_files_tab(
    shell: &VasShellView,
    vas: crate::theme::VasTheme,
    _border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let rel_dir = shell.state.fs_rel_dir.clone();
    let has_parent = !rel_dir.is_empty();
    let parent_dir = if let Some((head, _)) = rel_dir.rsplit_once('/') {
        head.to_string()
    } else {
        String::new()
    };

    v_flex()
        .flex_1()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(div().text_xs().text_color(muted).child(if rel_dir.is_empty() {
                    "/".to_string()
                } else {
                    format!("/{rel_dir}")
                }))
                .child(
                    h_flex()
                        .gap_1()
                        .when(has_parent, |el| {
                            let p = parent_dir.clone();
                            el.child(
                                Button::new("fs-parent")
                                    .xsmall()
                                    .ghost()
                                    .label("上一级")
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.load_fs_dir(p.clone(), cx);
                                    })),
                            )
                        })
                        .child(
                            Button::new("fs-refresh")
                                .xsmall()
                                .ghost()
                                .label("刷新")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    let cur = this.state.fs_rel_dir.clone();
                                    this.load_fs_dir(cur, cx);
                                })),
                        ),
                ),
        )
        .child(
            v_flex()
                .id("drawer-files-list")
                .flex_1()
                .overflow_y_scroll()
                .gap_1()
                .children(shell.state.fs_entries.iter().map(|entry| {
                    let rel = entry.rel_path.clone();
                    let is_dir = entry.is_dir;
                    let label = if is_dir {
                        format!("[目录] {}", entry.name)
                    } else {
                        format!("{} ({} B)", entry.name, entry.size)
                    };
                    Button::new(SharedString::from(format!("fs-item-{}", entry.rel_path)))
                        .xsmall()
                        .ghost()
                        .label(label)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if is_dir {
                                this.load_fs_dir(rel.clone(), cx);
                            } else {
                                this.open_fs_file(rel.clone(), cx);
                            }
                        }))
                })),
        )
        .when_some(shell.state.fs_preview.clone(), |el, preview| {
            let excerpt: String = preview.content.chars().take(2400).collect();
            el.child(
                v_flex()
                    .h(px(220.))
                    .p_2()
                    .rounded_sm()
                    .bg(secondary)
                    .border_1()
                    .border_color(vas.border_card)
                    .gap_1()
                    .child(
                        h_flex()
                            .items_center()
                            .justify_between()
                            .gap_1()
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(vas.accent)
                                    .child(format!(
                                        "{}{}",
                                        preview.rel_path,
                                        if preview.truncated { "（已截断）" } else { "" }
                                    )),
                            )
                            .child(
                                Button::new("drawer-quote-file")
                                    .xsmall()
                                    .primary()
                                    .label("引用到会话")
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.attach_preview_to_composer(window, cx);
                                    })),
                            ),
                    )
                    .child(
                        v_flex()
                            .id("drawer-file-preview-scroll")
                            .flex_1()
                            .overflow_y_scroll()
                            .child(div().text_xs().text_color(vas.text_1).child(excerpt)),
                    ),
            )
        })
}

fn render_git_tab(
    shell: &VasShellView,
    worktree_branch_input: &Entity<InputState>,
    vas: crate::theme::VasTheme,
    border: Hsla,
    muted: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let status = shell.state.git_status.clone();

    v_flex()
        .flex_1()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(div().text_xs().text_color(muted).child(
                    match status.as_ref().and_then(|s| s.branch.as_deref()) {
                        Some(b) => format!("分支: {b}"),
                        None => "非 Git 仓库或未加载".to_string(),
                    },
                ))
                .child(
                    Button::new("git-refresh")
                        .xsmall()
                        .ghost()
                        .label("刷新")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_git_status(cx);
                        })),
                ),
        )
        .child(
            v_flex()
                .id("drawer-git-files")
                .flex_1()
                .overflow_y_scroll()
                .gap_1()
                .when_some(status.as_ref(), |el, st| {
                    if st.files.is_empty() {
                        el.child(div().text_xs().text_color(muted).child("工作区干净，无变更文件。"))
                    } else {
                        el.children(st.files.iter().map(|f| {
                            let stats = match (f.insertions, f.deletions) {
                                (Some(ins), Some(del)) => format!(" (+{ins}/-{del})"),
                                _ => String::new(),
                            };
                            let st_up = f.status.to_uppercase();
                            let (badge_fg, badge_bg) = if st_up.contains('D') {
                                (vas.red, vas.red_soft)
                            } else if st_up.contains('A') {
                                (vas.green, vas.green_soft)
                            } else if st_up.contains('?') {
                                (vas.accent, vas.accent_soft)
                            } else {
                                (vas.amber, vas.amber_soft)
                            };
                            let file_path = f.path.clone();
                            let selected = shell.state.git_diff_path.as_deref() == Some(&f.path);
                            h_flex()
                                .id(SharedString::from(format!("git-diff-row-{}", f.path)))
                                .p_2()
                                .rounded_sm()
                                .border_1()
                                .border_color(if selected { vas.accent } else { vas.border_card })
                                .bg(vas.bg_2)
                                .items_center()
                                .gap_2()
                                .text_xs()
                                .cursor_pointer()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.load_git_diff(Some(file_path.clone()), cx);
                                }))
                                .child(
                                    div()
                                        .px_1()
                                        .rounded_sm()
                                        .bg(badge_bg)
                                        .text_color(badge_fg)
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .child(f.status.clone()),
                                )
                                .child(
                                    div()
                                        .flex_1()
                                        .text_color(vas.text_0)
                                        .child(format!("{}{}", f.path, stats)),
                                )
                        }))
                    }
                }),
        )
        .when(!shell.state.git_diff_text.is_empty(), |el| {
            let diff_title = shell
                .state
                .git_diff_path
                .clone()
                .unwrap_or_else(|| "工作区变更".to_string());
            let lines: Vec<String> = shell
                .state
                .git_diff_text
                .lines()
                .take(180)
                .map(String::from)
                .collect();
            el.child(
                v_flex()
                    .h(px(230.))
                    .p_2()
                    .rounded_sm()
                    .border_1()
                    .border_color(vas.border_card)
                    .bg(vas.bg_code)
                    .gap_1()
                    .child(
                        h_flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(vas.accent)
                                    .child(format!("Diff: {diff_title}")),
                            )
                            .child(
                                Button::new("git-diff-close")
                                    .xsmall()
                                    .ghost()
                                    .label("关闭")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.state.git_diff_path = None;
                                        this.state.git_diff_text.clear();
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        v_flex()
                            .id("drawer-git-diff-scroll")
                            .flex_1()
                            .overflow_y_scroll()
                            .children(lines.into_iter().map(|line| {
                                let (fg, bg) = if line.starts_with('+') && !line.starts_with("+++") {
                                    (vas.green, Some(vas.green_soft))
                                } else if line.starts_with('-') && !line.starts_with("---") {
                                    (vas.red, Some(vas.red_soft))
                                } else if line.starts_with("@@") {
                                    (vas.accent, Some(vas.accent_soft))
                                } else {
                                    (vas.text_1, None)
                                };
                                let row = div().px_1().text_xs().text_color(fg).child(line);
                                match bg {
                                    Some(b) => row.bg(b),
                                    None => row,
                                }
                            })),
                    ),
            )
        })
        // Git Worktree Isolation
        .child(
            v_flex()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .bg(vas.bg_2)
                .gap_2()
                .child(
                    h_flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(vas.text_0)
                                .child(format!("Worktree 隔离 ({})", shell.state.worktrees.len())),
                        )
                        .child(
                            Button::new("wt-refresh")
                                .xsmall()
                                .ghost()
                                .label("刷新")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_worktrees(cx);
                                })),
                        ),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .items_center()
                        .child(div().flex_1().child(Input::new(worktree_branch_input)))
                        .child(
                            Button::new("wt-create")
                                .xsmall()
                                .primary()
                                .label("创建")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.create_worktree(window, cx);
                                })),
                        ),
                )
                .children(shell.state.worktrees.iter().enumerate().map(|(idx, wt)| {
                    let switch_path = wt.path.clone();
                    let rm_path = wt.path.clone();
                    h_flex()
                        .p_1()
                        .rounded_sm()
                        .bg(vas.bg_1)
                        .border_1()
                        .border_color(vas.border_card)
                        .items_center()
                        .justify_between()
                        .gap_1()
                        .child(
                            v_flex()
                                .flex_1()
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(if wt.is_main { vas.accent } else { vas.text_0 })
                                        .child(format!("{}{}", wt.branch, if wt.is_main { " (主)" } else { "" })),
                                )
                                .child(div().text_xs().text_color(muted).child(wt.path.clone())),
                        )
                        .child(
                            h_flex()
                                .gap_1()
                                .child(
                                    Button::new(SharedString::from(format!("wt-use-{idx}")))
                                        .xsmall()
                                        .ghost()
                                        .label("切换")
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            this.switch_to_worktree(switch_path.clone(), window, cx);
                                        })),
                                )
                                .when(!wt.is_main, |row| {
                                    row.child(
                                        Button::new(SharedString::from(format!("wt-rm-{idx}")))
                                            .xsmall()
                                            .danger()
                                            .label("移除")
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.remove_worktree(rm_path.clone(), cx);
                                            })),
                                    )
                                }),
                        )
                })),
        )
}

fn render_notes_tab(
    shell: &VasShellView,
    note_title_input: &Entity<InputState>,
    note_body_input: &Entity<InputState>,
    border: Hsla,
    muted: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    v_flex()
        .flex_1()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(div().text_xs().text_color(muted).child(".vca/notes/*.md"))
                .child(
                    Button::new("notes-refresh")
                        .xsmall()
                        .ghost()
                        .label("刷新")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_notes(cx);
                        })),
                ),
        )
        .child(
            v_flex()
                .id("drawer-notes-list")
                .h(px(140.))
                .overflow_y_scroll()
                .gap_1()
                .children(shell.state.notes.iter().map(|n| {
                    let name = n.name.clone();
                    let active = shell.state.active_note_name.as_deref() == Some(&n.name);
                    let btn = Button::new(SharedString::from(format!("note-{}", n.name)))
                        .xsmall()
                        .label(format!("{} ({} B)", n.name, n.size));
                    let btn = if active { btn.primary() } else { btn.ghost() };
                    btn.on_click(cx.listener(move |this, _, window, cx| {
                        this.open_note(name.clone(), window, cx);
                    }))
                })),
        )
        .child(
            v_flex()
                .flex_1()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .gap_2()
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).child("新建 / 编辑笔记"))
                .child(Input::new(note_title_input))
                .child(div().flex_1().child(Input::new(note_body_input)))
                .child(
                    Button::new("note-save")
                        .small()
                        .primary()
                        .label("保存笔记")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.save_current_note(cx);
                        })),
                ),
        )
}

fn render_terminal_tab(
    shell: &VasShellView,
    terminal_input: &Entity<InputState>,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let running = shell.state.terminal_running;
    let term_cwd = if shell.state.terminal_cwd.is_empty() {
        shell.state.active_cwd()
    } else {
        shell.state.terminal_cwd.clone()
    };

    v_flex()
        .flex_1()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .gap_1()
                .child(div().text_xs().text_color(muted).child(term_cwd))
                .child(
                    h_flex()
                        .gap_1()
                        .child(
                            Button::new("term-clear")
                                .xsmall()
                                .ghost()
                                .label("清空")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.state.terminal_lines.clear();
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("term-external")
                                .xsmall()
                                .ghost()
                                .label("外部终端")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.open_external_terminal(cx);
                                })),
                        ),
                ),
        )
        .child(
            v_flex()
                .id("drawer-term-output")
                .flex_1()
                .p_2()
                .rounded_sm()
                .bg(secondary)
                .border_1()
                .border_color(border)
                .overflow_y_scroll()
                .gap_1()
                .when(shell.state.terminal_lines.is_empty(), |el| {
                    el.child(
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child("在下方输入 Shell 命令并回车运行（共享工作区目录）。"),
                    )
                })
                .children(
                    shell
                        .state
                        .terminal_lines
                        .iter()
                        .map(|line| div().text_xs().child(line.clone())),
                ),
        )
        .child(
            h_flex()
                .gap_1()
                .items_center()
                .child(div().flex_1().child(Input::new(terminal_input)))
                .when(running, |el| {
                    el.child(
                        Button::new("term-kill")
                            .xsmall()
                            .danger()
                            .label("终止")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.kill_terminal_command(cx);
                            })),
                    )
                })
                .child(
                    Button::new("term-run")
                        .xsmall()
                        .primary()
                        .label("运行")
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.run_terminal_command(window, cx);
                        })),
                ),
        )
}

fn render_checkpoints_tab(
    shell: &VasShellView,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    v_flex()
        .flex_1()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(div().text_xs().text_color(muted).child(
                    format!("写前快照回合 ({})", shell.state.checkpoints.len()),
                ))
                .child(
                    Button::new("cp-refresh")
                        .xsmall()
                        .ghost()
                        .label("刷新")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_checkpoints(cx);
                        })),
                ),
        )
        .child(
            v_flex()
                .id("drawer-cp-list")
                .flex_1()
                .overflow_y_scroll()
                .gap_2()
                .when(shell.state.checkpoints.is_empty(), |el| {
                    el.child(
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child("当前会话暂无文件写前快照（ACP 写文件时会自动生成回合快照）。"),
                    )
                })
                .children(shell.state.checkpoints.iter().rev().map(|turn| {
                    let turn_no = turn.turn_no;
                    let turn_clone = turn.clone();
                    let preview_files: String = turn
                        .files
                        .iter()
                        .take(4)
                        .map(|f| format!("[{}] {}", f.kind, f.path))
                        .collect::<Vec<_>>()
                        .join("\n");
                    v_flex()
                        .p_2()
                        .rounded_sm()
                        .bg(secondary)
                        .border_1()
                        .border_color(border)
                        .gap_1()
                        .child(
                            h_flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .child(format!("回合 #{turn_no} · {} 个文件", turn.files.len())),
                                )
                                .child(
                                    Button::new(SharedString::from(format!("cp-rewind-{turn_no}")))
                                        .xsmall()
                                        .ghost()
                                        .label("预览回滚")
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.open_rewind_preview(turn_clone.clone(), cx);
                                        })),
                                ),
                        )
                        .when(!preview_files.is_empty(), |d| {
                            d.child(div().text_xs().text_color(muted).child(preview_files))
                        })
                })),
        )
}

fn render_raw_log_tab(
    shell: &VasShellView,
    vas: crate::theme::VasTheme,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let all_text = shell.state.raw_log_lines.join("\n");
    v_flex()
        .flex_1()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_xs()
                        .text_color(muted)
                        .child(format!("内核原始日志 ({} 行)", shell.state.raw_log_lines.len())),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child(
                            Button::new("rawlog-copy")
                                .xsmall()
                                .ghost()
                                .label("复制")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.copy_text_to_clipboard(all_text.clone(), "已复制原始日志", cx);
                                })),
                        )
                        .child(
                            Button::new("rawlog-refresh")
                                .xsmall()
                                .ghost()
                                .label("刷新")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_raw_log(cx);
                                })),
                        ),
                ),
        )
        .child(
            v_flex()
                .id("drawer-rawlog-scroll")
                .flex_1()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .bg(secondary)
                .overflow_y_scroll()
                .when(shell.state.raw_log_lines.is_empty(), |el| {
                    el.child(div().text_xs().text_color(muted).child("当前会话暂无底层原始日志输出。")) 
                })
                .children(
                    shell
                        .state
                        .raw_log_lines
                        .iter()
                        .rev()
                        .take(300)
                        .rev()
                        .map(|line| div().text_xs().text_color(vas.text_1).child(line.clone())),
                ),
        )
}
