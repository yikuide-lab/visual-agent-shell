//! Study Workspace view: project PDF/MD/TXT browser, preview, persistent study notes,
//! Knowledge Base ingestion & companion Q&A launch.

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

pub fn render_study_view(
    shell: &VasShellView,
    study_note_input: &Entity<InputState>,
    study_translate_input: &Entity<InputState>,
    study_bookmark_input: &Entity<InputState>,
    cx: &mut Context<VasShellView>,
) -> impl IntoElement {
    let vas = crate::theme::vas_theme_by_id(&shell.state.theme_id);
    let muted = vas.text_2;
    let secondary = vas.bg_2;

    let active_rel = shell.state.active_study_rel.clone();

    v_flex()
        .flex_1()
        .h_full()
        .p_5()
        .gap_4()
        // Header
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
                                .child("研读工作台（文档浏览 · 持久化笔记 · 伴随问答）"),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(muted)
                                .child(format!(
                                    "当前项目: {} · 文档数: {} · 已保存研读状态条目: {}",
                                    shell.state.workspace_cwd,
                                    shell.state.study_files.len(),
                                    shell.state.study_saved_keys
                                )),
                        ),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("study-refresh")
                                .small()
                                .ghost()
                                .label("刷新文档")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_study_files(cx);
                                })),
                        )
                        .when_some(active_rel.clone(), |el, rel| {
                            let has_text = !shell.state.active_study_preview.trim().is_empty();
                            el.when(has_text, |el| {
                                el.child(
                                    Button::new("study-save-kb")
                                        .small()
                                        .ghost()
                                        .label("收入知识库")
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.save_study_to_knowledge(cx);
                                        })),
                                )
                            })
                            .child(
                                Button::new("study-ask-companion")
                                    .small()
                                    .primary()
                                    .label("发起伴随研读问答")
                                    .on_click(cx.listener(move |this, _, window, cx| {
                                        this.launch_study_companion_chat(rel.clone(), window, cx);
                                    })),
                            )
                        }),
                ),
        )
        // Body: Left document list, Right preview + persistent note editor
        .child(
            h_flex()
                .flex_1()
                .gap_4()
                .child(
                    v_flex()
                        .w(px(280.))
                        .h_full()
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
                                .child(format!("可研读文档 ({})", shell.state.study_files.len())),
                        )
                        .child(
                            v_flex()
                                .id("study-files-scroll")
                                .flex_1()
                                .overflow_y_scroll()
                                .gap_1()
                                .when(shell.state.study_files.is_empty(), |e| {
                                    e.child(
                                        div()
                                            .text_xs()
                                            .text_color(muted)
                                            .child("项目目录下未扫描到 .pdf / .md / .txt 文档。"),
                                    )
                                })
                                .children(shell.state.study_files.iter().map(|f| {
                                    let rel = f.rel_path.clone();
                                    let ext = f.ext.clone();
                                    let active = active_rel.as_deref() == Some(&f.rel_path);
                                    let btn = Button::new(SharedString::from(format!(
                                        "study-file-{}",
                                        f.rel_path
                                    )))
                                    .xsmall()
                                    .label(format!("[{}] {}", f.ext.to_uppercase(), f.rel_path));
                                    let btn = if active { btn.primary() } else { btn.ghost() };
                                    btn.on_click(cx.listener(move |this, _, window, cx| {
                                        this.open_study_file(rel.clone(), ext.clone(), window, cx);
                                    }))
                                })),
                        ),
                )
                .child(
                    v_flex()
                        .flex_1()
                        .h_full()
                        .p_3()
                        .rounded_md()
                        .border_1()
                        .border_color(vas.border_card)
                        .bg(secondary)
                        .gap_3()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(vas.accent)
                                .child(
                                    active_rel
                                        .clone()
                                        .unwrap_or_else(|| "选择左侧文档开始研读".to_string()),
                                ),
                        )
                        .child(
                            v_flex()
                                .id("study-preview-scroll")
                                .flex_1()
                                .p_3()
                                .rounded_sm()
                                .border_1()
                                .border_color(vas.border)
                                .bg(vas.bg_code)
                                .overflow_y_scroll()
                                .child(div().text_xs().text_color(vas.text_1).child(
                                    if shell.state.active_study_preview.is_empty() {
                                        "点击左侧 Markdown / 文本文件可即时阅读；选中后可记录持久化研读笔记、一键收入知识库，或点击右上角「发起伴随研读问答」。"
                                            .to_string()
                                    } else {
                                        shell.state.active_study_preview.clone()
                                    },
                                )),
                        )
                        .when(active_rel.is_some(), |el| {
                            el.child(
                                v_flex()
                                    .gap_3()
                                    .pt_2()
                                    .border_t_1()
                                    .border_color(vas.border)
                                    // Bookmarks strip
                                    .child(
                                        v_flex()
                                            .gap_1()
                                            .child(
                                                h_flex()
                                                    .gap_2()
                                                    .items_center()
                                                    .child(
                                                        div()
                                                            .text_xs()
                                                            .font_weight(FontWeight::SEMIBOLD)
                                                            .text_color(vas.text_0)
                                                            .child(format!("页码/章节书签 ({})", shell.state.study_bookmarks.len())),
                                                    )
                                                    .child(div().flex_1().child(Input::new(study_bookmark_input)))
                                                    .child(
                                                        Button::new("study-add-bm")
                                                            .xsmall()
                                                            .ghost()
                                                            .label("+ 添加书签")
                                                            .on_click(cx.listener(|this, _, window, cx| {
                                                                this.add_study_bookmark(window, cx);
                                                            })),
                                                    ),
                                            )
                                            .when(!shell.state.study_bookmarks.is_empty(), |b_el| {
                                                b_el.child(
                                                    h_flex()
                                                        .flex_wrap()
                                                        .gap_1()
                                                        .children(shell.state.study_bookmarks.iter().map(|bm| {
                                                            let bid = bm.id.clone();
                                                            let tag = if bm.location.is_empty() {
                                                                bm.label.clone()
                                                            } else {
                                                                format!("[{}] {}", bm.location, bm.label)
                                                            };
                                                            Button::new(SharedString::from(format!("study-bm-del-{}", bm.id)))
                                                                .xsmall()
                                                                .ghost()
                                                                .label(format!("{tag} ×"))
                                                                .on_click(cx.listener(move |this, _, _, cx| {
                                                                    this.remove_study_bookmark(bid.clone(), cx);
                                                                }))
                                                        })),
                                                )
                                            }),
                                    )
                                    // Inline passage translate
                                    .child(
                                        v_flex()
                                            .gap_1()
                                            .child(
                                                h_flex()
                                                    .gap_2()
                                                    .items_center()
                                                    .child(div().flex_1().child(Input::new(study_translate_input)))
                                                    .child(
                                                        Button::new("study-tr-zh")
                                                            .xsmall()
                                                            .ghost()
                                                            .label(if shell.state.study_translating { "翻译中..." } else { "译为中文" })
                                                            .on_click(cx.listener(|this, _, _, cx| {
                                                                this.translate_study_snippet("简体中文".to_string(), cx);
                                                            })),
                                                    )
                                                    .child(
                                                        Button::new("study-tr-en")
                                                            .xsmall()
                                                            .ghost()
                                                            .label("译为英文")
                                                            .on_click(cx.listener(|this, _, _, cx| {
                                                                this.translate_study_snippet("English".to_string(), cx);
                                                            })),
                                                    ),
                                            )
                                            .when(!shell.state.study_translation.is_empty(), |t_el| {
                                                t_el.child(
                                                    div()
                                                        .p_2()
                                                        .rounded_sm()
                                                        .border_1()
                                                        .border_color(vas.border_card)
                                                        .bg(vas.bg_1)
                                                        .text_xs()
                                                        .text_color(vas.text_1)
                                                        .child(shell.state.study_translation.clone()),
                                                )
                                            }),
                                    )
                                    // Persistent note editor
                                    .child(
                                        v_flex()
                                            .gap_1()
                                            .child(
                                                h_flex()
                                                    .items_center()
                                                    .justify_between()
                                                    .child(
                                                        div()
                                                            .text_xs()
                                                            .font_weight(FontWeight::SEMIBOLD)
                                                            .text_color(vas.text_0)
                                                            .child("文档研读笔记（持久化至 study-state.json）"),
                                                    )
                                                    .child(
                                                        Button::new("study-save-note")
                                                            .xsmall()
                                                            .primary()
                                                            .label("保存笔记")
                                                            .on_click(cx.listener(|this, _, _, cx| {
                                                                this.save_study_note(cx);
                                                            })),
                                                    ),
                                            )
                                            .child(Input::new(study_note_input)),
                                    ),
                            )
                        }),
                ),
        )
}
