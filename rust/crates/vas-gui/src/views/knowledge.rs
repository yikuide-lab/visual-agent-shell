//! Knowledge Base view: scope filtering, retrieval search, document list & inline upsert/delete.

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

pub fn render_knowledge_view(
    shell: &VasShellView,
    kb_search_input: &Entity<InputState>,
    kb_title_input: &Entity<InputState>,
    kb_content_input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let border = vas.border;
    let muted = vas.text_2;
    let secondary = vas.bg_2;
    let current_scope = shell.state.kb_scope.clone();

    v_flex()
        .flex_1()
        .h_full()
        .p_5()
        .gap_4()
        // Header & scope filter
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
                                .child("知识库管理与语义检索（项目库 & 全局库）"),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!(
                                    "当前项目: {} · 已索引文档: {}",
                                    shell.state.workspace_cwd,
                                    shell.state.kb_docs.len()
                                )),
                        ),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child(scope_btn("kb-scope-all", "全部", "all", &current_scope, cx))
                        .child(scope_btn("kb-scope-project", "项目", "project", &current_scope, cx))
                        .child(scope_btn("kb-scope-global", "全局", "global", &current_scope, cx))
                        .child(
                            Button::new("kb-refresh")
                                .small()
                                .ghost()
                                .label("刷新")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_knowledge(cx);
                                })),
                        ),
                ),
        )
        // Search bar
        .child(
            h_flex()
                .gap_2()
                .items_center()
                .child(div().flex_1().child(Input::new(kb_search_input)))
                .child(
                    Button::new("kb-search-btn")
                        .small()
                        .primary()
                        .label("检索")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.search_knowledge(cx);
                        })),
                ),
        )
        // Knowledge stats & tag cluster strip
        .when_some(shell.state.kb_stats.as_ref(), |el, st| {
            el.child(
                v_flex()
                    .p_2()
                    .rounded_md()
                    .border_1()
                    .border_color(vas.border_card)
                    .bg(secondary)
                    .gap_2()
                    .child(
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child(format!(
                                "知识图谱概览 · 总文档 {}（项目 {} · 全局 {}）· 热门标签 {}",
                                st.total_docs,
                                st.project_docs,
                                st.global_docs,
                                st.tags.len()
                            )),
                    )
                    .when(!st.tags.is_empty(), |t_el| {
                        t_el.child(
                            h_flex()
                                .flex_wrap()
                                .gap_1()
                                .children(st.tags.iter().map(|tc| {
                                    let q = tc.tag.clone();
                                    Button::new(SharedString::from(format!("kb-tag-{}", tc.tag)))
                                        .xsmall()
                                        .ghost()
                                        .label(format!("#{} ({})", tc.tag, tc.count))
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            this.search_knowledge_with_query(q.clone(), window, cx);
                                        }))
                                })),
                        )
                    }),
            )
        })
        // Two-column body: Left (docs + search hits), Right (add/upsert doc)
        .child(
            h_flex()
                .flex_1()
                .gap_4()
                // Left column: Search Hits + Document List
                .child(
                    v_flex()
                        .flex_1()
                        .h_full()
                        .gap_3()
                        // Search hits card (when non-empty)
                        .when(!shell.state.kb_hits.is_empty(), |el| {
                            el.child(
                                v_flex()
                                    .max_h(px(220.))
                                    .p_3()
                                    .rounded_md()
                                    .border_1()
                                    .border_color(vas.border_card)
                                    .bg(secondary)
                                    .gap_2()
                                    .child(
                                        div()
                                            .text_sm()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(vas.accent)
                                            .child(format!("检索命中 ({})", shell.state.kb_hits.len())),
                                    )
                                    .child(
                                        v_flex()
                                            .id("kb-hits-scroll")
                                            .flex_1()
                                            .overflow_y_scroll()
                                            .gap_2()
                                            .children(shell.state.kb_hits.iter().map(|hit| {
                                                let title = hit
                                                    .doc_title
                                                    .clone()
                                                    .unwrap_or_else(|| hit.chunk.doc_id.clone());
                                                let excerpt: String =
                                                    hit.chunk.text.chars().take(260).collect();
                                                v_flex()
                                                    .p_2()
                                                    .rounded_sm()
                                                    .border_1()
                                                    .border_color(border)
                                                    .gap_1()
                                                    .child(
                                                        div()
                                                            .text_xs()
                                                            .font_weight(FontWeight::SEMIBOLD)
                                                            .child(format!(
                                                                "[{}] {} (相关度 {:.2})",
                                                                hit.chunk.scope, title, hit.score
                                                            )),
                                                    )
                                                    .child(
                                                        div()
                                                            .text_xs()
                                                            .text_color(muted)
                                                            .child(excerpt),
                                                    )
                                            })),
                                    ),
                            )
                        })
                        // Documents list card
                        .child(
                            v_flex()
                                .flex_1()
                                .p_3()
                                .rounded_md()
                                .border_1()
                                .border_color(border)
                                .gap_2()
                                .child(
                                    div()
                                        .text_sm()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .child(format!("知识文档 ({})", shell.state.kb_docs.len())),
                                )
                                .child(
                                    v_flex()
                                        .id("kb-docs-scroll")
                                        .flex_1()
                                        .overflow_y_scroll()
                                        .gap_2()
                                        .when(shell.state.kb_docs.is_empty(), |e| {
                                            e.child(
                                                div()
                                                    .text_xs()
                                                    .text_color(muted)
                                                    .child("当前作用域下暂无知识文档，可在右侧直接写入。"),
                                            )
                                        })
                                        .children(shell.state.kb_docs.iter().map(|doc| {
                                            let doc_id = doc.id.clone();
                                            let doc_scope = doc.scope.clone();
                                            let scope_tag = if doc.scope == "global" {
                                                "全局"
                                            } else {
                                                "项目"
                                            };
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
                                                        .gap_1()
                                                        .child(
                                                            div()
                                                                .text_sm()
                                                                .font_weight(FontWeight::MEDIUM)
                                                                .child(format!(
                                                                    "[{scope_tag}] {}",
                                                                    doc.title
                                                                )),
                                                        )
                                                        .when_some(
                                                            doc.summary.clone(),
                                                            |d, sum| {
                                                                let short: String =
                                                                    sum.chars().take(160).collect();
                                                                d.child(
                                                                    div()
                                                                        .text_xs()
                                                                        .text_color(muted)
                                                                        .child(short),
                                                                )
                                                            },
                                                        ),
                                                )
                                                .child(
                                                    Button::new(SharedString::from(format!(
                                                        "kb-del-{}",
                                                        doc.id
                                                    )))
                                                    .xsmall()
                                                    .ghost()
                                                    .label("删除")
                                                    .on_click(cx.listener(
                                                        move |this, _, _, cx| {
                                                            this.delete_knowledge_doc(
                                                                doc_scope.clone(),
                                                                doc_id.clone(),
                                                                cx,
                                                            );
                                                        },
                                                    )),
                                                )
                                        })),
                                ),
                        ),
                )
                // Right column: Add / Upsert document form
                .child(
                    v_flex()
                        .w(px(340.))
                        .h_full()
                        .p_3()
                        .rounded_md()
                        .border_1()
                        .border_color(border)
                        .bg(secondary)
                        .gap_2()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child("写入知识条目"),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child("写入后会自动按段落切分并建立索引，可即时被检索与智能体引用。"),
                        )
                        .child(Input::new(kb_title_input))
                        .child(div().flex_1().child(Input::new(kb_content_input)))
                        .child(
                            h_flex()
                                .gap_2()
                                .child(
                                    Button::new("kb-save-project")
                                        .small()
                                        .primary()
                                        .label("写入项目库")
                                        .on_click(cx.listener(|this, _, window, cx| {
                                            this.upsert_knowledge_doc("project", window, cx);
                                        })),
                                )
                                .child(
                                    Button::new("kb-save-global")
                                        .small()
                                        .ghost()
                                        .label("写入全局库")
                                        .on_click(cx.listener(|this, _, window, cx| {
                                            this.upsert_knowledge_doc("global", window, cx);
                                        })),
                                ),
                        ),
                ),
        )
}

fn scope_btn(
    id: &'static str,
    label: &'static str,
    target_scope: &'static str,
    current_scope: &str,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let btn = Button::new(id).xsmall().label(label);
    let btn = if current_scope == target_scope {
        btn.primary()
    } else {
        btn.ghost()
    };
    btn.on_click(cx.listener(move |this, _, _, cx| {
        this.state.kb_scope = target_scope.to_string();
        this.refresh_knowledge(cx);
    }))
}
