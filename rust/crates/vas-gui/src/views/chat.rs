//! Chat timeline, structured Tool/Thought/Plan cards, Composer controls & Companion Drawer.

use gpui::*;
use gpui::prelude::FluentBuilder;
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    input::{Input, InputState},
    v_flex,
};
use vas_protocol::{ToolContent, ToolStatus};

use crate::shell::VasShellView;
use crate::state::{EffortLevel, PermissionMode, TimelineRow};
use crate::views::drawer::render_companion_drawer;

pub fn render_chat_view(
    shell: &VasShellView,
    composer: &Entity<InputState>,
    rename_input: &Entity<InputState>,
    note_title_input: &Entity<InputState>,
    note_body_input: &Entity<InputState>,
    terminal_input: &Entity<InputState>,
    worktree_branch_input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let border = vas.border;
    let muted = vas.text_2;
    let secondary = vas.bg_2;

    let active_meta = shell.state.active_meta().cloned();
    let active_view = shell.state.active_view().cloned();
    let busy = active_view.as_ref().is_some_and(|v| v.busy);
    let thoughts_collapsed = active_view.as_ref().is_some_and(|v| v.thoughts_collapsed);
    let perm_mode = active_view
        .as_ref()
        .map(|v| v.permission_mode)
        .unwrap_or(PermissionMode::Default);
    let effort = active_view
        .as_ref()
        .map(|v| v.effort)
        .unwrap_or(EffortLevel::Medium);
    let token_badge = active_view.as_ref().and_then(|v| {
        let used = v.used_tokens?;
        Some(match v.context_window {
            Some(win) if win > 0 => format!("Token: {used}/{win}"),
            _ => format!("Token: {used}"),
        })
    });
    let models = active_view
        .as_ref()
        .map(|v| v.models.clone())
        .unwrap_or_default();
    let current_model = active_view.as_ref().and_then(|v| v.current_model.clone());
    let modes = active_view
        .as_ref()
        .map(|v| v.modes.clone())
        .unwrap_or_default();
    let current_mode = active_view.as_ref().and_then(|v| v.current_mode.clone());

    h_flex()
        .flex_1()
        .h_full()
        // Main chat column
        .child(
            v_flex()
                .flex_1()
                .h_full()
                .p_4()
                .gap_3()
                // Top session header bar
                .child(
                    h_flex()
                        .pb_2()
                        .border_b_1()
                        .border_color(border)
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            h_flex()
                                .gap_2()
                                .items_center()
                                .when(shell.state.renaming_session && active_meta.is_some(), |el| {
                                    el.child(div().w(px(220.)).child(Input::new(rename_input)))
                                        .child(
                                            Button::new("save-rename")
                                                .xsmall()
                                                .primary()
                                                .label("保存")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.commit_rename_session(cx);
                                                })),
                                        )
                                        .child(
                                            Button::new("cancel-rename")
                                                .xsmall()
                                                .ghost()
                                                .label("取消")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.cancel_rename_session(cx);
                                                })),
                                        )
                                })
                                .when(!shell.state.renaming_session || active_meta.is_none(), |el| {
                                    el.child(div().font_weight(FontWeight::SEMIBOLD).child(
                                        match &active_meta {
                                            Some(m) if !m.title.is_empty() => m.title.clone(),
                                            Some(m) => m.session_id.clone(),
                                            None => "未选择会话".to_string(),
                                        },
                                    ))
                                    .when_some(active_meta.as_ref(), |el, m| {
                                        el.child(
                                            Button::new("begin-rename")
                                                .xsmall()
                                                .ghost()
                                                .label("重命名")
                                                .on_click(cx.listener(|this, _, window, cx| {
                                                    this.begin_rename_session(window, cx);
                                                })),
                                        )
                                        .child(
                                            div()
                                                .text_xs()
                                                .text_color(muted)
                                                .child(format!("[{}] {}", m.kernel, m.cwd)),
                                        )
                                    })
                                }),
                        )
                        .child(
                            h_flex()
                                .gap_2()
                                .items_center()
                                .when_some(token_badge, |el, badge| {
                                    el.child(div().text_xs().text_color(muted).child(badge))
                                })
                                .when_some(shell.state.git_branch.clone(), |el, branch| {
                                    el.child(
                                        div()
                                            .text_xs()
                                            .text_color(muted)
                                            .child(format!("git: {branch}")),
                                    )
                                })
                                .when(active_view.is_some(), |el| {
                                    el.child(
                                        Button::new("export-md")
                                            .xsmall()
                                            .ghost()
                                            .label("导出笔记")
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.export_session_markdown(cx);
                                            })),
                                    )
                                    .child(
                                        Button::new("toggle-thoughts")
                                            .xsmall()
                                            .ghost()
                                            .label(if thoughts_collapsed {
                                                "展开思考"
                                            } else {
                                                "折叠思考"
                                            })
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                if let Some(sv) = this.state.active_view_mut() {
                                                    sv.thoughts_collapsed = !sv.thoughts_collapsed;
                                                }
                                                cx.notify();
                                            })),
                                    )
                                })
                                .child(
                                    Button::new("toggle-drawer")
                                        .xsmall()
                                        .ghost()
                                        .label(if shell.state.drawer_open {
                                            "收起抽屉"
                                        } else {
                                            "文件/Git/笔记/终端/快照"
                                        })
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.toggle_drawer(cx);
                                        })),
                                ),
                        ),
                )
                // Plan banner
                .when_some(
                    active_view
                        .as_ref()
                        .filter(|v| !v.plan.is_empty())
                        .map(|v| v.plan.clone()),
                    |el, plan| {
                        el.child(
                            v_flex()
                                .p_2()
                                .rounded_md()
                                .border_1()
                                .border_color(vas.border_card)
                                .bg(secondary)
                                .gap_1()
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(vas.accent)
                                        .child("计划进度"),
                                )
                                .children(plan.into_iter().map(|p| {
                                    div()
                                        .text_xs()
                                        .text_color(vas.text_1)
                                        .child(format!("[{}] {}", p.status, p.content))
                                })),
                        )
                    },
                )
                // Timeline
                .child(
                    v_flex()
                        .id("timeline-scroll")
                        .flex_1()
                        .overflow_y_scroll()
                        .gap_2()
                        .when_some(active_view.as_ref(), |el, view| {
                            el.children(view.timeline.iter().enumerate().map(|(row_idx, row)| match row {
                                TimelineRow::User(text) => v_flex()
                                    .p_3()
                                    .rounded_md()
                                    .border_1()
                                    .border_color(vas.border_card)
                                    .bg(secondary)
                                    .gap_1()
                                    .child(
                                        div()
                                            .text_xs()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(vas.accent)
                                            .child("你"),
                                    )
                                    .child(div().text_sm().text_color(vas.text_0).child(text.clone()))
                                    .into_any_element(),
                                TimelineRow::Thought(text) => {
                                    let display = if thoughts_collapsed {
                                        format!(
                                            "思考过程（已折叠，共 {} 字符）",
                                            text.chars().count()
                                        )
                                    } else {
                                        format!("思考: {text}")
                                    };
                                    div()
                                        .p_2()
                                        .rounded_md()
                                        .border_1()
                                        .border_color(border)
                                        .bg(vas.bg_code)
                                        .text_xs()
                                        .text_color(muted)
                                        .child(display)
                                        .into_any_element()
                                }
                                TimelineRow::Assistant(text) => {
                                    render_markdown_blocks(
                                        row_idx,
                                        text,
                                        vas,
                                        cx,
                                    )
                                    .into_any_element()
                                }
                                TimelineRow::Tool(tool) => {
                                    let (status_color, status_bg, status_label) = match tool.status {
                                        ToolStatus::Completed => (vas.green, vas.green_soft, "完成"),
                                        ToolStatus::Failed => (vas.red, vas.red_soft, "失败"),
                                        ToolStatus::InProgress => (vas.amber, vas.amber_soft, "执行中"),
                                        ToolStatus::Pending => (vas.text_2, vas.bg_3, "等待"),
                                    };
                                    let loc_text = tool.locations.as_ref().and_then(|locs| {
                                        if locs.is_empty() {
                                            None
                                        } else {
                                            Some(
                                                locs.iter()
                                                    .map(|l| match l.line {
                                                        Some(ln) => format!("{}:{}", l.path, ln),
                                                        None => l.path.clone(),
                                                    })
                                                    .collect::<Vec<_>>()
                                                    .join(", "),
                                            )
                                        }
                                    });
                                    let diff_summary = tool.content.as_ref().and_then(|items| {
                                        items.iter().find_map(|c| match c {
                                            ToolContent::Diff {
                                                path,
                                                old_text,
                                                new_text,
                                            } => {
                                                let old_len = old_text
                                                    .as_deref()
                                                    .map(|s| s.lines().count())
                                                    .unwrap_or(0);
                                                let new_len = new_text
                                                    .as_deref()
                                                    .map(|s| s.lines().count())
                                                    .unwrap_or(0);
                                                Some(format!(
                                                    "Diff: {path} (-{old_len} / +{new_len} 行)"
                                                ))
                                            }
                                            ToolContent::Text { text } => {
                                                let short: String = text.chars().take(240).collect();
                                                Some(short)
                                            }
                                            ToolContent::Image { mime_type, .. } => {
                                                Some(format!("[图片输出: {mime_type}]"))
                                            }
                                        })
                                    });
                                    let output_preview = tool.raw_output.as_ref().map(|o| {
                                        let short: String = o.chars().take(280).collect();
                                        short
                                    });
                                    v_flex()
                                        .p_2()
                                        .rounded_md()
                                        .border_1()
                                        .border_color(vas.border_card)
                                        .bg(secondary)
                                        .gap_1()
                                        .child(
                                            h_flex()
                                                .items_center()
                                                .gap_2()
                                                .child(
                                                    div()
                                                        .px_2()
                                                        .py_0p5()
                                                        .rounded_sm()
                                                        .bg(status_bg)
                                                        .text_xs()
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(status_color)
                                                        .child(status_label),
                                                )
                                                .child(
                                                    div()
                                                        .text_sm()
                                                        .font_weight(FontWeight::MEDIUM)
                                                        .text_color(vas.text_0)
                                                        .child(format!(
                                                            "[{:?}] {}",
                                                            tool.kind, tool.title
                                                        )),
                                                ),
                                        )
                                        .when_some(loc_text, |d, loc| {
                                            d.child(div().text_xs().text_color(vas.text_1).child(loc))
                                        })
                                        .when_some(diff_summary, |d, ds| {
                                            d.child(div().text_xs().text_color(muted).child(ds))
                                        })
                                        .when_some(output_preview, |d, out| {
                                            d.child(
                                                div()
                                                    .p_1()
                                                    .rounded_sm()
                                                    .bg(vas.bg_code)
                                                    .text_xs()
                                                    .text_color(vas.text_1)
                                                    .child(out),
                                            )
                                        })
                                        .into_any_element()
                                }
                                TimelineRow::Notice(text) => div()
                                    .px_2()
                                    .py_1()
                                    .rounded_sm()
                                    .bg(vas.accent_soft)
                                    .text_xs()
                                    .text_color(vas.text_1)
                                    .child(text.clone())
                                    .into_any_element(),
                            }))
                        })
                        .when(
                            active_view.as_ref().is_none_or(|v| v.timeline.is_empty()),
                            |el| el.child(render_cold_start_card(vas, cx)),
                        ),
                )
                // Inline permission prompt
                .when_some(
                    active_view.as_ref().and_then(|v| v.pending_permission.clone()),
                    |el, req| {
                        el.child(
                            h_flex()
                                .p_3()
                                .rounded_md()
                                .border_1()
                                .border_color(vas.amber)
                                .bg(vas.amber_soft)
                                .items_center()
                                .justify_between()
                                .gap_2()
                                .child(
                                    v_flex()
                                        .child(
                                            div()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(vas.amber)
                                                .child(format!("权限请求: {}", req.title)),
                                        )
                                        .when_some(req.detail.clone(), |d, detail| {
                                            d.child(div().text_xs().text_color(vas.text_0).child(detail))
                                        }),
                                )
                                .child(
                                    h_flex().gap_2().children(req.options.iter().enumerate().map(|(idx, opt)| {
                                        let oid = opt.option_id.clone();
                                        let btn = Button::new(SharedString::from(format!(
                                            "perm-{}",
                                            opt.option_id
                                        )))
                                        .small()
                                        .label(opt.name.clone());
                                        let btn = if idx == 0 { btn.primary() } else { btn.ghost() };
                                        btn.on_click(cx.listener(move |this, _, _, cx| {
                                            this.respond_permission(Some(oid.clone()), cx);
                                        }))
                                    })),
                                ),
                        )
                    },
                )
                // Session control strip: PermissionMode, Effort, Model, Mode
                .when(active_view.is_some(), |el| {
                    el.child(
                        h_flex()
                            .flex_wrap()
                            .gap_2()
                            .items_center()
                            .child(div().text_xs().text_color(muted).child("权限:"))
                            .children(PermissionMode::ALL.iter().copied().map(|pm| {
                                let btn = Button::new(SharedString::from(format!(
                                    "pm-{}",
                                    pm.as_str()
                                )))
                                .xsmall()
                                .label(pm.label());
                                let btn = if pm == perm_mode {
                                    btn.primary()
                                } else {
                                    btn.ghost()
                                };
                                btn.on_click(cx.listener(move |this, _, _, cx| {
                                    this.set_permission_mode(pm, cx);
                                }))
                            }))
                            .child(div().text_xs().text_color(muted).child("思考:"))
                            .children(EffortLevel::ALL.iter().copied().map(|ef| {
                                let btn = Button::new(SharedString::from(format!(
                                    "ef-{}",
                                    ef.as_str()
                                )))
                                .xsmall()
                                .label(ef.label());
                                let btn = if ef == effort {
                                    btn.primary()
                                } else {
                                    btn.ghost()
                                };
                                btn.on_click(cx.listener(move |this, _, _, cx| {
                                    this.set_effort(ef, cx);
                                }))
                            }))
                            .when(!modes.is_empty(), |row| {
                                row.child(div().text_xs().text_color(muted).child("模式:"))
                                    .children(modes.iter().take(4).map(|m| {
                                        let mid = m.id.clone();
                                        let active = current_mode.as_deref() == Some(&m.id);
                                        let label = m.name.clone().unwrap_or_else(|| m.id.clone());
                                        let btn = Button::new(SharedString::from(format!(
                                            "mode-{}",
                                            m.id
                                        )))
                                        .xsmall()
                                        .label(label);
                                        let btn = if active { btn.primary() } else { btn.ghost() };
                                        btn.on_click(cx.listener(move |this, _, _, cx| {
                                            this.set_mode(mid.clone(), cx);
                                        }))
                                    }))
                            })
                            .when(!models.is_empty(), |row| {
                                row.child(div().text_xs().text_color(muted).child("模型:"))
                                    .children(models.iter().take(4).map(|m| {
                                        let mid = m.id.clone();
                                        let active = current_model.as_deref() == Some(&m.id);
                                        let label = m.name.clone().unwrap_or_else(|| m.id.clone());
                                        let btn = Button::new(SharedString::from(format!(
                                            "model-{}",
                                            m.id
                                        )))
                                        .xsmall()
                                        .label(label);
                                        let btn = if active { btn.primary() } else { btn.ghost() };
                                        btn.on_click(cx.listener(move |this, _, _, cx| {
                                            this.set_model(mid.clone(), cx);
                                        }))
                                    }))
                            }),
                    )
                })
                // Slash command popover bar
                .when(
                    shell.state.slash_menu_open
                        || composer.read(cx).value().trim_start().starts_with('/'),
                    |el| {
                        const SLASH_CMDS: [(&str, &str); 6] = [
                            ("/review", "审查当前工作区代码变更并指出风险"),
                            ("/test", "运行项目测试并定位失败用例"),
                            ("/explain", "解释当前模块的设计与调用链"),
                            ("/refactor", "提出安全且最小化的重构方案"),
                            ("/plan", "先给出分步实施计划再动手修改"),
                            ("/summary", "总结当前会话已完成事项与下一步"),
                        ];
                        el.child(
                            h_flex()
                                .flex_wrap()
                                .p_2()
                                .rounded_md()
                                .border_1()
                                .border_color(vas.border_card)
                                .bg(secondary)
                                .gap_1()
                                .child(div().text_xs().text_color(vas.accent).child("斜杠命令:"))
                                .children(SLASH_CMDS.into_iter().map(|(cmd, hint)| {
                                    Button::new(SharedString::from(format!("slash-{cmd}")))
                                        .xsmall()
                                        .ghost()
                                        .label(format!("{cmd} · {hint}"))
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            this.apply_slash_command(cmd, hint, window, cx);
                                        }))
                                })),
                        )
                    },
                )
                // @ File mention quick-pick bar
                .when(shell.state.mention_menu_open, |el| {
                    el.child(
                        h_flex()
                            .flex_wrap()
                            .p_2()
                            .rounded_md()
                            .border_1()
                            .border_color(vas.border_card)
                            .bg(secondary)
                            .gap_1()
                            .child(div().text_xs().text_color(vas.accent).child("@ 引用文件:"))
                            .when(shell.state.fs_entries.is_empty(), |row| {
                                row.child(div().text_xs().text_color(muted).child("正在加载工作区文件..."))
                            })
                            .children(shell.state.fs_entries.iter().take(12).map(|e| {
                                let rel = if shell.state.fs_rel_dir.is_empty() {
                                    e.name.clone()
                                } else {
                                    format!("{}/{}", shell.state.fs_rel_dir, e.name)
                                };
                                let insert_rel = rel.clone();
                                Button::new(SharedString::from(format!("mention-{rel}")))
                                    .xsmall()
                                    .ghost()
                                    .label(format!("@{}", e.name))
                                    .on_click(cx.listener(move |this, _, window, cx| {
                                        this.insert_composer_mention(insert_rel.clone(), window, cx);
                                    }))
                            })),
                    )
                })
                // Composer bar (with slash/mention/history quick buttons)
                .child(
                    h_flex()
                        .gap_1()
                        .items_center()
                        .child(
                            Button::new("composer-slash")
                                .xsmall()
                                .ghost()
                                .label("/")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.state.slash_menu_open = !this.state.slash_menu_open;
                                    this.state.mention_menu_open = false;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("composer-mention")
                                .xsmall()
                                .ghost()
                                .label("@")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.toggle_mention_menu(cx);
                                })),
                        )
                        .child(
                            Button::new("composer-hist-prev")
                                .xsmall()
                                .ghost()
                                .label("↑")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.cycle_composer_history(true, window, cx);
                                })),
                        )
                        .child(
                            Button::new("composer-hist-next")
                                .xsmall()
                                .ghost()
                                .label("↓")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.cycle_composer_history(false, window, cx);
                                })),
                        )
                        .child(div().flex_1().child(Input::new(composer)))
                        .when(busy, |el| {
                            el.child(
                                Button::new("cancel-turn")
                                    .danger()
                                    .label("中断")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.cancel_turn(cx);
                                    })),
                            )
                        })
                        .child(
                            Button::new("send-prompt")
                                .primary()
                                .label("发送")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.send_current_prompt(window, cx);
                                })),
                        ),
                ),
        )
        // Optional Companion Drawer

        .when(shell.state.drawer_open, |el| {
            el.child(render_companion_drawer(
                shell,
                note_title_input,
                note_body_input,
                terminal_input,
                worktree_branch_input,
                cx,
            ))
        })
}

fn render_cold_start_card(
    vas: crate::theme::VasTheme,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    const STARTERS: [(&str, &str, &str); 4] = [
        (
            "代码库导览",
            "梳理目录结构、核心入口与技术栈",
            "请帮我快速梳理当前工作区项目的目录结构、核心入口文件与主要模块职责。",
        ),
        (
            "审查近期变更",
            "结合 git status / diff 检查潜在风险",
            "请查看当前仓库的 git 变更与最近提交，指出潜在风险与可改进点。",
        ),
        (
            "排查错误与测试",
            "定位失败原因并给出最小修复方案",
            "请运行或分析当前项目的测试与构建状态，定位存在的问题并提出最小修复建议。",
        ),
        (
            "生成架构说明",
            "输出清晰的设计文档与关键流程图",
            "请为当前项目整理一份简洁的架构说明文档，覆盖核心数据流与扩展点。",
        ),
    ];

    v_flex()
        .p_6()
        .my_4()
        .rounded_lg()
        .border_1()
        .border_color(vas.border_card)
        .bg(vas.bg_2)
        .gap_4()
        .child(
            v_flex()
                .gap_1()
                .child(
                    div()
                        .text_base()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(vas.text_0)
                        .child("Visual Agent Shell · 快速开始"),
                )
                .child(
                    div()
                        .text_xs()
                        .text_color(vas.text_2)
                        .child("点击下方快捷任务立即填入指令（未建会话时将自动创建），或使用 Ctrl+N 新建会话 / Ctrl+K 打开命令面板。"),
                ),
        )
        .child(
            h_flex()
                .flex_wrap()
                .gap_2()
                .children(STARTERS.into_iter().enumerate().map(|(idx, (title, desc, prompt))| {
                    v_flex()
                        .w(px(240.))
                        .p_3()
                        .rounded_md()
                        .border_1()
                        .border_color(vas.border)
                        .bg(vas.bg_1)
                        .gap_1()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(vas.accent)
                                .child(title),
                        )
                        .child(div().text_xs().text_color(vas.text_2).child(desc))
                        .child(
                            h_flex().pt_1().justify_end().child(
                                Button::new(SharedString::from(format!("starter-{idx}")))
                                    .xsmall()
                                    .ghost()
                                    .label("一键填入")
                                    .on_click(cx.listener(move |this, _, window, cx| {
                                        this.quick_start_prompt(prompt, window, cx);
                                    })),
                            ),
                        )
                })),
        )
}

/// Lightweight structured Markdown block renderer for assistant replies
/// (fenced code blocks with copy buttons, headings, quotes, list items, and paragraphs).
fn render_markdown_blocks(
    row_idx: usize,
    text: &str,
    vas: crate::theme::VasTheme,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let border = vas.border;
    let muted = vas.text_2;
    let code_bg = vas.bg_code;
    let accent = vas.accent;
    let full_text = text.to_string();

    enum MdBlock {
        Code { lang: String, body: String },
        Heading { level: u8, text: String },
        Quote(String),
        ListItem(String),
        Paragraph(String),
    }

    let mut blocks: Vec<MdBlock> = Vec::new();
    let mut in_code = false;
    let mut code_lang = String::new();
    let mut code_lines: Vec<String> = Vec::new();
    let mut para_lines: Vec<String> = Vec::new();

    let flush_para = |para: &mut Vec<String>, out: &mut Vec<MdBlock>| {
        if !para.is_empty() {
            out.push(MdBlock::Paragraph(para.join("\n")));
            para.clear();
        }
    };

    for line in text.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix("```") {
            if in_code {
                blocks.push(MdBlock::Code {
                    lang: code_lang.clone(),
                    body: code_lines.join("\n"),
                });
                code_lang.clear();
                code_lines.clear();
                in_code = false;
            } else {
                flush_para(&mut para_lines, &mut blocks);
                code_lang = rest.trim().to_string();
                in_code = true;
            }
            continue;
        }
        if in_code {
            code_lines.push(line.to_string());
            continue;
        }
        if trimmed.is_empty() {
            flush_para(&mut para_lines, &mut blocks);
        } else if let Some(h) = trimmed.strip_prefix("### ") {
            flush_para(&mut para_lines, &mut blocks);
            blocks.push(MdBlock::Heading {
                level: 3,
                text: h.to_string(),
            });
        } else if let Some(h) = trimmed.strip_prefix("## ") {
            flush_para(&mut para_lines, &mut blocks);
            blocks.push(MdBlock::Heading {
                level: 2,
                text: h.to_string(),
            });
        } else if let Some(h) = trimmed.strip_prefix("# ") {
            flush_para(&mut para_lines, &mut blocks);
            blocks.push(MdBlock::Heading {
                level: 1,
                text: h.to_string(),
            });
        } else if let Some(q) = trimmed.strip_prefix("> ") {
            flush_para(&mut para_lines, &mut blocks);
            blocks.push(MdBlock::Quote(q.to_string()));
        } else if trimmed.starts_with("- ") || trimmed.starts_with("* ") {
            flush_para(&mut para_lines, &mut blocks);
            blocks.push(MdBlock::ListItem(format!("• {}", &trimmed[2..])));
        } else {
            para_lines.push(line.to_string());
        }
    }
    if in_code && !code_lines.is_empty() {
        blocks.push(MdBlock::Code {
            lang: code_lang,
            body: code_lines.join("\n"),
        });
    } else {
        flush_para(&mut para_lines, &mut blocks);
    }

    v_flex()
        .p_3()
        .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(vas.text_1)
                        .child("助手"),
                )
                .child(
                    Button::new(SharedString::from(format!("copy-msg-{row_idx}")))
                        .xsmall()
                        .ghost()
                        .label("复制")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.copy_text_to_clipboard(full_text.clone(), "已复制助手回复", cx);
                        })),
                ),
        )
        .children(blocks.into_iter().enumerate().map(|(b_idx, b)| match b {
            MdBlock::Code { lang, body } => {
                let code_copy = body.clone();
                let lang_label = if lang.is_empty() {
                    "code".to_string()
                } else {
                    lang
                };
                v_flex()
                    .rounded_md()
                    .border_1()
                    .border_color(border)
                    .bg(code_bg)
                    .p_2()
                    .gap_1()
                    .child(
                        h_flex()
                            .items_center()
                            .justify_between()
                            .child(div().text_xs().text_color(accent).child(lang_label))
                            .child(
                                Button::new(SharedString::from(format!(
                                    "copy-code-{row_idx}-{b_idx}"
                                )))
                                .xsmall()
                                .ghost()
                                .label("复制代码")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.copy_text_to_clipboard(
                                        code_copy.clone(),
                                        "已复制代码片段",
                                        cx,
                                    );
                                })),
                            ),
                    )
                    .child(div().text_xs().text_color(vas.text_0).child(body))
                    .into_any_element()
            }
            MdBlock::Heading { level, text } => {
                let d = div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(vas.text_0)
                    .child(text);
                match level {
                    1 => d.text_lg().into_any_element(),
                    2 => d.text_base().into_any_element(),
                    _ => d.text_sm().into_any_element(),
                }
            }
            MdBlock::Quote(q) => div()
                .pl_3()
                .border_l_2()
                .border_color(accent)
                .text_sm()
                .text_color(muted)
                .child(q)
                .into_any_element(),
            MdBlock::ListItem(item) => div()
                .pl_2()
                .text_sm()
                .text_color(vas.text_0)
                .child(item)
                .into_any_element(),
            MdBlock::Paragraph(p) => div()
                .text_sm()
                .text_color(vas.text_0)
                .child(p)
                .into_any_element(),
        }))
}
