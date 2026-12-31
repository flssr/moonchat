//! Inner persona detail and editor view: vertical portrait preview plus Markdown form.

use super::persona::persona_cover_fill;
use crate::actions;
use crate::logic::persona::PERSONA_LIMITS;
use crate::model::AccountItem;
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_SM, SPACE_2, SPACE_3, SPACE_4, SPACE_5, SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, El, FileDialogOptions, ScrollSpec, Tx};

fn busy_button(p: &Palette, key: &str, label: &str, variant: ButtonVariant) -> El {
    let fg = if variant == ButtonVariant::Primary {
        p.text_inverse
    } else {
        p.text
    };
    let track = if variant == ButtonVariant::Primary {
        p.text_inverse.alpha(0.35)
    } else {
        p.border_strong.alpha(0.6)
    };
    let ink = if variant == ButtonVariant::Primary {
        p.text_inverse
    } else {
        p.accent
    };
    let spin = crate::ui::feedback::spinner_colored(14.0, track, ink).key("spinner");
    let label_el = text(label)
        .key("label")
        .font(theme::label())
        .color(fg)
        .a11y_hidden();
    ui::button_children(
        p,
        key,
        label,
        vec![spin, label_el],
        variant,
        ButtonSize::Sm,
        false,
        |_: &mut State, _: &mut Tx| {},
    )
}

fn preview_card(s: &State, p: &Palette) -> El {
    let form = &s.persona_form;
    let creating = form.creating;
    let draft_id = form.persona_id.text.trim().to_string();
    let display_name = if form.name.text.trim().is_empty() {
        s.t("personaUntitled")
    } else {
        form.name.text.trim().to_string()
    };
    let cover_id = if creating { "" } else { draft_id.as_str() };
    let cover_box = el()
        .key("persona-detail-cover")
        .w_full()
        .h(380.0)
        .fill(p.subtle)
        .child(persona_cover_fill(s, p, cover_id, &display_name));

    let pick_label = if form.cover_busy {
        s.t("busy")
    } else {
        s.t("personaCoverPick")
    };
    let can_pick = !creating && !form.cover_busy && !draft_id.is_empty();
    let pick_btn = ui::button(
        p,
        "persona-cover-pick",
        &pick_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        can_pick,
        |s: &mut State, tx: &mut Tx| {
            let options =
                FileDialogOptions::new().filter("Images", &["png", "jpg", "jpeg", "webp"]);
            tx.open_file(options, |s: &mut State, result, _: &mut Tx| {
                if let Ok(Some(path)) = result {
                    actions::upload_persona_cover(s, &path);
                }
            });
            let _ = s;
        },
    );

    let mut foot = col()
        .key("persona-preview-foot")
        .w_full()
        .padding(SPACE_3)
        .gap(SPACE_2)
        .child(
            text(display_name)
                .key("persona-preview-name")
                .font(theme::heading())
                .color(p.text)
                .wrap(),
        );
    if !draft_id.is_empty() {
        foot = foot.child(
            row()
                .key("persona-preview-id-wrap")
                .px(7.0)
                .py(2.0)
                .radius(RADIUS_SM)
                .fill(p.subtle)
                .child(
                    text(&draft_id)
                        .key("persona-preview-id")
                        .font(theme::mono_small())
                        .color(p.text_secondary),
                ),
        );
    }
    foot = foot.child(pick_btn);
    if creating {
        foot = foot.child(
            text(s.t("personaCoverSaveFirst"))
                .key("persona-cover-hint")
                .font(theme::caption())
                .color(p.text_tertiary)
                .wrap(),
        );
    }
    if !form.cover_error.is_empty() {
        foot = foot.child(
            text(&form.cover_error)
                .key("persona-cover-error")
                .role("alert")
                .font(theme::caption())
                .color(p.danger)
                .wrap(),
        );
    }

    col()
        .key("persona-preview-card")
        .w(220.0)
        .shrink()
        .radius(RADIUS_LG)
        .clip_rounded(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(1.0, 3.0, p.shadow)
        .child(cover_box)
        .child(foot)
}

pub(super) fn persona_detail_view(s: &State, p: &Palette, _account: &AccountItem) -> El {
    let form = &s.persona_form;
    let dirty = form.is_dirty();
    let busy = !form.busy.is_empty();
    let creating = form.creating;
    let current_id = s
        .personas
        .as_ref()
        .map(|resp| resp.current.as_str())
        .unwrap_or("default");
    let draft_id = form.persona_id.text.trim().to_string();
    let is_active = !creating && !draft_id.is_empty() && draft_id == current_id;

    let mut top_left = row()
        .key("persona-detail-top-left")
        .gap(SPACE_2)
        .center_y()
        .child(ui::button_with_icon(
            p,
            "persona-back",
            "arrow-left",
            &s.t("personaBack"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _: &mut Tx| actions::request_persona_back(s),
        ));
    if is_active {
        top_left = top_left.child(
            ui::badge(p, &s.t("personaCurrent"), BadgeTone::Accent).key("persona-current-badge"),
        );
    }
    if dirty {
        top_left = top_left.child(
            ui::badge(p, &s.t("settingsUnsaved"), BadgeTone::Warn).key("persona-dirty-badge"),
        );
    }

    let mut top_right = row()
        .key("persona-detail-top-right")
        .gap(SPACE_2)
        .center_y();
    if !creating && !is_active && !draft_id.is_empty() {
        let activate_id = draft_id.clone();
        top_right = top_right.child(ui::button(
            p,
            "persona-detail-activate",
            &s.t("personaSetCurrent"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            !busy,
            move |s: &mut State, _: &mut Tx| actions::activate_persona(s, &activate_id),
        ));
    }
    let delete_disabled =
        busy || creating || draft_id.is_empty() || draft_id == "default" || is_active;
    let delete_btn = ui::button(
        p,
        "persona-delete",
        &s.t("delete"),
        ButtonVariant::Danger,
        ButtonSize::Sm,
        !delete_disabled,
        |s: &mut State, _: &mut Tx| {
            s.persona_form.confirming_delete = true;
        },
    );
    top_right = top_right.child(delete_btn);

    let top_bar = row()
        .key("persona-detail-top")
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .child(top_left)
        .child(el().key("persona-top-spacer").grow(1.0).shrink())
        .child(top_right);

    let field_errors = &form.field_errors;
    let id_error = field_errors.get("id").map(String::as_str);
    let name_error = field_errors.get("name").map(String::as_str);
    let desc_error = field_errors.get("description").map(String::as_str);
    let tags_error = field_errors.get("tags").map(String::as_str);
    let body_error = field_errors.get("body").map(String::as_str);

    let desc_hint = s.tf(
        "personaDescriptionHint",
        &[("max", &PERSONA_LIMITS.description.to_string())],
    );
    let tags_count = PERSONA_LIMITS.tags.to_string();
    let tag_max = PERSONA_LIMITS.tag.to_string();
    let tags_hint = s.tf(
        "personaTagsHint",
        &[("count", &tags_count), ("max", &tag_max)],
    );

    let id_input = ui::text_input_control(
        p,
        "persona-id",
        &form.persona_id,
        |s: &mut State| &mut s.persona_form.persona_id,
        "jadekaninchen",
        false,
        (),
    )
    .read_only(!creating)
    .disabled(!creating || busy)
    .dim(if !creating || busy { 0.7 } else { 1.0 });
    let name_input = ui::text_input_control(
        p,
        "persona-name",
        &form.name,
        |s: &mut State| &mut s.persona_form.name,
        "",
        false,
        (),
    )
    .disabled(busy)
    .dim(if busy { 0.7 } else { 1.0 });
    let desc_input = ui::text_input_control(
        p,
        "persona-description",
        &form.description,
        |s: &mut State| &mut s.persona_form.description,
        "",
        false,
        (),
    )
    .disabled(busy)
    .dim(if busy { 0.7 } else { 1.0 });
    let tags_input = ui::text_input_control(
        p,
        "persona-tags",
        &form.tags,
        |s: &mut State| &mut s.persona_form.tags,
        &s.t("personaTagsPlaceholder"),
        false,
        (),
    )
    .disabled(busy)
    .dim(if busy { 0.7 } else { 1.0 });
    let body_label = s.t("personaBody");
    let body_input = ui::textarea_control(
        p,
        "persona-body",
        &form.body,
        |s: &mut State| &mut s.persona_form.body,
        &body_label,
        "",
        240.0,
        true,
        (),
    )
    .disabled(busy)
    .dim(if busy { 0.7 } else { 1.0 });
    let body_input = ui::scroll_bar_y(p, body_input);

    let id_name_row = row()
        .key("persona-id-name-row")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            el().key("persona-id-slot")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .child(ui::field(p, &s.t("personaId"), None, id_error, id_input)),
        )
        .child(
            el().key("persona-name-slot")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .child(ui::field(
                    p,
                    &s.t("personaName"),
                    None,
                    name_error,
                    name_input,
                )),
        );

    let form_col = col()
        .key("persona-form")
        .w_full()
        .gap(SPACE_4)
        .child(id_name_row)
        .child(ui::field(
            p,
            &s.t("personaDescription"),
            Some(&desc_hint),
            desc_error,
            desc_input,
        ))
        .child(ui::field(
            p,
            &s.t("personaTags"),
            Some(&tags_hint),
            tags_error,
            tags_input,
        ))
        .child(ui::field(p, &body_label, None, body_error, body_input));

    let busy_label = s.t("busy");
    let save_btn = if form.busy == "save" {
        busy_button(p, "persona-save", &busy_label, ButtonVariant::Primary)
    } else {
        ui::button(
            p,
            "persona-save",
            &s.t("personaSave"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _: &mut Tx| actions::save_persona(s, false),
        )
    };
    let activate_btn = if form.busy == "activate" {
        busy_button(
            p,
            "persona-save-activate",
            &busy_label,
            ButtonVariant::Secondary,
        )
    } else {
        ui::button(
            p,
            "persona-save-activate",
            &s.t("personaSaveAndUse"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _: &mut Tx| actions::save_persona(s, true),
        )
    };
    let template_btn = ui::button(
        p,
        "persona-template",
        &s.t("personaTemplate"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !busy,
        |s: &mut State, _: &mut Tx| actions::fill_persona_template(s),
    );
    let actions_row = row()
        .key("persona-actions")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .flex_wrap()
        .child(save_btn)
        .child(activate_btn)
        .child(template_btn);

    let mut children = vec![form_col];
    if form.confirming_delete {
        let confirm_message = s.tf("personaConfirmDelete", &[("id", draft_id.as_str())]);
        children.push(ui::inline_confirm(
            p,
            &confirm_message,
            &s.t("delete"),
            &s.t("cancel"),
            true,
            form.busy == "delete",
            |s: &mut State, _: &mut Tx| actions::delete_persona(s),
            |s: &mut State, _: &mut Tx| {
                s.persona_form.confirming_delete = false;
            },
        ));
    }
    if form.confirming_template {
        children.push(ui::inline_confirm(
            p,
            &s.t("personaTemplateConfirm"),
            &s.t("personaTemplateConfirmAction"),
            &s.t("cancel"),
            false,
            false,
            |s: &mut State, _: &mut Tx| actions::confirm_fill_persona_template(s),
            |s: &mut State, _: &mut Tx| actions::cancel_fill_persona_template(s),
        ));
    }
    children.push(actions_row);
    if !form.notice.is_empty() {
        children.push(
            text(&form.notice)
                .key("persona-notice")
                .role("status")
                .font(theme::small())
                .color(p.success)
                .wrap(),
        );
    }
    if !form.error.is_empty() {
        children.push(
            text(&form.error)
                .key("persona-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }

    let editor_card = el()
        .key("persona-editor-slot")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .child(ui::card(
            p,
            "sec-persona",
            Some(&s.t("personaTitle")),
            Some(&s.t("personaFormat")),
            None,
            children,
        ));

    let split = row()
        .key("persona-detail-grid")
        .w_full()
        .gap(SPACE_5)
        .items_start()
        .child(preview_card(s, p))
        .child(editor_card);

    let inner = col()
        .key("persona-inner")
        .w_full()
        .max_w(1040.0)
        .self_center()
        .padding(SPACE_6)
        .gap(SPACE_5)
        .child(top_bar)
        .child(split);

    let page = col()
        .key("persona")
        .role("region")
        .label(s.t("navPersona"))
        .w_full()
        .h_full()
        .min_h(0.0)
        .fill(p.bg)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .items_center()
        .child(inner);
    ui::scroll_bar_y(p, page)
}
