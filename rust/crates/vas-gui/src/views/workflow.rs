//! Workflow Studio view: project & global YAML library, built-in templates, inline editor & runner.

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

pub fn render_workflow_view(
    shell: &VasShellView,
    workflow_yaml_input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let border = vas.border;
    let muted = vas.text_2;
    let secondary = vas.bg_2;

    let active_name = shell.state.active_workflow_name.clone();
    let active_scope = shell.state.active_workflow_scope.clone();

    v_flex()
        .flex_1()
        .h_full()
        .p_5()
        .gap_4()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    v_flex()
                        .child(
                            div()
                                .text_lg()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child("工作流工作室（项目库 · 全局库 · 内置模板）"),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!("当前项目目录: {}", shell.state.workspace_cwd)),
                        ),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("wf-refresh")
                                .small()
                                .ghost()
                                .label("刷新列表")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_workflows(cx);
                                })),
                        )
                        .child(
                            Button::new("wf-start-session")
                                .small()
                                .primary()
                                .label("+ 启动工作流会话")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.create_session_for_kernel("workflow".to_string(), None, cx);
                                })),
                        ),
                ),
        )
        // Built-in templates strip
        .when(!shell.state.workflow_templates.is_empty(), |el| {
            el.child(
                v_flex()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(vas.border_card)
                    .bg(secondary)
                    .gap_2()
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(vas.accent)
                            .child(format!(
                                "内置工作流模板 ({}) — 点击一键应用到当前项目 .vca/workflows/",
                                shell.state.workflow_templates.len()
                            )),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .gap_2()
                            .children(shell.state.workflow_templates.iter().map(|tpl| {
                                let tid = tpl.id.clone();
                                let label = if tpl.name.is_empty() {
                                    tpl.id.clone()
                                } else {
                                    tpl.name.clone()
                                };
                                Button::new(SharedString::from(format!("wf-tpl-{}", tpl.id)))
                                    .xsmall()
                                    .ghost()
                                    .label(format!("+ {label}"))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.apply_workflow_template(tid.clone(), cx);
                                    }))
                            })),
                    ),
            )
        })
        .child(
            h_flex()
                .flex_1()
                .gap_4()
                // Left workflow list
                .child(
                    v_flex()
                        .w(px(260.))
                        .h_full()
                        .p_3()
                        .rounded_md()
                        .border_1()
                        .border_color(border)
                        .gap_2()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(format!("可用工作流 ({})", shell.state.workflows.len())),
                        )
                        .child(
                            v_flex()
                                .id("wf-list-scroll")
                                .flex_1()
                                .overflow_y_scroll()
                                .gap_1()
                                .when(shell.state.workflows.is_empty(), |el| {
                                    el.child(
                                        div()
                                            .text_xs()
                                            .text_color(muted)
                                            .child("未发现 .vca/workflows/*.yaml 或全局工作流，可从上方一键应用模板。"),
                                    )
                                })
                                .children(shell.state.workflows.iter().map(|wf| {
                                    let name = wf.name.clone();
                                    let scope = wf.scope.clone();
                                    let active = active_name.as_deref() == Some(&wf.name)
                                        && active_scope == wf.scope;
                                    let tag = if wf.scope == "global" { "全局" } else { "项目" };
                                    let btn = Button::new(SharedString::from(format!(
                                        "wf-{}-{}",
                                        wf.scope, wf.name
                                    )))
                                    .small()
                                    .label(format!("[{tag}] {}", wf.name));
                                    let btn = if active { btn.primary() } else { btn.ghost() };
                                    btn.on_click(cx.listener(move |this, _, window, cx| {
                                        this.open_workflow(scope.clone(), name.clone(), window, cx);
                                    }))
                                })),
                        ),
                )
                // Right YAML editor & save
                .child(
                    v_flex()
                        .flex_1()
                        .h_full()
                        .p_3()
                        .rounded_md()
                        .border_1()
                        .border_color(border)
                        .bg(secondary)
                        .gap_2()
                        .child(
                            h_flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_sm()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .child(match &active_name {
                                            Some(name) => format!("[{active_scope}] {name}"),
                                            None => "选择左侧工作流进行查看或编辑 YAML".to_string(),
                                        }),
                                )
                                .when(active_name.is_some(), |el| {
                                    let is_global = active_scope == "global";
                                    el.child(
                                        h_flex()
                                            .gap_2()
                                            .when(is_global, |b| {
                                                b.child(
                                                    Button::new("wf-copy-project")
                                                        .small()
                                                        .ghost()
                                                        .label("复制到项目")
                                                        .on_click(cx.listener(|this, _, _, cx| {
                                                            this.copy_active_workflow_to_project(cx);
                                                        })),
                                                )
                                            })
                                            .child(
                                                Button::new("wf-ai-optimize")
                                                    .small()
                                                    .ghost()
                                                    .label("AI 优化")
                                                    .on_click(cx.listener(|this, _, window, cx| {
                                                        this.ask_agent_about_workflow(window, cx);
                                                    })),
                                            )
                                            .child(
                                                Button::new("wf-run-active")
                                                    .small()
                                                    .ghost()
                                                    .label("运行此工作流")
                                                    .on_click(cx.listener(|this, _, window, cx| {
                                                        this.run_active_workflow(window, cx);
                                                    })),
                                            )
                                            .child(
                                                Button::new("wf-delete-active")
                                                    .small()
                                                    .danger()
                                                    .label("删除")
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.delete_active_workflow(cx);
                                                    })),
                                            )
                                            .child(
                                                Button::new("wf-save-yaml")
                                                    .small()
                                                    .primary()
                                                    .label("保存 YAML")
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.save_active_workflow(cx);
                                                    })),
                                            ),
                                    )
                                }),
                        )
                        // Visual DAG / step pipeline preview
                        .when(active_name.is_some(), |el| {
                            let nodes = parse_workflow_nodes(&shell.state.active_workflow_yaml);
                            el.when(!nodes.is_empty(), |box_el| {
                                box_el.child(
                                    v_flex()
                                        .p_2()
                                        .rounded_sm()
                                        .border_1()
                                        .border_color(vas.border_card)
                                        .bg(vas.bg_1)
                                        .gap_1()
                                        .child(
                                            div()
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(vas.accent)
                                                .child(format!("节点流水线概览（{} 步）", nodes.len())),
                                        )
                                        .child(
                                            h_flex()
                                                .flex_wrap()
                                                .items_center()
                                                .gap_2()
                                                .children(nodes.into_iter().enumerate().map(|(i, (id, kind, deps))| {
                                                    let dep_text = if deps.is_empty() {
                                                        String::new()
                                                    } else {
                                                        format!(" ← {}", deps.join(","))
                                                    };
                                                    h_flex()
                                                        .items_center()
                                                        .gap_1()
                                                        .when(i > 0, |r| {
                                                            r.child(div().text_xs().text_color(muted).child("→"))
                                                        })
                                                        .child(
                                                            v_flex()
                                                                .px_2()
                                                                .py_1()
                                                                .rounded_sm()
                                                                .border_1()
                                                                .border_color(vas.border)
                                                                .bg(vas.bg_2)
                                                                .child(
                                                                    div()
                                                                        .text_xs()
                                                                        .font_weight(FontWeight::SEMIBOLD)
                                                                        .text_color(vas.text_0)
                                                                        .child(id),
                                                                )
                                                                .child(
                                                                    div()
                                                                        .text_xs()
                                                                        .text_color(muted)
                                                                        .child(format!("{kind}{dep_text}")),
                                                                ),
                                                        )
                                                })),
                                        ),
                                )
                            })
                        })
                        .child(div().flex_1().child(Input::new(workflow_yaml_input))),
                ),
        )
}

/// Lightweight YAML node extractor for visual DAG preview (`steps:` / `nodes:` entries).
fn parse_workflow_nodes(yaml: &str) -> Vec<(String, String, Vec<String>)> {
    let mut nodes: Vec<(String, String, Vec<String>)> = Vec::new();
    let mut cur_id: Option<String> = None;
    let mut cur_kind = String::from("step");
    let mut cur_deps: Vec<String> = Vec::new();

    for raw in yaml.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("- id:") {
            if let Some(id) = cur_id.take() {
                nodes.push((id, std::mem::take(&mut cur_kind), std::mem::take(&mut cur_deps)));
            }
            cur_id = Some(rest.trim().trim_matches('"').trim_matches('\'').to_string());
            cur_kind = String::from("step");
        } else if let Some(rest) = line.strip_prefix("- name:") {
            if let Some(id) = cur_id.take() {
                nodes.push((id, std::mem::take(&mut cur_kind), std::mem::take(&mut cur_deps)));
            }
            cur_id = Some(rest.trim().trim_matches('"').trim_matches('\'').to_string());
            cur_kind = String::from("step");
        } else if cur_id.is_some() {
            if let Some(rest) = line
                .strip_prefix("type:")
                .or_else(|| line.strip_prefix("kind:"))
                .or_else(|| line.strip_prefix("capability:"))
            {
                let v = rest.trim().trim_matches('"').trim_matches('\'');
                if !v.is_empty() {
                    cur_kind = v.to_string();
                }
            } else if let Some(rest) = line.strip_prefix("needs:").or_else(|| line.strip_prefix("depends_on:")) {
                let cleaned = rest.trim().trim_start_matches('[').trim_end_matches(']');
                for item in cleaned.split(',') {
                    let s = item.trim().trim_matches('"').trim_matches('\'');
                    if !s.is_empty() {
                        cur_deps.push(s.to_string());
                    }
                }
            }
        }
    }
    if let Some(id) = cur_id {
        nodes.push((id, cur_kind, cur_deps));
    }
    nodes
}
