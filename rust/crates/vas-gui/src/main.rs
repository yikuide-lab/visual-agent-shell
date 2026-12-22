//! Visual Agent Shell (VAS) — GPUI native desktop entrypoint.

mod shell;
mod state;
mod theme;
mod views;

use gpui::*;
use gpui_component::Root;
use gpui_component_assets::Assets;

use crate::shell::VasShellView;

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let app = gpui_platform::application().with_assets(Assets);

    app.run(move |cx| {
        gpui_component::init(cx);
        crate::theme::apply_gpui_theme("ocean", None, cx);
        crate::shell::register_keybindings(cx);

        let window_options = WindowOptions {
            window_bounds: Some(WindowBounds::centered(size(px(1280.), px(820.)), cx)),
            ..Default::default()
        };

        cx.spawn(async move |cx| {
            cx.open_window(window_options, |window, cx| {
                let view = cx.new(|cx| VasShellView::new(window, cx));
                cx.new(|cx| Root::new(view, window, cx))
            })
            .expect("Failed to open VAS GPUI window");
        })
        .detach();
    });
}
