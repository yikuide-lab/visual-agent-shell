use gpui::*;
use gpui_component::{ActiveTheme, v_flex};

use crate::shell::VasShellView;
use crate::state::NavPage;

pub fn render_placeholder_view(page: NavPage, cx: &mut Context<VasShellView>) -> impl IntoElement {
    let theme = cx.theme();
    let muted = theme.muted_foreground;
    let border = theme.border;

    let (title, summary) = match page {
        NavPage::Workflow => (
            "工作流工作室",
            "项目/全局 YAML 库、运行态拓扑与门禁审批、AWF 市场、routeBindings 路由矩阵、协作 Loop 与 gpui-wry 画布。",
        ),
        NavPage::Study => (
            "研读工作区",
            "左侧原生目录/书签 + 右侧原生伴随问答 + 中央 gpui-wry PDF 渲染/框选标注/KaTeX/真 PDF 导出。",
        ),
        NavPage::Knowledge => (
            "知识库与学习引擎",
            "项目/全局/团队 KB、混合检索、知识包 AWF 发布、本地 Embedding 下载探针与学习 Job 队列。",
        ),
        NavPage::Cockpit => (
            "全局驾驶舱",
            "6 Tab 监控（系统/内核 3s 实时指标图表、bd 多项目任务巡检、时间大师用量账本、自动化定时任务）。",
        ),
        _ => ("", "当前页面已就绪。"),
    };

    v_flex()
        .flex_1()
        .h_full()
        .p_6()
        .gap_3()
        .child(
            div()
                .text_lg()
                .font_weight(FontWeight::SEMIBOLD)
                .child(if title.is_empty() { page.label().to_string() } else { format!("{} — {title}", page.label()) }),
        )
        .child(
            div()
                .p_4()
                .rounded_md()
                .border_1()
                .border_color(border)
                .text_sm()
                .text_color(muted)
                .child(summary),
        )
}
