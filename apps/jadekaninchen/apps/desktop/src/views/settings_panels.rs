//! General, desktop and runtime tab panels for the settings view.

use super::settings::line;
use crate::actions;
use crate::i18n::Locale;
use crate::logic::settings::{self as settings_logic, SettingsField, SettingsFieldError};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, row, text, Color, Cursor, El, Tx, TxHandler};

fn key_token(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let keep = ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.');
        out.push(if keep { ch } else { '-' });
    }
    if out.is_empty() {
        out.push_str("item");
    }
    out
}

fn error_for(s: &State, errors: &[SettingsFieldError], field: SettingsField) -> Option<String> {
    if !s.settings.show_errors {
        return None;
    }
    errors
        .iter()
        .find(|entry| entry.field == field)
        .map(|entry| s.t(entry.message_key))
}

fn panel_errors(s: &State) -> Vec<SettingsFieldError> {
    if s.settings.show_errors {
        settings_logic::settings_errors(&s.settings.to_draft())
    } else {
        Vec::new()
    }
}

// Immediate-mode view helper passes each primitive directly; a parameter struct would churn every call site.
#[allow(clippy::too_many_arguments)]
fn input_field(
    p: &Palette,
    key: &str,
    label: &str,
    placeholder: &str,
    edit: &rune::TextEdit,
    access: impl for<'a> Fn(&'a mut State) -> &'a mut rune::TextEdit + 'static,
    hint: Option<&str>,
    error: Option<&str>,
) -> El {
    let input = ui::text_input_control(p, key, edit, access, placeholder, false, ());
    ui::field(p, label, hint, error, input)
}

pub(super) fn general_panel(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let errors = panel_errors(s);

    let tz_label = s.t("timezone");
    let tz_hint = s.t("timezoneHint");
    let tz_error = error_for(s, &errors, SettingsField::Timezone);
    let tz_input = ui::text_input_control(
        p,
        "settings-timezone",
        &s.settings.timezone,
        |s: &mut State| &mut s.settings.timezone,
        settings_logic::TIMEZONE_PRESETS[0],
        false,
        (),
    )
    .label(tz_label.clone());
    let tz_field = ui::field(
        p,
        &tz_label,
        Some(tz_hint.as_str()),
        tz_error.as_deref(),
        tz_input,
    )
    .key("settings-timezone-input-field");
    let current_tz = s.settings.timezone.text.trim().to_string();
    let mut presets = row()
        .key("settings-timezone-presets")
        .w_full()
        .gap(6.0)
        .flex_wrap();
    for preset in settings_logic::TIMEZONE_PRESETS {
        let variant = if current_tz == preset {
            ButtonVariant::Primary
        } else {
            ButtonVariant::Secondary
        };
        let preset_key = format!("settings-timezone-preset-{}", key_token(preset));
        let preset_owned = preset.to_string();
        presets = presets.child(ui::button(
            p,
            &preset_key,
            preset,
            variant,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                s.settings.timezone.replace_text(preset_owned.clone());
                s.settings.notice.clear();
            },
        ));
    }
    let timezone_block = col()
        .key("settings-timezone-field")
        .w_full()
        .gap(SPACE_2)
        .child(tz_field)
        .child(presets);

    let language_label = s.t("language");
    let language_hint = s.t("settingsLanguageHint");
    let locale_options: Vec<(&'static str, &'static str)> =
        Locale::ALL.iter().map(|l| (l.code(), l.label())).collect();
    let current_locale = Locale::normalize(Some(s.settings.language.as_str())).unwrap_or(s.locale);
    let language_select = ui::select_field(
        p,
        "settings-language",
        current_locale.label(),
        s.settings_language_open,
        &locale_options,
        |s: &mut State, _tx: &mut Tx| s.settings_language_open = !s.settings_language_open,
        |s: &mut State, _tx: &mut Tx, id: &str| {
            s.settings.language = id.to_string();
            s.settings.notice.clear();
        },
        |s: &mut State, _tx: &mut Tx| s.settings_language_open = false,
        overlays,
    );
    let language_field = ui::field(
        p,
        &language_label,
        Some(language_hint.as_str()),
        None,
        language_select,
    )
    .key("settings-language-field");

    let default_preset_label = s.t("defaultAcpPreset");
    let default_preset_hint = s.t("settingsDefaultAcpHint");
    let preset_options: Vec<(String, String)> = s
        .presets
        .iter()
        .map(|preset| {
            (
                preset.id.clone(),
                format!("{} ({})", preset.name, preset.id),
            )
        })
        .collect();
    let current_preset_label = s
        .presets
        .iter()
        .find(|preset| preset.id == s.settings.default_preset_id)
        .map(|preset| format!("{} ({})", preset.name, preset.id))
        .unwrap_or_else(|| {
            if s.settings.default_preset_id.trim().is_empty() {
                "opencode-acp".to_string()
            } else {
                s.settings.default_preset_id.clone()
            }
        });
    let default_preset_control = if preset_options.is_empty() {
        text(s.t("onboardingNoPresets"))
            .key("settings-default-preset-empty")
            .font(theme::small())
            .color(p.text_secondary)
            .wrap()
    } else {
        ui::select_field(
            p,
            "settings-default-preset",
            &current_preset_label,
            s.settings_default_preset_open,
            &preset_options,
            |s: &mut State, _tx: &mut Tx| {
                s.settings_default_preset_open = !s.settings_default_preset_open;
            },
            |s: &mut State, _tx: &mut Tx, id: &str| {
                s.settings.default_preset_id = id.to_string();
                s.settings.notice.clear();
                s.settings_default_preset_open = false;
            },
            |s: &mut State, _tx: &mut Tx| s.settings_default_preset_open = false,
            overlays,
        )
    };
    let default_preset_field = ui::field(
        p,
        &default_preset_label,
        Some(default_preset_hint.as_str()),
        None,
        default_preset_control,
    )
    .key("settings-default-preset-field");

    let api_label = s.t("defaultApiBase");
    let api_hint = s.t("settingsApiBaseHint");
    let api_error = error_for(s, &errors, SettingsField::DefaultApiBase);
    let api_field = input_field(
        p,
        "settings-default-api-base",
        &api_label,
        "https://api.mondchat.com",
        &s.settings.default_api_base,
        |s: &mut State| &mut s.settings.default_api_base,
        Some(api_hint.as_str()),
        api_error.as_deref(),
    )
    .key("settings-api-base-field");

    let ws_label = s.t("workspaceRoot");
    let ws_hint = s.t("workspaceRootHint");
    let ws_placeholder = s.t("onboardingWorkspaceDefault");
    let ws_input = ui::text_input_control(
        p,
        "settings-workspace",
        &s.settings.workspace_root,
        |s: &mut State| &mut s.settings.workspace_root,
        &ws_placeholder,
        false,
        (),
    )
    .label(ws_label.clone());
    let pick_button = ui::button(
        p,
        "settings-workspace-pick",
        &s.t("workspacePickBtn"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        true,
        |s: &mut State, tx: &mut Tx| {
            actions::pick_workspace_folder(s, tx, actions::WorkspaceTarget::Settings);
        },
    );
    let can_clear = !s.settings.workspace_root.text.trim().is_empty();
    let clear_button = ui::button(
        p,
        "settings-workspace-clear",
        &s.t("workspaceClearBtn"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        can_clear,
        |s: &mut State, _tx: &mut Tx| {
            s.settings.workspace_root.replace_text("");
            s.settings.notice.clear();
        },
    );
    let ws_row = row()
        .key("settings-workspace-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(
            row()
                .key("settings-workspace-input-wrap")
                .grow(1.0)
                .min_w(0.0)
                .child(ws_input),
        )
        .child(pick_button)
        .child(clear_button);
    let ws_field = ui::field(p, &ws_label, Some(ws_hint.as_str()), None, ws_row)
        .key("settings-workspace-field");

    ui::card(
        p,
        "settings-general-card",
        None,
        None,
        None,
        vec![
            timezone_block,
            language_field,
            default_preset_field,
            api_field,
            ws_field,
        ],
    )
}

pub(super) fn desktop_panel(s: &State, p: &Palette) -> El {
    let mut panel = col().key("settings-panel-desktop").w_full().gap(SPACE_4);

    if s.settings.auto_launch_supported {
        let auto_launch_hint = s.t("autoLaunchHint");
        let mut children: Vec<El> = vec![ui::switch_setting_row(
            p,
            "settings-auto-launch",
            &s.t("autoLaunchLabel"),
            Some(auto_launch_hint.as_str()),
            s.settings.auto_launch,
            !s.settings.auto_launch_busy,
            |s: &mut State, _tx: &mut Tx| {
                let next = !s.settings.auto_launch;
                actions::set_auto_launch(s, next);
            },
        )];
        if s.settings.auto_launch_busy {
            children.push(
                row()
                    .key("settings-auto-launch-busy")
                    .role("status")
                    .gap(SPACE_2)
                    .center_y()
                    .child(ui::spinner(p, 14.0))
                    .child(
                        text(s.t("busy"))
                            .font(theme::small())
                            .color(p.text_secondary),
                    ),
            );
        }
        if !s.settings.auto_launch_notice.is_empty() {
            children.push(line(
                "settings-auto-launch-notice",
                s.settings.auto_launch_notice.clone(),
                "status",
                p.success,
            ));
        }
        if !s.settings.desktop_error.is_empty() {
            children.push(line(
                "settings-desktop-error",
                s.settings.desktop_error.clone(),
                "alert",
                p.danger,
            ));
        }
        panel = panel.child(ui::card(
            p,
            "settings-auto-launch-card",
            None,
            None,
            None,
            children,
        ));
    }

    let version = if !s.app_version.is_empty() {
        s.app_version.clone()
    } else {
        s.runtime_info
            .as_ref()
            .map(|info| info.version.clone())
            .unwrap_or_default()
    };
    let version_text = if version.is_empty() {
        "—".to_string()
    } else {
        format!("v{version}")
    };
    let version_label = s.t("appVersionLabel");
    let version_intro = s.tf("appVersionText", &[("label", &version_label)]);
    let mut app_children: Vec<El> = vec![row()
        .key("settings-app-version")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(text(version_intro).font(theme::body()).color(p.text))
        .child(
            text(version_text)
                .key("settings-app-version-value")
                .font(theme::mono())
                .color(p.text_secondary),
        )];

    if let Some(result) = &s.settings.update_result {
        match result.status.as_str() {
            "up-to-date" => {
                let message = s.tf("updateUpToDate", &[("version", &result.current_version)]);
                app_children.push(line("settings-update-result", message, "status", p.success));
            }
            "available" => {
                let message = s.tf(
                    "updateAvailable",
                    &[
                        ("latest", &result.latest_version),
                        ("current", &result.current_version),
                    ],
                );
                app_children.push(line(
                    "settings-update-result",
                    message,
                    "status",
                    p.accent_text,
                ));
            }
            "error" => {
                let detail = result.message.clone().unwrap_or_default();
                let message = s.tf("updateError", &[("message", &detail)]);
                app_children.push(line("settings-update-result", message, "alert", p.danger));
            }
            _ => {}
        }
    }

    let mut update_actions = row()
        .key("settings-update-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap();
    if let Some(result) = &s.settings.update_result {
        if result.status == "available" {
            if let Some(url) = result
                .download_url
                .as_deref()
                .filter(|url| !url.trim().is_empty())
            {
                let url_owned = url.to_string();
                update_actions = update_actions.child(ui::button_with_icon(
                    p,
                    "settings-update-download",
                    "download",
                    &s.t("updateDownload"),
                    ButtonVariant::Primary,
                    ButtonSize::Sm,
                    true,
                    move |s: &mut State, tx: &mut Tx| {
                        actions::open_external_url(s, tx, &url_owned);
                    },
                ));
            }
        }
    }
    let check_label = if s.settings.checking_update {
        s.t("checkingUpdates")
    } else {
        s.t("checkUpdatesBtn")
    };
    update_actions = update_actions.child(ui::button(
        p,
        "settings-check-updates",
        &check_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !s.settings.checking_update,
        |s: &mut State, _tx: &mut Tx| actions::check_updates_now(s),
    ));
    app_children.push(update_actions);

    let desktop_title = s.t("desktopAppSection");
    panel = panel.child(ui::card(
        p,
        "settings-desktop-app-card",
        Some(desktop_title.as_str()),
        None,
        None,
        app_children,
    ));
    panel
}

pub(super) fn runtime_panel(s: &State, p: &Palette) -> El {
    let errors = panel_errors(s);
    let draft = s.settings.to_draft();
    let debounce_value = settings_logic::format_duration_human(draft.debounce_ms as f64, s.locale);
    let chunk_value = settings_logic::format_duration_human(draft.chunk_pause_ms as f64, s.locale);
    let backlog_value =
        settings_logic::format_duration_human(draft.backlog_threshold_ms as f64, s.locale);
    let debounce_hint = s.tf("settingsDebounceHint", &[("value", &debounce_value)]);
    let chunk_hint = s.tf("settingsChunkPauseHint", &[("value", &chunk_value)]);
    let backlog_hint = s.tf("settingsBacklogHint", &[("value", &backlog_value)]);

    let debounce_error = error_for(s, &errors, SettingsField::DebounceMs);
    let debounce_field = input_field(
        p,
        "settings-debounce-ms",
        &s.t("debounceMs"),
        "3000",
        &s.settings.debounce_ms,
        |s: &mut State| &mut s.settings.debounce_ms,
        Some(debounce_hint.as_str()),
        debounce_error.as_deref(),
    );
    let chunk_error = error_for(s, &errors, SettingsField::ChunkPauseMs);
    let chunk_field = input_field(
        p,
        "settings-chunk-pause-ms",
        &s.t("chunkPauseMs"),
        "400",
        &s.settings.chunk_pause_ms,
        |s: &mut State| &mut s.settings.chunk_pause_ms,
        Some(chunk_hint.as_str()),
        chunk_error.as_deref(),
    );
    let backlog_error = error_for(s, &errors, SettingsField::BacklogThresholdMs);
    let backlog_field = input_field(
        p,
        "settings-backlog-threshold-ms",
        &s.t("backlogThresholdMs"),
        "1800000",
        &s.settings.backlog_threshold_ms,
        |s: &mut State| &mut s.settings.backlog_threshold_ms,
        Some(backlog_hint.as_str()),
        backlog_error.as_deref(),
    );
    let params = col()
        .key("settings-runtime-params")
        .w_full()
        .gap(SPACE_3)
        .child(debounce_field)
        .child(chunk_field)
        .child(backlog_field);

    let open = s.settings.runtime_open;
    let advanced_toggle = row()
        .key("settings-runtime-advanced")
        .role("button")
        .label(s.t("settingsAdvancedRuntime"))
        .expanded(open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(36.0)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(|s: &mut State, _tx: &mut Tx| {
            s.settings.runtime_open = !s.settings.runtime_open;
        }))
        .child(
            ui::icon(
                p,
                if open {
                    "chevron-down"
                } else {
                    "chevron-right"
                },
            )
            .key("chevron"),
        )
        .child(
            text(s.t("settingsAdvancedRuntime"))
                .key("label")
                .font(theme::subheading())
                .color(p.text),
        );
    let mut advanced_children = vec![advanced_toggle];
    if open {
        advanced_children.push(params);
    }
    let advanced_card = ui::card(
        p,
        "settings-runtime-advanced-card",
        None,
        None,
        None,
        advanced_children,
    );

    let mut info_children = col().key("settings-runtime-kv").w_full().gap(SPACE_2);
    if let Some(info) = &s.runtime_info {
        let version = if info.version.is_empty() {
            s.app_version.clone()
        } else {
            info.version.clone()
        };
        info_children = info_children
            .child(kv_row(
                p,
                "settings-runtime-pid",
                &s.t("runtimePid"),
                &info.pid.to_string(),
            ))
            .child(kv_row(
                p,
                "settings-runtime-home",
                &s.t("runtimeHome"),
                &info.home_dir,
            ))
            .child(kv_row(
                p,
                "settings-runtime-uptime",
                &s.t("runtimeUptime"),
                &settings_logic::format_duration_human(info.uptime_sec * 1000.0, s.locale),
            ))
            .child(kv_row(
                p,
                "settings-runtime-version",
                &s.t("appVersionLabel"),
                &format!("v{version}"),
            ));
    } else {
        info_children = info_children.child(
            text(s.t("settingsRuntimeUnavailable"))
                .key("settings-runtime-unavailable")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    let runtime_title = s.t("runtimeInfo");
    let info_open = s.settings.runtime_info_open;
    let info_toggle = row()
        .key("settings-runtime-info-toggle")
        .role("button")
        .label(runtime_title.clone())
        .expanded(info_open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(36.0)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(|s: &mut State, _tx: &mut Tx| {
            s.settings.runtime_info_open = !s.settings.runtime_info_open;
        }))
        .child(
            ui::icon(
                p,
                if info_open {
                    "chevron-down"
                } else {
                    "chevron-right"
                },
            )
            .key("chevron"),
        )
        .child(
            text(runtime_title.clone())
                .key("label")
                .font(theme::subheading())
                .color(p.text)
                .a11y_hidden(),
        );
    let mut info_children_list = vec![info_toggle];
    if info_open {
        info_children_list.push(info_children);
    }
    let info_card = ui::card(
        p,
        "settings-runtime-info-card",
        None,
        None,
        None,
        info_children_list,
    );

    col()
        .key("settings-panel-runtime")
        .w_full()
        .gap(SPACE_4)
        .child(
            text(s.t("settingsRuntimeDesc"))
                .key("settings-runtime-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(advanced_card)
        .child(info_card)
}

fn kv_row(p: &Palette, key: &str, label: &str, value: &str) -> El {
    row()
        .key(key)
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            text(label.to_string())
                .key("label")
                .font(theme::small())
                .color(p.text_secondary)
                .w(150.0)
                .shrink(),
        )
        .child(
            text(value.to_string())
                .key("value")
                .font(theme::mono())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap()
                .selectable(true),
        )
}
