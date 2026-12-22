//! Visual Agent Shell (VAS) native GPUI theme palette & gpui-component bridge.
//!
//! Faithfully mirrors `src/renderer/styles/tokens.css` and
//! `src/renderer/components/ThemePanel.tsx` (6 built-in themes:
//! ocean / breeze / forest / sunset / rose / midnight), persisted via `ui.theme`.
//!
//! Also synchronizes `gpui_component::Theme` into `ThemeMode::Dark` and overrides
//! its `ThemeColor` + `ThemeTokens` so built-in `Button`, `Input`, `Scrollbar`,
//! and focus rings render high-contrast light text on dark VAS surfaces.

use gpui::{App, Hsla, Window, rgb};
use gpui_component::{Theme, ThemeMode, ThemeTokens};

#[derive(Debug, Clone, Copy)]
pub struct VasTheme {
    #[allow(dead_code)]
    pub id: &'static str,
    pub label: &'static str,
    /// Chrome / nav rail / sidebar base (`--bg-0`)
    pub bg_0: Hsla,
    /// Primary content surface (`--bg-1`)
    pub bg_1: Hsla,
    /// Elevated card / panel surface (`--bg-2`)
    pub bg_2: Hsla,
    /// Hover / active surface (`--bg-3`)
    pub bg_3: Hsla,
    /// Code block & terminal surface (`--bg-code`)
    pub bg_code: Hsla,
    /// Standard divider border (`--border`)
    pub border: Hsla,
    /// Card border (`--border-card`)
    pub border_card: Hsla,
    /// Primary text (`--text-0`)
    pub text_0: Hsla,
    /// Secondary text (`--text-1`)
    pub text_1: Hsla,
    /// Muted text (`--text-2`)
    pub text_2: Hsla,
    /// Theme accent (`--accent`)
    pub accent: Hsla,
    /// Theme accent hover (`--accent-hover`)
    pub accent_hover: Hsla,
    /// Subtle accent wash (`--accent-soft`)
    pub accent_soft: Hsla,
    /// Contrast ink on solid accent (`--accent-ink`)
    pub accent_ink: Hsla,
    /// Semantic status colors & soft washes
    pub green: Hsla,
    pub green_soft: Hsla,
    pub amber: Hsla,
    pub amber_soft: Hsla,
    pub red: Hsla,
    pub red_soft: Hsla,
}

pub const ALL_THEME_IDS: &'static [&'static str] = &[
    "ocean",
    "breeze",
    "forest",
    "sunset",
    "rose",
    "midnight",
];

fn hex(v: u32) -> Hsla {
    rgb(v).into()
}

fn with_alpha(c: Hsla, a: f32) -> Hsla {
    Hsla { a, ..c }
}

fn default_dark_surfaces(
    id: &'static str,
    label: &'static str,
    accent: u32,
    accent_hover: u32,
    accent_ink: u32,
) -> VasTheme {
    let accent_hsla = hex(accent);
    let green = hex(0x3dcf8f);
    let amber = hex(0xe8b15a);
    let red = hex(0xef6b6b);
    VasTheme {
        id,
        label,
        bg_0: hex(0x06080b),
        bg_1: hex(0x151b22),
        bg_2: hex(0x1b222b),
        bg_3: hex(0x212934),
        bg_code: hex(0x0b0e14),
        border: hex(0x2b3541),
        border_card: hex(0x36414f),
        text_0: hex(0xe8eef5),
        text_1: hex(0xa3afbe),
        text_2: hex(0x8794a5),
        accent: accent_hsla,
        accent_hover: hex(accent_hover),
        accent_soft: with_alpha(accent_hsla, 0.14),
        accent_ink: hex(accent_ink),
        green,
        green_soft: with_alpha(green, 0.14),
        amber,
        amber_soft: with_alpha(amber, 0.15),
        red,
        red_soft: with_alpha(red, 0.15),
    }
}

pub fn vas_theme_by_id(id: &str) -> VasTheme {
    match id {
        "breeze" => {
            let accent = hex(0x6ea89c);
            let green = hex(0x3dcf8f);
            let amber = hex(0xe8b15a);
            let red = hex(0xef6b6b);
            VasTheme {
                id: "breeze",
                label: "清新",
                bg_0: hex(0x0a0f14),
                bg_1: hex(0x18202a),
                bg_2: hex(0x1e2733),
                bg_3: hex(0x252f3c),
                bg_code: hex(0x0b0e14),
                border: hex(0x2c3848),
                border_card: hex(0x3a4759),
                text_0: hex(0xe4ecf2),
                text_1: hex(0xa3b1c1),
                text_2: hex(0x8597af),
                accent,
                accent_hover: hex(0x5f978c),
                accent_soft: with_alpha(accent, 0.14),
                accent_ink: hex(0x0a1814),
                green,
                green_soft: with_alpha(green, 0.14),
                amber,
                amber_soft: with_alpha(amber, 0.15),
                red,
                red_soft: with_alpha(red, 0.15),
            }
        }
        "forest" => default_dark_surfaces("forest", "森林", 0x45d18a, 0x35c07a, 0x06201c),
        "sunset" => default_dark_surfaces("sunset", "日落", 0xf0a05a, 0xe08f48, 0x0b1220),
        "rose" => default_dark_surfaces("rose", "玫瑰", 0xe87aa8, 0xd96898, 0x0b1220),
        "midnight" => default_dark_surfaces("midnight", "午夜", 0x7aa2f7, 0x6894ef, 0x0b1220),
        _ => default_dark_surfaces("ocean", "港湾（默认）", 0x3ecfc4, 0x2fbfb4, 0x06201c),
    }
}

/// Switches `gpui-component`'s global `Theme` to `ThemeMode::Dark` and applies
/// the selected VAS palette to all widget tokens (`Button`, `Input`, `Sidebar`, etc.).
pub fn apply_gpui_theme(theme_id: &str, window: Option<&mut Window>, cx: &mut App) {
    let vas = vas_theme_by_id(theme_id);

    // 1. Ensure gpui-component switches out of its default Light mode into Dark mode.
    Theme::change(ThemeMode::Dark, None, cx);

    // 2. Override gpui-component ThemeColor tokens with the active VAS palette.
    let theme = Theme::global_mut(cx);
    let c = &mut theme.colors;

    c.background = vas.bg_1;
    c.foreground = vas.text_0;
    c.border = vas.border;
    c.input = vas.border_card;
    c.caret = vas.accent;
    c.ring = vas.accent;
    c.selection = with_alpha(vas.accent, 0.28);

    // Primary actions (solid accent pill with high-contrast dark ink)
    c.primary = vas.accent;
    c.primary_hover = vas.accent_hover;
    c.primary_active = vas.accent_hover;
    c.primary_foreground = vas.accent_ink;
    c.button_primary = vas.accent;
    c.button_primary_hover = vas.accent_hover;
    c.button_primary_active = vas.accent_hover;
    c.button_primary_foreground = vas.accent_ink;

    // Default / Secondary / Ghost hover surfaces (light text on dark surfaces)
    c.button = vas.bg_2;
    c.button_hover = vas.bg_3;
    c.button_active = vas.bg_3;
    c.button_foreground = vas.text_0;

    c.secondary = vas.bg_2;
    c.secondary_hover = vas.bg_3;
    c.secondary_active = vas.bg_3;
    c.secondary_foreground = vas.text_0;
    c.button_secondary = vas.bg_2;
    c.button_secondary_hover = vas.bg_3;
    c.button_secondary_active = vas.bg_3;
    c.button_secondary_foreground = vas.text_0;

    // Ghost hover / list hover accent
    c.accent = vas.bg_3;
    c.accent_foreground = vas.text_0;

    // Muted surfaces & placeholder text
    c.muted = vas.bg_2;
    c.muted_foreground = vas.text_2;
    c.popover = vas.bg_2;
    c.popover_foreground = vas.text_0;

    // Sidebar / chrome / bars
    c.sidebar = vas.bg_0;
    c.sidebar_foreground = vas.text_0;
    c.sidebar_border = vas.border;
    c.sidebar_accent = vas.bg_3;
    c.sidebar_accent_foreground = vas.text_0;
    c.sidebar_primary = vas.accent;
    c.sidebar_primary_foreground = vas.accent_ink;

    c.title_bar = vas.bg_0;
    c.title_bar_border = vas.border;
    c.status_bar = vas.bg_0;
    c.status_bar_border = vas.border;

    // Lists, tabs, cards, links
    c.list = vas.bg_1;
    c.list_hover = vas.bg_3;
    c.list_active = vas.bg_3;
    c.list_active_border = vas.accent;
    c.list_even = vas.bg_2;
    c.list_head = vas.bg_2;

    c.tab_bar = vas.bg_0;
    c.tab = vas.bg_0;
    c.tab_foreground = vas.text_1;
    c.tab_active = vas.bg_2;
    c.tab_active_foreground = vas.text_0;

    c.group_box = vas.bg_2;
    c.group_box_foreground = vas.text_0;

    c.link = vas.accent;
    c.link_hover = vas.accent_hover;
    c.link_active = vas.accent_hover;

    // Semantic statuses
    c.danger = vas.red;
    c.danger_hover = vas.red;
    c.danger_active = vas.red;
    c.danger_foreground = vas.text_0;
    c.button_danger = vas.red;
    c.button_danger_hover = vas.red;
    c.button_danger_active = vas.red;
    c.button_danger_foreground = vas.text_0;

    c.success = vas.green;
    c.success_hover = vas.green;
    c.success_active = vas.green;
    c.success_foreground = vas.accent_ink;
    c.button_success = vas.green;
    c.button_success_hover = vas.green;
    c.button_success_active = vas.green;
    c.button_success_foreground = vas.accent_ink;

    c.warning = vas.amber;
    c.warning_hover = vas.amber;
    c.warning_active = vas.amber;
    c.warning_foreground = vas.accent_ink;
    c.button_warning = vas.amber;
    c.button_warning_hover = vas.amber;
    c.button_warning_active = vas.amber;
    c.button_warning_foreground = vas.accent_ink;

    // Scrollbar
    c.scrollbar = vas.bg_0;
    c.scrollbar_thumb = vas.border_card;
    c.scrollbar_thumb_hover = vas.text_2;

    // 3. Recompute derived ThemeTokens so all token-based widgets stay in sync.
    theme.tokens = ThemeTokens::from(&theme.colors);

    // 4. Refresh window immediately if provided.
    if let Some(window) = window {
        window.refresh();
    }
}
