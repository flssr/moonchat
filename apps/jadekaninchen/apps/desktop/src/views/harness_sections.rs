//! Model selection, effort segmented control, and brand-specific option cards
//! for the Harness detail workbench.

use crate::actions;
use crate::forms::HarnessFormMode;
use crate::logic::harness::{
    self as harness_logic, HarnessField, HarnessFieldError, OPENCODE_PASS_ENV_CHIPS,
};
use crate::model::HarnessBrandMeta;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_FULL, RADIUS_MD, RADIUS_SM, SPACE_2};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{el, row, text, Cursor, El, Tx, TxHandler};

pub(super) fn copy_cmd_strip(
    p: &Palette,
    key: &str,
    cmd: &str,
    copy_label: &str,
    copied: &str,
) -> El {
    row()
        .key(key)
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(
            row()
                .key("box")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .h(30.0)
                .px(SPACE_2)
                .center_y()
                .radius(RADIUS_SM)
                .fill(p.code_bg)
                .child(
                    text(cmd)
                        .key("cmd")
                        .font(theme::mono_small())
                        .color(p.code_text)
                        .truncate(),
                ),
        )
        .child(ui::copy_button(
            p,
            &format!("{key}-copy"),
            cmd,
            copy_label,
            copied,
        ))
}

pub(super) fn model_reasoning_card(
    s: &State,
    p: &Palette,
    profile_id: &str,
    brand: &str,
    meta: Option<&HarnessBrandMeta>,
    overlays: &mut Vec<El>,
) -> El {
    let form = &s.harness_form;
    let discovered = s.harness_models.get(profile_id);
    let models = discovered.map(|d| d.models.as_slice()).unwrap_or(&[]);
    let default_opt_label = s.t("harnessModelDefault");
    let mut options: Vec<(String, String)> = vec![(String::new(), default_opt_label.clone())];
    for model in models {
        let label = match model.provider.as_deref().filter(|v| !v.is_empty()) {
            Some(prov) => format!("{prov} / {}", model.display_name),
            None => model.display_name.clone(),
        };
        options.push((model.id.clone(), label));
    }
    let current_model = form.model.text.trim();
    let current_label = options
        .iter()
        .find(|(id, _)| id == current_model)
        .map(|(_, label)| label.clone())
        .unwrap_or_else(|| {
            if current_model.is_empty() {
                default_opt_label
            } else {
                current_model.to_string()
            }
        });
    let select = ui::select_field(
        p,
        "harness-model-select",
        &current_label,
        form.model_select_open,
        &options,
        |s: &mut State, _: &mut Tx| {
            s.harness_form.model_select_open = !s.harness_form.model_select_open;
        },
        |s: &mut State, _: &mut Tx, id: &str| {
            s.harness_form.model.replace_text(id);
            s.harness_form.notice.clear();
        },
        |s: &mut State, _: &mut Tx| {
            s.harness_form.model_select_open = false;
        },
        overlays,
    );
    let loading = s.harness_models_loading.contains(profile_id);
    let refresh_id = profile_id.to_string();
    let model_row = row()
        .key("harness-model-select-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(el().key("wrap").grow(1.0).min_w(0.0).child(select))
        .child(ui::button_with_icon(
            p,
            "harness-refresh-models",
            "refresh",
            &s.t(if loading {
                "busy"
            } else {
                "harnessRefreshModels"
            }),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !loading,
            move |s: &mut State, _: &mut Tx| {
                actions::discover_harness_models(s, &refresh_id, true, true);
            },
        ));

    let placeholder = meta
        .map(|m| m.model_placeholder.as_str())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| harness_logic::brand_model_placeholder(brand));
    let manual_input = ui::text_input_control(
        p,
        "harness-model-input",
        &form.model,
        |s: &mut State| &mut s.harness_form.model,
        placeholder,
        false,
        (),
    );
    let mut children = vec![
        ui::field(p, &s.t("harnessDefaultModel"), None, None, model_row)
            .key("harness-model-select-field"),
        ui::field(
            p,
            &s.t("harnessManualModel"),
            Some(&s.t("harnessManualModelHint")),
            None,
            manual_input,
        )
        .key("harness-model-manual-field"),
    ];

    if let Some(warning) = discovered
        .and_then(|d| d.warning.as_deref())
        .filter(|w| !w.trim().is_empty())
    {
        children.push(
            text(warning)
                .key("harness-models-warning")
                .font(theme::small())
                .color(p.warn)
                .wrap(),
        );
    }

    let efforts = harness_logic::effective_effort_options(current_model, models, meta);
    if !efforts.is_empty() {
        let mut seg_options: Vec<(String, String)> =
            vec![(String::new(), s.t("harnessEffortDefault"))];
        for opt in efforts {
            seg_options.push((opt.value, opt.label));
        }
        let seg = ui::segmented_control(
            p,
            "harness-effort-control",
            &seg_options,
            form.effort.trim(),
            |s: &mut State, _: &mut Tx, value: &str| {
                s.harness_form.effort = value.to_string();
                s.harness_form.notice.clear();
            },
        );
        children.push(
            ui::field(
                p,
                &s.t("harnessEffortLabel"),
                Some(&s.t("harnessEffortHint")),
                None,
                seg,
            )
            .key("harness-effort-field"),
        );
    }

    ui::card(
        p,
        "harness-model-card",
        Some(&s.t("harnessModelSection")),
        None,
        None,
        children,
    )
}

pub(super) fn brand_options_card(s: &State, p: &Palette, brand: &str) -> El {
    let form = &s.harness_form;
    let title = s.tf(
        "harnessBrandOptionsTitle",
        &[("brand", harness_logic::brand_display_name(brand))],
    );
    let children: Vec<El> = match brand {
        "opencode" => {
            let mut chips = row()
                .key("opencode-env-chips")
                .w_full()
                .gap(SPACE_2)
                .flex_wrap();
            for var in OPENCODE_PASS_ENV_CHIPS {
                let active = harness_logic::has_pass_env_var(&form.pass_env.text, var);
                let var_owned = var.to_string();
                let chip = row()
                    .key(format!("opencode-chip-{}", ui::key_part(var)))
                    .role("checkbox")
                    .label(var)
                    .checked(active)
                    .focusable(true)
                    .focus_on_press()
                    .press_on_return()
                    .cursor(Cursor::Pointer)
                    .h(28.0)
                    .px(10.0)
                    .gap(6.0)
                    .center_y()
                    .radius(RADIUS_FULL)
                    .fill(if active { p.accent_soft } else { p.subtle })
                    .border(
                        1.0,
                        if active {
                            p.accent.alpha(0.45)
                        } else {
                            p.border
                        },
                    )
                    .hover_fill(if active { p.accent_soft } else { p.hover })
                    .press_fill(p.active)
                    .focus_ring(2.0, 1.0, p.focus)
                    .on_press(TxHandler::new(move |s: &mut State, _: &mut Tx| {
                        let next = harness_logic::toggle_pass_env_var(
                            &s.harness_form.pass_env.text,
                            &var_owned,
                        );
                        s.harness_form.pass_env.replace_text(next);
                        s.harness_form.notice.clear();
                    }))
                    .child(
                        ui::icon_colored(
                            if active { "check" } else { "plus" },
                            12.0,
                            if active { p.accent } else { p.text_tertiary },
                        )
                        .key("icon"),
                    )
                    .child(
                        text(var)
                            .key("label")
                            .font(theme::mono_small())
                            .color(if active { p.accent_text } else { p.text })
                            .a11y_hidden(),
                    );
                chips = chips.child(chip);
            }
            vec![
                text(s.t("harnessOpenCodePassEnvHint"))
                    .key("opencode-hint")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
                chips,
                copy_cmd_strip(
                    p,
                    "opencode-login-cmd",
                    "opencode auth login",
                    &s.t("copy"),
                    &s.t("copied"),
                ),
            ]
        }
        "dsh" => vec![
            ui::field(
                p,
                &s.t("harnessDshProfile"),
                Some(&s.t("harnessDshProfileHint")),
                None,
                ui::text_input_control(
                    p,
                    "harness-dsh-profile",
                    &form.dsh_profile,
                    |s: &mut State| &mut s.harness_form.dsh_profile,
                    "acp",
                    false,
                    (),
                ),
            )
            .key("harness-dsh-profile-field"),
            ui::field(
                p,
                "DSH_HOME",
                Some(&s.t("harnessDshHomeHint")),
                None,
                ui::text_input_control(
                    p,
                    "harness-dsh-home",
                    &form.dsh_home,
                    |s: &mut State| &mut s.harness_form.dsh_home,
                    "~/.dsh",
                    false,
                    (),
                ),
            )
            .key("harness-dsh-home-field"),
            copy_cmd_strip(p, "dsh-login-cmd", "dsh web", &s.t("copy"), &s.t("copied")),
        ],
        "codex" => vec![
            row()
                .key("codex-native-note")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .padding(SPACE_2)
                .radius(RADIUS_MD)
                .fill(p.success_soft)
                .border(1.0, p.success_border)
                .child(ui::icon_colored("check-circle", 15.0, p.success).key("icon"))
                .child(
                    text(s.t("harnessCodexNativeHint"))
                        .key("text")
                        .font(theme::small())
                        .color(p.text)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                ),
            ui::field(
                p,
                "CODEX_HOME",
                Some(&s.t("harnessCodexHomeHint")),
                None,
                ui::text_input_control(
                    p,
                    "harness-codex-home",
                    &form.codex_home,
                    |s: &mut State| &mut s.harness_form.codex_home,
                    "~/.codex",
                    false,
                    (),
                ),
            )
            .key("harness-codex-home-field"),
            copy_cmd_strip(
                p,
                "codex-login-cmd",
                "codex login",
                &s.t("copy"),
                &s.t("copied"),
            ),
        ],
        "claude" => vec![
            text(s.t("harnessClaudeHint"))
                .key("claude-hint")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
            copy_cmd_strip(
                p,
                "claude-login-cmd",
                "claude auth login --console",
                &s.t("copy"),
                &s.t("copied"),
            ),
            text(s.t("harnessClaudeIsolationNote"))
                .key("claude-isolation-note")
                .font(theme::small())
                .color(p.text_tertiary)
                .wrap(),
        ],
        "antigravity" => vec![
            text(s.t("harnessAntigravityHint"))
                .key("agy-hint")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
            copy_cmd_strip(
                p,
                "agy-login-cmd",
                "agy login",
                &s.t("copy"),
                &s.t("copied"),
            ),
            text(s.t("harnessAntigravityAutoUpdateNote"))
                .key("agy-autoupdate-note")
                .font(theme::mono_small())
                .color(p.text_tertiary)
                .wrap(),
        ],
        _ => vec![text(s.t("harnessCustomHint"))
            .key("custom-hint")
            .font(theme::small())
            .color(p.text_secondary)
            .wrap()],
    };

    ui::card(
        p,
        "harness-brand-options-card",
        Some(&title),
        None,
        None,
        children,
    )
}

pub(super) fn identity_card(s: &State, p: &Palette, errors: &[HarnessFieldError]) -> El {
    let form = &s.harness_form;
    let is_new = form.mode != HarnessFormMode::Selected;
    let err_for = |field: HarnessField| -> Option<String> {
        if !form.show_errors {
            return None;
        }
        errors
            .iter()
            .find(|e| e.field == field)
            .map(|e| s.t(e.message_key))
    };
    let id_input = ui::text_input_control(
        p,
        "harness-id-input",
        &form.id,
        |s: &mut State| &mut s.harness_form.id,
        "my-custom-harness",
        false,
        (),
    )
    .read_only(!is_new)
    .disabled(!is_new)
    .dim(if is_new { 1.0 } else { 0.7 });

    ui::card(
        p,
        "harness-identity-card",
        Some(&s.t("harnessCustomIdentity")),
        None,
        None,
        vec![
            ui::field(
                p,
                &s.t("presetId"),
                Some(&s.t("presetIdHint")),
                err_for(HarnessField::Id).as_deref(),
                id_input,
            )
            .key("harness-id-field"),
            ui::field(
                p,
                &s.t("presetName"),
                None,
                err_for(HarnessField::Name).as_deref(),
                ui::text_input_control(
                    p,
                    "harness-name-input",
                    &form.name,
                    |s: &mut State| &mut s.harness_form.name,
                    "",
                    false,
                    (),
                ),
            )
            .key("harness-name-field"),
            ui::field(
                p,
                &s.t("presetDesc"),
                None,
                None,
                ui::text_input_control(
                    p,
                    "harness-desc-input",
                    &form.description,
                    |s: &mut State| &mut s.harness_form.description,
                    "",
                    false,
                    (),
                ),
            )
            .key("harness-desc-field"),
        ],
    )
}
