//! Cockpit telemetry & usage ledger view.

use gpui::*;
use gpui::prelude::FluentBuilder;
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    h_flex, v_flex,
};

use crate::shell::VasShellView;

pub fn render_cockpit_view(
    shell: &VasShellView,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let border = vas.border;
    let muted = vas.text_2;
    let summary = shell.state.cockpit.clone();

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
                    div()
                        .text_lg()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("驾驶舱 · 系统与用量监控"),
                )
                .child(
                    Button::new("cockpit-refresh")
                        .small()
                        .primary()
                        .label("刷新指标")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_cockpit(cx);
                        })),
                ),
        )
        .when_some(summary.as_ref(), |el, s| {
            let used_mem = s.total_mem_mb.saturating_sub(s.free_mem_mb);
            el.child(
                h_flex()
                    .gap_3()
                    .flex_wrap()
                    .child(metric_card(
                        "活跃会话",
                        format!("{} 个", s.active_session_count),
                        format!("可用内核 {}/{}", s.available_kernel_count, s.total_kernel_count),
                        vas.border_card,
                        vas.bg_2,
                        vas.accent,
                        muted,
                    ))
                    .child(metric_card(
                        "系统内存",
                        format!("{used_mem} / {} MB", s.total_mem_mb),
                        format!("{} {} · {} 核", s.platform, s.arch, s.cpu_count),
                        vas.border_card,
                        vas.bg_2,
                        vas.green,
                        muted,
                    ))
                    .child(metric_card(
                        "vas-daemon",
                        format!("RSS {} MB", s.daemon_rss_mb),
                        format!("已运行 {} 秒", s.daemon_uptime_sec),
                        vas.border_card,
                        vas.bg_2,
                        vas.text_0,
                        muted,
                    ))
                    .child(metric_card(
                        "用量账本记录",
                        format!("{} 条", s.usage_ledger_count),
                        "本地估算，不作计费依据".to_string(),
                        vas.border_card,
                        vas.bg_2,
                        vas.amber,
                        muted,
                    )),
            )
            .child(
                v_flex()
                    .id("cockpit-ledger-scroll")
                    .flex_1()
                    .overflow_y_scroll()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(vas.border_card)
                    .bg(vas.bg_2)
                    .gap_2()
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(vas.accent)
                            .child("近期会话 Token 账本（本地估算，不作计费依据）"),
                    )
                    .when(s.usage_entries.is_empty(), |l| {
                        l.child(div().text_xs().text_color(muted).child("暂无用量记录。"))
                    })
                    .children(s.usage_entries.iter().rev().map(|u| {
                        h_flex()
                            .p_2()
                            .rounded_sm()
                            .border_1()
                            .border_color(border)
                            .bg(vas.bg_1)
                            .items_center()
                            .justify_between()
                            .text_xs()
                            .child(
                                div()
                                    .text_color(vas.text_0)
                                    .child(format!(
                                        "{} · {} ({})",
                                        u.provider_id,
                                        u.model_id.as_deref().unwrap_or("default"),
                                        u.session_id
                                    )),
                            )
                            .child(
                                div()
                                    .px_2()
                                    .py_0p5()
                                    .rounded_sm()
                                    .bg(vas.bg_code)
                                    .text_color(vas.accent)
                                    .child(format!("{} tokens", u.used_tokens)),
                            )
                    })),
            )
            .child(
                v_flex()
                    .id("cockpit-audit-scroll")
                    .max_h(px(220.))
                    .overflow_y_scroll()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(vas.border_card)
                    .bg(vas.bg_2)
                    .gap_2()
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(vas.accent)
                            .child(format!("近期审计日志 ({})", shell.state.audit_entries.len())),
                    )
                    .when(shell.state.audit_entries.is_empty(), |l| {
                        l.child(div().text_xs().text_color(muted).child("暂无审计记录。"))
                    })
                    .children(shell.state.audit_entries.iter().rev().take(30).map(|a| {
                        h_flex()
                            .p_2()
                            .rounded_sm()
                            .border_1()
                            .border_color(border)
                            .bg(vas.bg_1)
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .text_xs()
                            .child(
                                div()
                                    .px_1()
                                    .rounded_sm()
                                    .bg(vas.accent_soft)
                                    .text_color(vas.accent)
                                    .child(a.kind.clone()),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .text_color(vas.text_1)
                                    .child(a.detail.clone().unwrap_or_else(|| {
                                        a.session_id.clone().unwrap_or_else(|| "-".to_string())
                                    })),
                            )
                    })),
            )
            // Project Issues board (Beads / .beads)
            .child(
                v_flex()
                    .id("cockpit-issues-scroll")
                    .max_h(px(220.))
                    .overflow_y_scroll()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(vas.border_card)
                    .bg(vas.bg_2)
                    .gap_2()
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(vas.accent)
                            .child(match shell.state.cockpit_issues.as_ref() {
                                Some(res) if res.ok => {
                                    let closed = res
                                        .issues
                                        .iter()
                                        .filter(|i| i.status == "closed" || i.status == "done")
                                        .count();
                                    format!(
                                        "项目任务看板 · Issues ({} 条，已完成 {})",
                                        res.issues.len(),
                                        closed
                                    )
                                }
                                _ => "项目任务看板 · Issues".to_string(),
                            }),
                    )
                    .child(match shell.state.cockpit_issues.as_ref() {
                        Some(res) if res.ok && !res.issues.is_empty() => v_flex()
                            .gap_1()
                            .children(res.issues.iter().take(25).map(|iss| {
                                let prio_color = match iss.priority {
                                    0 => vas.red,
                                    1 => vas.amber,
                                    _ => vas.accent,
                                };
                                h_flex()
                                    .p_2()
                                    .rounded_sm()
                                    .border_1()
                                    .border_color(border)
                                    .bg(vas.bg_1)
                                    .items_center()
                                    .justify_between()
                                    .gap_2()
                                    .text_xs()
                                    .child(
                                        h_flex()
                                            .gap_2()
                                            .items_center()
                                            .child(
                                                div()
                                                    .px_1()
                                                    .rounded_sm()
                                                    .bg(vas.bg_code)
                                                    .text_color(prio_color)
                                                    .child(format!("P{}", iss.priority)),
                                            )
                                            .child(
                                                div()
                                                    .text_color(vas.text_0)
                                                    .child(format!("{} · {}", iss.id, iss.title)),
                                            ),
                                    )
                                    .child(
                                        div()
                                            .px_1()
                                            .rounded_sm()
                                            .bg(vas.accent_soft)
                                            .text_color(vas.accent)
                                            .child(iss.status.clone()),
                                    )
                            }))
                            .into_any_element(),
                        Some(res) if res.ok => div()
                            .text_xs()
                            .text_color(muted)
                            .child("当前项目暂无 Issue 记录。")
                            .into_any_element(),
                        Some(res) => div()
                            .text_xs()
                            .text_color(muted)
                            .child(
                                res.error
                                    .clone()
                                    .unwrap_or_else(|| "未检测到 .beads 任务库。".to_string()),
                            )
                            .into_any_element(),
                        None => div()
                            .text_xs()
                            .text_color(muted)
                            .child("点击右上角「刷新指标」扫描当前项目 .beads 任务。")
                            .into_any_element(),
                    }),
            )
        })
        .when(summary.is_none(), |el| {
            el.child(
                div()
                    .text_sm()
                    .text_color(muted)
                    .child("正在加载驾驶舱实时监控数据，或点击右上角「刷新指标」。"),
            )
        })
}

fn metric_card(
    title: &'static str,
    value: String,
    subtitle: String,
    border: Hsla,
    card_bg: Hsla,
    value_color: Hsla,
    muted: Hsla,
) -> impl IntoElement {
    v_flex()
        .w(px(210.))
        .p_3()
        .rounded_md()
        .border_1()
        .border_color(border)
        .bg(card_bg)
        .gap_1()
        .child(div().text_xs().text_color(muted).child(title))
        .child(
            div()
                .text_lg()
                .font_weight(FontWeight::BOLD)
                .text_color(value_color)
                .child(value),
        )
        .child(div().text_xs().text_color(muted).child(subtitle))
}
