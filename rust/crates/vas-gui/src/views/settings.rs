//! Settings Center view: Theme & General/Proxy, Kernels, Providers, MCP, Skills & Hooks.

use gpui::*;
use gpui::prelude::FluentBuilder;
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    input::{Input, InputState},
    v_flex,
};
use serde_json::json;

use crate::shell::VasShellView;
use crate::state::SettingsTab;
use crate::theme::{ALL_THEME_IDS, vas_theme_by_id};

#[allow(clippy::too_many_arguments)]
pub fn render_settings_view(
    shell: &VasShellView,
    proxy_host_input: &Entity<InputState>,
    proxy_port_input: &Entity<InputState>,
    prov_name_input: &Entity<InputState>,
    prov_url_input: &Entity<InputState>,
    prov_key_input: &Entity<InputState>,
    mcp_name_input: &Entity<InputState>,
    mcp_cmd_input: &Entity<InputState>,
    mcp_args_input: &Entity<InputState>,
    auto_name_input: &Entity<InputState>,
    auto_prompt_input: &Entity<InputState>,
    skill_name_input: &Entity<InputState>,
    skill_desc_input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = vas_theme_by_id(&shell.state.theme_id);
    let border = vas.border;
    let muted = vas.text_2;
    let secondary = vas.bg_2;
    let tab = shell.state.settings_tab;

    v_flex()
        .flex_1()
        .h_full()
        .p_5()
        .gap_4()
        // Header + refresh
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
                                .child("设置中心（实时共享 settings.json）"),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child("所有修改直接持久化至 VAS 配置目录，与 Electron 版本 100% 互通"),
                        ),
                )
                .child(
                    Button::new("refresh-settings")
                        .small()
                        .ghost()
                        .label("刷新全部配置")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_bootstrap(cx);
                            this.refresh_skills(cx);
                        })),
                ),
        )
        // Sub-tab bar (6 tabs)
        .child(
            h_flex()
                .flex_wrap()
                .gap_2()
                .pb_2()
                .border_b_1()
                .border_color(border)
                .child(settings_tab_btn("stab-general", "主题与通用", tab == SettingsTab::General, SettingsTab::General, cx))
                .child(settings_tab_btn("stab-kernels", "内核管理", tab == SettingsTab::Kernels, SettingsTab::Kernels, cx))
                .child(settings_tab_btn("stab-providers", "模型供应商", tab == SettingsTab::Providers, SettingsTab::Providers, cx))
                .child(settings_tab_btn("stab-mcp", "MCP 服务器", tab == SettingsTab::Mcp, SettingsTab::Mcp, cx))
                .child(settings_tab_btn("stab-skills", "Skills 技能", tab == SettingsTab::Skills, SettingsTab::Skills, cx))
                .child(settings_tab_btn("stab-hooks", "Hooks 钩子", tab == SettingsTab::Hooks, SettingsTab::Hooks, cx))
                .child(settings_tab_btn("stab-storage", "存储与回收站", tab == SettingsTab::Storage, SettingsTab::Storage, cx))
                .child(settings_tab_btn("stab-automation", "自动化", tab == SettingsTab::Automation, SettingsTab::Automation, cx))
                .child(settings_tab_btn("stab-plugins", "插件", tab == SettingsTab::Plugins, SettingsTab::Plugins, cx)),
        )
        // Tab body
        .child(match tab {
            SettingsTab::General => {
                render_general_tab(shell, proxy_host_input, proxy_port_input, border, muted, secondary, cx)
                    .into_any_element()
            }
            SettingsTab::Kernels => {
                render_kernels_tab(shell, border, muted, cx).into_any_element()
            }
            SettingsTab::Providers => render_providers_tab(
                shell,
                prov_name_input,
                prov_url_input,
                prov_key_input,
                border,
                muted,
                secondary,
                cx,
            )
            .into_any_element(),
            SettingsTab::Mcp => render_mcp_tab(
                shell,
                mcp_name_input,
                mcp_cmd_input,
                mcp_args_input,
                border,
                muted,
                secondary,
                cx,
            )
            .into_any_element(),
            SettingsTab::Skills => render_skills_tab(
                shell,
                skill_name_input,
                skill_desc_input,
                border,
                muted,
                secondary,
                cx,
            )
            .into_any_element(),
            SettingsTab::Hooks => {
                render_hooks_tab(shell, border, muted, cx).into_any_element()
            }
            SettingsTab::Storage => {
                render_storage_tab(shell, vas, border, muted, secondary, cx).into_any_element()
            }
            SettingsTab::Automation => render_automation_tab(
                shell,
                auto_name_input,
                auto_prompt_input,
                vas,
                border,
                muted,
                secondary,
                cx,
            )
            .into_any_element(),
            SettingsTab::Plugins => {
                render_plugins_tab(shell, vas, border, muted, secondary, cx).into_any_element()
            }
        })
}

fn settings_tab_btn(
    id: &'static str,
    label: &'static str,
    active: bool,
    target: SettingsTab,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let btn = Button::new(id).small().label(label);
    let btn = if active { btn.primary() } else { btn.ghost() };
    btn.on_click(cx.listener(move |this, _, _, cx| {
        this.switch_settings_tab(target, cx);
    }))
}

fn render_general_tab(
    shell: &VasShellView,
    proxy_host_input: &Entity<InputState>,
    proxy_port_input: &Entity<InputState>,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let snap = shell.state.settings_snapshot.as_ref();
    let ui = snap.and_then(|v| v.get("ui"));
    let language = ui
        .and_then(|u| u.get("language"))
        .and_then(|v| v.as_str())
        .unwrap_or("zh-CN")
        .to_string();
    let show_thoughts = ui
        .and_then(|u| u.get("showThoughts"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let auto_expand_tools = ui
        .and_then(|u| u.get("autoExpandTools"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let inject_project_ctx = ui
        .and_then(|u| u.get("injectProjectContext"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let proxy = snap.and_then(|v| v.get("networkProxy"));
    let proxy_enabled = proxy
        .and_then(|p| p.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let proxy_type = proxy
        .and_then(|p| p.get("type"))
        .and_then(|v| v.as_str())
        .unwrap_or("http")
        .to_string();

    v_flex()
        .id("settings-general-scroll")
        .flex_1()
        .overflow_y_scroll()
        .gap_4()
        // Theme palette picker (mirrors ThemePanel.tsx 6 themes)
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .bg(secondary)
                .gap_3()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("VAS 主题色调（6 套内置配色 · 与 Electron 版共享 ui.theme）"),
                )
                .child(
                    h_flex()
                        .flex_wrap()
                        .gap_2()
                        .children(ALL_THEME_IDS.iter().copied().map(|tid| {
                            let t = vas_theme_by_id(tid);
                            let active = shell.state.theme_id == tid;
                            h_flex()
                                .id(SharedString::from(format!("theme-card-{tid}")))
                                .px_3()
                                .py_2()
                                .rounded_md()
                                .border_1()
                                .border_color(if active { t.accent } else { border })
                                .bg(t.bg_1)
                                .items_center()
                                .gap_2()
                                .cursor_pointer()
                                .on_click(cx.listener(move |this, _, window, cx| {
                                    this.set_theme(tid, window, cx);
                                }))
                                .child(
                                    div()
                                        .w(px(12.))
                                        .h(px(12.))
                                        .rounded_full()
                                        .bg(t.accent),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(if active {
                                            FontWeight::SEMIBOLD
                                        } else {
                                            FontWeight::NORMAL
                                        })
                                        .child(t.label),
                                )
                        })),
                ),
        )
        // Language & UI behavior
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .gap_3()
                .child(div().font_weight(FontWeight::SEMIBOLD).child("界面语言与交互行为"))
                .child(
                    h_flex()
                        .gap_2()
                        .items_center()
                        .child(div().text_xs().text_color(muted).child("界面语言:"))
                        .child({
                            let btn = Button::new("lang-zh").small().label("简体中文 (zh-CN)");
                            let btn = if language.starts_with("zh") { btn.primary() } else { btn.ghost() };
                            btn.on_click(cx.listener(|this, _, _, cx| {
                                this.set_language("zh-CN", cx);
                            }))
                        })
                        .child({
                            let btn = Button::new("lang-en").small().label("English (en-US)");
                            let btn = if language.starts_with("en") { btn.primary() } else { btn.ghost() };
                            btn.on_click(cx.listener(|this, _, _, cx| {
                                this.set_language("en-US", cx);
                            }))
                        }),
                )
                .child(toggle_row(
                    "ui-show-thoughts",
                    "默认展开智能体思考过程 (ui.showThoughts)",
                    show_thoughts,
                    border,
                    muted,
                    cx.listener(move |this, _, _, cx| {
                        this.update_settings_patch(
                            json!({ "ui": { "showThoughts": !show_thoughts } }),
                            "已更新思考过程显示偏好",
                            cx,
                        );
                    }),
                ))
                .child(toggle_row(
                    "ui-auto-expand-tools",
                    "自动展开工具调用详情 (ui.autoExpandTools)",
                    auto_expand_tools,
                    border,
                    muted,
                    cx.listener(move |this, _, _, cx| {
                        this.update_settings_patch(
                            json!({ "ui": { "autoExpandTools": !auto_expand_tools } }),
                            "已更新工具卡片展开偏好",
                            cx,
                        );
                    }),
                ))
                .child(toggle_row(
                    "ui-inject-ctx",
                    "自动注入项目上下文 (ui.injectProjectContext)",
                    inject_project_ctx,
                    border,
                    muted,
                    cx.listener(move |this, _, _, cx| {
                        this.update_settings_patch(
                            json!({ "ui": { "injectProjectContext": !inject_project_ctx } }),
                            "已更新项目上下文注入偏好",
                            cx,
                        );
                    }),
                )),
        )
        // Network proxy settings
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .gap_3()
                .child(div().font_weight(FontWeight::SEMIBOLD).child("网络代理 (networkProxy)"))
                .child(toggle_row(
                    "proxy-enabled-toggle",
                    "启用全局网络代理",
                    proxy_enabled,
                    border,
                    muted,
                    cx.listener(move |this, _, _, cx| {
                        this.update_settings_patch(
                            json!({ "networkProxy": { "enabled": !proxy_enabled } }),
                            "已切换网络代理开关",
                            cx,
                        );
                    }),
                ))
                .child(
                    h_flex()
                        .gap_2()
                        .items_center()
                        .child(div().text_xs().text_color(muted).child("协议:"))
                        .child({
                            let btn = Button::new("proxy-http").xsmall().label("HTTP");
                            let btn = if proxy_type == "http" { btn.primary() } else { btn.ghost() };
                            btn.on_click(cx.listener(|this, _, _, cx| {
                                this.update_settings_patch(
                                    json!({ "networkProxy": { "type": "http" } }),
                                    "代理协议已切为 HTTP",
                                    cx,
                                );
                            }))
                        })
                        .child({
                            let btn = Button::new("proxy-socks5").xsmall().label("SOCKS5");
                            let btn = if proxy_type == "socks5" { btn.primary() } else { btn.ghost() };
                            btn.on_click(cx.listener(|this, _, _, cx| {
                                this.update_settings_patch(
                                    json!({ "networkProxy": { "type": "socks5" } }),
                                    "代理协议已切为 SOCKS5",
                                    cx,
                                );
                            }))
                        }),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .items_center()
                        .child(div().flex_1().child(Input::new(proxy_host_input)))
                        .child(div().w(px(100.)).child(Input::new(proxy_port_input)))
                        .child(
                            Button::new("proxy-save")
                                .small()
                                .primary()
                                .label("保存代理地址")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.save_network_proxy(cx);
                                })),
                        ),
                ),
        )
}

fn toggle_row(
    id: &'static str,
    label: &'static str,
    enabled: bool,
    border: Hsla,
    muted: Hsla,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    let btn = Button::new(id)
        .xsmall()
        .label(if enabled { "已开启" } else { "已关闭" });
    let btn = if enabled { btn.primary() } else { btn.ghost() };
    h_flex()
        .p_2()
        .rounded_sm()
        .border_1()
        .border_color(border)
        .items_center()
        .justify_between()
        .child(div().text_xs().text_color(muted).child(label))
        .child(btn.on_click(on_click))
}

fn render_kernels_tab(
    shell: &VasShellView,
    border: Hsla,
    muted: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    v_flex()
        .id("settings-kernels-scroll")
        .flex_1()
        .overflow_y_scroll()
        .p_3()
        .rounded_md()
        .border_1()
        .border_color(border)
        .gap_2()
        .child(
            div()
                .font_weight(FontWeight::SEMIBOLD)
                .child(format!("内核可用性探测（共 {} 项）", shell.state.kernels.len())),
        )
        .children(shell.state.kernels.iter().map(|k| {
            let kid = k.kernel.clone();
            let is_default = shell.state.selected_kernel == k.kernel;
            h_flex()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    v_flex()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .child(format!("{} ({})", k.label, k.kernel)),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!("{} · {}", k.protocol, k.default_command)),
                        ),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .items_center()
                        .child(div().text_xs().text_color(muted).child(if k.available {
                            "可用"
                        } else {
                            "未安装 / 已禁用"
                        }))
                        .when(k.available, |el| {
                            let btn = Button::new(SharedString::from(format!("kdef-{}", k.kernel)))
                                .xsmall()
                                .label(if is_default { "当前默认" } else { "设为默认" });
                            let btn = if is_default { btn.primary() } else { btn.ghost() };
                            el.child(btn.on_click(cx.listener(move |this, _, _, cx| {
                                this.state.selected_kernel = kid.clone();
                                cx.notify();
                            })))
                        }),
                )
        }))
}

fn render_providers_tab(
    shell: &VasShellView,
    prov_name_input: &Entity<InputState>,
    prov_url_input: &Entity<InputState>,
    prov_key_input: &Entity<InputState>,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let mut providers: Vec<(String, String, String, String, bool, bool)> = shell
        .state
        .settings_snapshot
        .as_ref()
        .and_then(|v| v.get("providers"))
        .and_then(|p| p.as_object())
        .map(|obj| {
            obj.iter()
                .map(|(id, cfg)| {
                    let name = cfg.get("name").and_then(|v| v.as_str()).unwrap_or(id).to_string();
                    let kind = cfg.get("kind").and_then(|v| v.as_str()).unwrap_or("openai-compatible").to_string();
                    let base_url = cfg
                        .get("options")
                        .and_then(|o| o.get("baseURL"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                    let has_key = cfg
                        .get("options")
                        .and_then(|o| o.get("apiKey"))
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| !s.is_empty());
                    (id.clone(), name, kind, base_url, enabled, has_key)
                })
                .collect()
        })
        .unwrap_or_default();
    providers.sort_by(|a, b| a.1.cmp(&b.1));

    v_flex()
        .flex_1()
        .gap_3()
        .child(
            v_flex()
                .id("settings-providers-scroll")
                .flex_1()
                .overflow_y_scroll()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .gap_2()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("模型供应商注册表 ({})", providers.len())),
                )
                .when(providers.is_empty(), |el| {
                    el.child(
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child("暂无模型供应商，可在下方添加 Anthropic 或 OpenAI 兼容端点。"),
                    )
                })
                .children(providers.into_iter().map(|(id, name, kind, base_url, enabled, has_key)| {
                    let toggle_id = id.clone();
                    h_flex()
                        .p_2()
                        .rounded_sm()
                        .border_1()
                        .border_color(border)
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            v_flex()
                                .flex_1()
                                .child(
                                    div()
                                        .text_sm()
                                        .font_weight(FontWeight::MEDIUM)
                                        .child(format!("{name} [{kind}]")),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(muted)
                                        .child(format!(
                                            "{} · API Key: {}",
                                            base_url,
                                            if has_key { "已配置（加密落盘）" } else { "未填写" }
                                        )),
                                ),
                        )
                        .child({
                            let btn = Button::new(SharedString::from(format!("prov-tog-{id}")))
                                .xsmall()
                                .label(if enabled { "已启用" } else { "已禁用" });
                            let btn = if enabled { btn.primary() } else { btn.ghost() };
                            btn.on_click(cx.listener(move |this, _, _, cx| {
                                this.toggle_provider(toggle_id.clone(), !enabled, cx);
                            }))
                        })
                })),
        )
        // Quick add provider form
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .bg(secondary)
                .gap_2()
                .child(div().text_sm().font_weight(FontWeight::SEMIBOLD).child("快速添加模型供应商"))
                .child(
                    h_flex()
                        .gap_2()
                        .child(div().w(px(140.)).child(Input::new(prov_name_input)))
                        .child(div().flex_1().child(Input::new(prov_url_input)))
                        .child(div().w(px(180.)).child(Input::new(prov_key_input))),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("prov-add-openai")
                                .small()
                                .primary()
                                .label("+ 添加 OpenAI 兼容")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.add_provider("openai-compatible", window, cx);
                                })),
                        )
                        .child(
                            Button::new("prov-add-anthropic")
                                .small()
                                .ghost()
                                .label("+ 添加 Anthropic 协议")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.add_provider("anthropic", window, cx);
                                })),
                        ),
                ),
        )
}

fn render_mcp_tab(
    shell: &VasShellView,
    mcp_name_input: &Entity<InputState>,
    mcp_cmd_input: &Entity<InputState>,
    mcp_args_input: &Entity<InputState>,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let mut servers: Vec<(String, bool, String)> = shell
        .state
        .settings_snapshot
        .as_ref()
        .and_then(|v| v.get("mcpServers"))
        .and_then(|m| m.as_object())
        .map(|obj| {
            obj.iter()
                .map(|(name, cfg)| {
                    let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                    let kind = cfg.get("type").and_then(|v| v.as_str()).unwrap_or("stdio");
                    let target = if kind == "remote" {
                        cfg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string()
                    } else {
                        let cmd = cfg.get("command").and_then(|v| v.as_str()).unwrap_or("");
                        let args = cfg
                            .get("args")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|a| a.as_str())
                                    .collect::<Vec<_>>()
                                    .join(" ")
                            })
                            .unwrap_or_default();
                        format!("{cmd} {args}").trim().to_string()
                    };
                    (name.clone(), enabled, format!("[{kind}] {target}"))
                })
                .collect()
        })
        .unwrap_or_default();
    servers.sort_by(|a, b| a.0.cmp(&b.0));

    v_flex()
        .flex_1()
        .gap_3()
        .child(
            v_flex()
                .id("settings-mcp-scroll")
                .flex_1()
                .overflow_y_scroll()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .gap_2()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("已配置 MCP 服务器 ({})", servers.len())),
                )
                .when(servers.is_empty(), |el| {
                    el.child(
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child("暂无 MCP 服务器配置，可在下方快速添加 stdio MCP 服务器。"),
                    )
                })
                .children(servers.into_iter().map(|(name, enabled, desc)| {
                    let probe_text = shell.state.mcp_probes.get(&name).map(|p| {
                        if p.ok {
                            format!(
                                "正常{}",
                                p.latency_ms.map(|ms| format!(" ({ms}ms)")).unwrap_or_default()
                            )
                        } else {
                            format!("失败: {}", p.error.as_deref().unwrap_or("未知错误"))
                        }
                    });
                    let toggle_name = name.clone();
                    let probe_name = name.clone();
                    h_flex()
                        .p_2()
                        .rounded_sm()
                        .border_1()
                        .border_color(border)
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            v_flex()
                                .flex_1()
                                .child(div().text_sm().font_weight(FontWeight::MEDIUM).child(name.clone()))
                                .child(div().text_xs().text_color(muted).child(desc))
                                .when_some(probe_text, |d, txt| {
                                    d.child(div().text_xs().text_color(muted).child(format!("探测结果: {txt}")))
                                }),
                        )
                        .child(
                            h_flex()
                                .gap_1()
                                .child(
                                    Button::new(SharedString::from(format!("mcp-probe-{name}")))
                                        .xsmall()
                                        .ghost()
                                        .label("探测")
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.probe_mcp_server(probe_name.clone(), cx);
                                        })),
                                )
                                .child({
                                    let btn = Button::new(SharedString::from(format!("mcp-tog-{name}")))
                                        .xsmall()
                                        .label(if enabled { "已启用" } else { "已禁用" });
                                    let btn = if enabled { btn.primary() } else { btn.ghost() };
                                    btn.on_click(cx.listener(move |this, _, _, cx| {
                                        this.toggle_mcp_server(toggle_name.clone(), !enabled, cx);
                                    }))
                                }),
                        )
                })),
        )
        // Quick add stdio MCP server
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .bg(secondary)
                .gap_2()
                .child(div().text_sm().font_weight(FontWeight::SEMIBOLD).child("快速添加 stdio MCP 服务器"))
                .child(
                    h_flex()
                        .gap_2()
                        .child(div().w(px(140.)).child(Input::new(mcp_name_input)))
                        .child(div().w(px(140.)).child(Input::new(mcp_cmd_input)))
                        .child(div().flex_1().child(Input::new(mcp_args_input)))
                        .child(
                            Button::new("mcp-add-btn")
                                .small()
                                .primary()
                                .label("添加")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.add_stdio_mcp_server(window, cx);
                                })),
                        ),
                ),
        )
}

fn render_skills_tab(
    shell: &VasShellView,
    skill_name_input: &Entity<InputState>,
    skill_desc_input: &Entity<InputState>,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    v_flex()
        .flex_1()
        .gap_3()
        .child(
            v_flex()
                .id("settings-skills-scroll")
                .flex_1()
                .overflow_y_scroll()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .gap_2()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("已发现 Skills 技能 ({})", shell.state.skills.len())),
                )
                .child(
                    Button::new("skills-refresh")
                        .xsmall()
                        .ghost()
                        .label("重新扫描")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_skills(cx);
                        })),
                ),
        )
        .when(shell.state.skills.is_empty(), |el| {
            el.child(
                div()
                    .text_xs()
                    .text_color(muted)
                    .child("未在 ~/.agents/skills、~/.claude/skills 或项目 .agents/skills 中发现技能。"),
            )
        })
        .children(shell.state.skills.iter().map(|s| {
            let sid = s.id.clone();
            let next_enabled = !s.enabled;
            h_flex()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    v_flex()
                        .flex_1()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .child(format!("[{}] {}", s.source, s.name)),
                        )
                        .when_some(s.description.clone(), |d, desc| {
                            d.child(div().text_xs().text_color(muted).child(desc))
                        }),
                )
                .child({
                    let btn = Button::new(SharedString::from(format!("skill-tog-{}", s.id)))
                        .xsmall()
                        .label(if s.enabled { "已启用" } else { "已禁用" });
                    let btn = if s.enabled { btn.primary() } else { btn.ghost() };
                    btn.on_click(cx.listener(move |this, _, _, cx| {
                        this.toggle_skill(sid.clone(), next_enabled, cx);
                    }))
                })
        }))
        )
        // Quick create project skill
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .bg(secondary)
                .gap_2()
                .child(div().text_sm().font_weight(FontWeight::SEMIBOLD).child("快速新建项目 Skill（.agents/skills/<名称>/SKILL.md）"))
                .child(
                    h_flex()
                        .gap_2()
                        .child(div().w(px(180.)).child(Input::new(skill_name_input)))
                        .child(div().flex_1().child(Input::new(skill_desc_input)))
                        .child(
                            Button::new("skill-create-btn")
                                .small()
                                .primary()
                                .label("创建 Skill")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.create_project_skill(window, cx);
                                })),
                        ),
                ),
        )
}

fn render_hooks_tab(
    shell: &VasShellView,
    border: Hsla,
    muted: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let hooks: Vec<(usize, String, String, String, bool)> = shell
        .state
        .settings_snapshot
        .as_ref()
        .and_then(|v| v.get("hooks"))
        .and_then(|h| h.as_array())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(idx, h)| {
                    let event = h.get("event").and_then(|v| v.as_str()).unwrap_or("*").to_string();
                    let prog = h.get("program").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let on_err = h.get("onError").and_then(|v| v.as_str()).unwrap_or("fail-open").to_string();
                    let enabled = h.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                    (idx, event, prog, on_err, enabled)
                })
                .collect()
        })
        .unwrap_or_default();

    v_flex()
        .id("settings-hooks-scroll")
        .flex_1()
        .overflow_y_scroll()
        .p_3()
        .rounded_md()
        .border_1()
        .border_color(border)
        .gap_2()
        .child(
            div()
                .font_weight(FontWeight::SEMIBOLD)
                .child(format!("壳层 Hooks 钩子 ({})", hooks.len())),
        )
        .when(hooks.is_empty(), |el| {
            el.child(
                div()
                    .text_xs()
                    .text_color(muted)
                    .child("当前未配置 Hooks（可在 settings.json 中配置 tool.check / prompt.submit / turn.completed 等事件钩子）。"),
            )
        })
        .children(hooks.into_iter().map(|(idx, event, prog, on_err, enabled)| {
            h_flex()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    v_flex()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .child(format!("{event}  →  {prog}")),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!("失败策略: {on_err}")),
                        ),
                )
                .child({
                    let btn = Button::new(SharedString::from(format!("hook-tog-{idx}")))
                        .xsmall()
                        .label(if enabled { "已启用" } else { "已禁用" });
                    let btn = if enabled { btn.primary() } else { btn.ghost() };
                    btn.on_click(cx.listener(move |this, _, _, cx| {
                        this.toggle_hook(idx, !enabled, cx);
                    }))
                })
        }))
}

fn render_storage_tab(
    shell: &VasShellView,
    vas: crate::theme::VasTheme,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let total_bytes = shell
        .state
        .workspace_stats
        .as_ref()
        .and_then(|v| v.get("totalBytes"))
        .and_then(|n| n.as_u64())
        .unwrap_or(0);
    let total_mb = (total_bytes as f64) / (1024.0 * 1024.0);

    v_flex()
        .id("settings-storage-scroll")
        .flex_1()
        .overflow_y_scroll()
        .gap_4()
        // Storage summary & quick clear
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(vas.border_card)
                .bg(secondary)
                .gap_3()
                .child(
                    h_flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(vas.accent)
                                .child(format!("工作区本地存储统计（总计约 {:.2} MB）", total_mb)),
                        )
                        .child(
                            Button::new("storage-refresh")
                                .xsmall()
                                .ghost()
                                .label("刷新统计")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_storage_and_trash(cx);
                                })),
                        ),
                )
                .child(
                    h_flex()
                        .flex_wrap()
                        .gap_2()
                        .child(
                            Button::new("clear-archives")
                                .small()
                                .ghost()
                                .label("清理全部归档")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.clear_workspace_category("archives", cx);
                                })),
                        )
                        .child(
                            Button::new("clear-checkpoints")
                                .small()
                                .ghost()
                                .label("清理全部快照")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.clear_workspace_category("checkpoints", cx);
                                })),
                        )
                        .child(
                            Button::new("clear-audit")
                                .small()
                                .ghost()
                                .label("清空审计日志")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.clear_workspace_category("auditLog", cx);
                                })),
                        ),
                ),
        )
        // Trash list
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(vas.border_card)
                .bg(secondary)
                .gap_2()
                .child(
                    h_flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(format!("归档回收站 ({})", shell.state.trash_entries.len())),
                        )
                        .when(!shell.state.trash_entries.is_empty(), |el| {
                            el.child(
                                Button::new("trash-purge-all")
                                    .xsmall()
                                    .danger()
                                    .label("清空回收站")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.purge_trash(None, cx);
                                    })),
                            )
                        }),
                )
                .when(shell.state.trash_entries.is_empty(), |el| {
                    el.child(div().text_xs().text_color(muted).child("回收站为空。")) 
                })
                .children(shell.state.trash_entries.iter().map(|entry| {
                    let sid = entry.session_id.clone();
                    let sid2 = entry.session_id.clone();
                    let title = if entry.title.is_empty() {
                        entry.session_id.clone()
                    } else {
                        entry.title.clone()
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
                        .child(
                            div()
                                .text_xs()
                                .text_color(vas.text_0)
                                .child(format!("{title} [{}]", entry.kernel)),
                        )
                        .child(
                            h_flex()
                                .gap_1()
                                .child(
                                    Button::new(SharedString::from(format!("trash-res-{}", entry.session_id)))
                                        .xsmall()
                                        .primary()
                                        .label("恢复")
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.restore_trash(sid.clone(), cx);
                                        })),
                                )
                                .child(
                                    Button::new(SharedString::from(format!("trash-del-{}", entry.session_id)))
                                        .xsmall()
                                        .danger()
                                        .label("彻底删除")
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.purge_trash(Some(sid2.clone()), cx);
                                        })),
                                ),
                        )
                })),
        )
}

#[allow(clippy::too_many_arguments)]
fn render_automation_tab(
    shell: &VasShellView,
    auto_name_input: &Entity<InputState>,
    auto_prompt_input: &Entity<InputState>,
    vas: crate::theme::VasTheme,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    v_flex()
        .id("settings-automation-scroll")
        .flex_1()
        .overflow_y_scroll()
        .gap_3()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("自动化规则（{} 条）", shell.state.automation_rules.len())),
                )
                .child(
                    Button::new("auto-refresh")
                        .xsmall()
                        .ghost()
                        .label("刷新")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_automations(cx);
                        })),
                ),
        )
        // Create rule form
        .child(
            v_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(vas.border_card)
                .bg(secondary)
                .gap_2()
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).child("新建自动化规则（针对当前工作目录）"))
                .child(Input::new(auto_name_input))
                .child(Input::new(auto_prompt_input))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("auto-add-manual")
                                .xsmall()
                                .primary()
                                .label("保存为手动任务")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.create_automation_rule("manual", window, cx);
                                })),
                        )
                        .child(
                            Button::new("auto-add-hourly")
                                .xsmall()
                                .ghost()
                                .label("保存为每小时定时")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.create_automation_rule("hourly", window, cx);
                                })),
                        )
                        .child(
                            Button::new("auto-add-daily")
                                .xsmall()
                                .ghost()
                                .label("保存为每日 09:00")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.create_automation_rule("daily", window, cx);
                                })),
                        ),
                ),
        )
        // Existing rules
        .when(shell.state.automation_rules.is_empty(), |el| {
            el.child(div().text_xs().text_color(muted).child("暂无自动化规则。")) 
        })
        .children(shell.state.automation_rules.iter().map(|rule| {
            let run_id = rule.id.clone();
            let del_id = rule.id.clone();
            let toggle_rule = rule.clone();
            let status_txt = rule.last_status.as_deref().unwrap_or("待运行");
            h_flex()
                .p_3()
                .rounded_md()
                .border_1()
                .border_color(border)
                .bg(secondary)
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(vas.text_0)
                                .child(format!("{} [{}]", rule.name, rule.schedule_text)),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!(
                                    "状态: {} · 目标: {}",
                                    status_txt,
                                    rule.workflow_name
                                        .as_deref()
                                        .or(rule.prompt.as_deref())
                                        .unwrap_or("-")
                                )),
                        ),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child(
                            Button::new(SharedString::from(format!("auto-run-{}", rule.id)))
                                .xsmall()
                                .primary()
                                .label("立即运行")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.run_automation_now(run_id.clone(), cx);
                                })),
                        )
                        .child(
                            Button::new(SharedString::from(format!("auto-tog-{}", rule.id)))
                                .xsmall()
                                .ghost()
                                .label(if rule.enabled { "已启用" } else { "已停用" })
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.toggle_automation_rule(toggle_rule.clone(), cx);
                                })),
                        )
                        .child(
                            Button::new(SharedString::from(format!("auto-del-{}", rule.id)))
                                .xsmall()
                                .danger()
                                .label("删除")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.delete_automation_rule(del_id.clone(), cx);
                                })),
                        ),
                )
        }))
        // Recent history
        .when(!shell.state.automation_history.is_empty(), |el| {
            el.child(
                v_flex()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(border)
                    .bg(vas.bg_code)
                    .gap_1()
                    .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).child("近期执行记录"))
                    .children(shell.state.automation_history.iter().rev().take(12).map(|h| {
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child(format!("[{}] {} {}", h.status, h.rule_name, h.error.as_deref().unwrap_or("")))
                    })),
            )
        })
}

fn render_plugins_tab(
    shell: &VasShellView,
    vas: crate::theme::VasTheme,
    border: Hsla,
    muted: Hsla,
    secondary: Hsla,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    v_flex()
        .id("settings-plugins-scroll")
        .flex_1()
        .overflow_y_scroll()
        .p_3()
        .rounded_md()
        .border_1()
        .border_color(vas.border_card)
        .bg(secondary)
        .gap_3()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(vas.accent)
                        .child(format!("已安装插件 ({})", shell.state.plugins.len())),
                )
                .child(
                    Button::new("plugins-refresh")
                        .xsmall()
                        .ghost()
                        .label("重新扫描")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.refresh_plugins(cx);
                        })),
                ),
        )
        .when(shell.state.plugins.is_empty(), |el| {
            el.child(
                div()
                    .text_xs()
                    .text_color(muted)
                    .child("当前未安装任何静态资源插件（可将包含 vca-plugin.json 的插件目录放入 userData/plugins/ 后刷新）。"),
            )
        })
        .children(shell.state.plugins.iter().map(|p| {
            let pname = p.name.clone();
            let pname_del = p.name.clone();
            let next_enabled = !p.enabled;
            let ver = p.version.as_deref().unwrap_or("0.0.0");
            h_flex()
                .p_2()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .bg(vas.bg_1)
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    v_flex()
                        .flex_1()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(vas.text_0)
                                .child(format!("{} v{ver}", p.name)),
                        )
                        .when_some(p.description.clone(), |d, desc| {
                            d.child(div().text_xs().text_color(muted).child(desc))
                        })
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!(
                                    "Skills {} · MCP {} · 命令 {} · Hooks {}",
                                    p.skill_count, p.mcp_count, p.command_count, p.hook_count
                                )),
                        ),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child({
                            let btn = Button::new(SharedString::from(format!("plugin-tog-{}", p.name)))
                                .xsmall()
                                .label(if p.enabled { "已启用" } else { "已禁用" });
                            let btn = if p.enabled { btn.primary() } else { btn.ghost() };
                            btn.on_click(cx.listener(move |this, _, _, cx| {
                                this.toggle_plugin(pname.clone(), next_enabled, cx);
                            }))
                        })
                        .child(
                            Button::new(SharedString::from(format!("plugin-del-{}", p.name)))
                                .xsmall()
                                .danger()
                                .label("卸载")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.uninstall_plugin(pname_del.clone(), cx);
                                })),
                        ),
                )
        }))
}
