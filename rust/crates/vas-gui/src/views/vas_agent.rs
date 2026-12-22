//! Persistent global VAS Agent companion panel.
//!
//! Toggleable from any page via NavRail; supports mode switching (chat/bind/scan/tune/agents),
//! personality switching, persistent independent history, and direct LLM chat.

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

const MODES: [(&str, &str); 5] = [
    ("chat", "讨论"),
    ("bind", "绑定"),
    ("scan", "巡检"),
    ("tune", "微调"),
    ("agents", "子代理"),
];

pub fn render_vas_agent_panel(
    shell: &VasShellView,
    input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let active_mode = shell.state.vas_agent_mode.as_str();
    let active_persona = shell.state.vas_agent_active_persona.as_str();

    v_flex()
        .w(px(360.))
        .h_full()
        .bg(vas.bg_0)
        .border_l_1()
        .border_color(vas.border)
        .p_3()
        .gap_2()
        // Header
        .child(
            h_flex()
                .pb_2()
                .border_b_1()
                .border_color(vas.border)
                .items_center()
                .justify_between()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_sm()
                        .text_color(vas.accent)
                        .child("VAS Agent 伴随助手"),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child(
                            Button::new("va-clear")
                                .xsmall()
                                .ghost()
                                .label("清空")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.clear_vas_agent_history(cx);
                                })),
                        )
                        .child(
                            Button::new("va-close")
                                .xsmall()
                                .ghost()
                                .label("×")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.state.vas_agent_open = false;
                                    cx.notify();
                                })),
                        ),
                ),
        )
        // Mode tabs
        .child(
            h_flex()
                .flex_wrap()
                .gap_1()
                .children(MODES.into_iter().map(|(mid, label)| {
                    let selected = active_mode == mid;
                    let btn = Button::new(SharedString::from(format!("va-mode-{mid}")))
                        .xsmall()
                        .label(label);
                    let btn = if selected { btn.primary() } else { btn.ghost() };
                    btn.on_click(cx.listener(move |this, _, _, cx| {
                        this.switch_vas_agent_mode(mid, cx);
                    }))
                })),
        )
        // Persona chips
        .child(
            h_flex()
                .flex_wrap()
                .gap_1()
                .items_center()
                .child(div().text_xs().text_color(vas.text_2).child("人设:"))
                .children(shell.state.vas_agent_personas.iter().take(6).map(|p| {
                    let pid = p.id.clone();
                    let selected = active_persona == p.id;
                    let label = format!("{} {}", p.icon, p.name);
                    let btn = Button::new(SharedString::from(format!("va-persona-{}", p.id)))
                        .xsmall()
                        .label(label);
                    let btn = if selected { btn.primary() } else { btn.ghost() };
                    btn.on_click(cx.listener(move |this, _, _, cx| {
                        this.set_vas_agent_persona(pid.clone(), cx);
                    }))
                })),
        )
        // Messages
        .child(
            v_flex()
                .id("vas-agent-scroll")
                .flex_1()
                .overflow_y_scroll()
                .gap_2()
                .when(shell.state.vas_agent_messages.is_empty(), |el| {
                    el.child(
                        div()
                            .p_3()
                            .rounded_md()
                            .bg(vas.bg_2)
                            .border_1()
                            .border_color(vas.border_card)
                            .text_xs()
                            .text_color(vas.text_2)
                            .child("独立常驻助手，不污染主会话列表。可随时讨论方案、巡检项目或切换人设。"),
                    )
                })
                .children(shell.state.vas_agent_messages.iter().enumerate().map(|(idx, m)| {
                    let is_user = m.role == "user";
                    let copy_text = m.content.clone();
                    v_flex()
                        .p_2()
                        .rounded_md()
                        .border_1()
                        .border_color(if is_user { vas.accent } else { vas.border_card })
                        .bg(if is_user { vas.accent_soft } else { vas.bg_2 })
                        .gap_1()
                        .child(
                            h_flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(if is_user { vas.accent } else { vas.text_1 })
                                        .child(if is_user { "你" } else { "VAS Agent" }),
                                )
                                .when(!is_user, |row| {
                                    row.child(
                                        Button::new(SharedString::from(format!("va-copy-{idx}")))
                                            .xsmall()
                                            .ghost()
                                            .label("复制")
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.copy_text_to_clipboard(
                                                    copy_text.clone(),
                                                    "已复制伴随助手回复",
                                                    cx,
                                                );
                                            })),
                                    )
                                }),
                        )
                        .child(div().text_xs().text_color(vas.text_0).child(m.content.clone()))
                })),
        )
        // Input bar
        .child(
            h_flex()
                .gap_1()
                .items_center()
                .child(div().flex_1().child(Input::new(input)))
                .child(
                    Button::new("va-send")
                        .small()
                        .primary()
                        .label(if shell.state.vas_agent_busy { "思考中" } else { "发送" })
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.send_vas_agent_message(window, cx);
                        })),
                ),
        )
}
