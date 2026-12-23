//! Persona section embedded in the account detail page.

use crate::actions;
use crate::logic::persona::PERSONA_LIMITS;
use crate::state::State;
use crate::theme::{
    self, Palette, CONTROL_HEIGHT_MD, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3, SPACE_4,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Cursor, El, HasPopup, Key, KeyEvent, Mods, Tx, TxHandler};

fn persona_select(s: &State, p: &Palette, personas: &[crate::model::PersonaItem]) -> El {
    let form = &s.detail.persona;
    let creating = form.creating;
    let selected_id = if creating {
        String::new()
    } else {
        form.persona_id.text.trim().to_string()
    };
    let open = s.detail_persona_select_open;

    let mut options: Vec<(String, String)> = vec![(String::new(), s.t("personaNew"))];
    for persona in personas {
        let name = if persona.name.is_empty() {
            persona.id.clone()
        } else {
            persona.name.clone()
        };
        options.push((
            persona.id.clone(),
            format!("{name} ({})", persona.id),
        ));
    }
    let current_label = options
        .iter()
        .find(|(id, _)| id.as_str() == selected_id.as_str())
        .map(|(_, label)| label.clone())
        .unwrap_or_else(|| {
            if selected_id.is_empty() {
                s.t("personaNew")
            } else {
                selected_id.clone()
            }
        });

    let title_label = s.t("personaTitle");
    let trigger = row()
        .key("persona-select")
        .role("combobox")
        .label(&title_label)
        .a11y_value(&current_label)
        .expanded(open)
        .has_popup(HasPopup::Listbox)
        .controls("persona-select-listbox")
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(CONTROL_HEIGHT_MD)
        .px(SPACE_3)
        .gap(SPACE_2)
        .center_y()
        .justify_between()
        .radius(RADIUS_MD)
        .fill(p.control)
        .border(1.0, if open { p.focus } else { p.border_strong })
        .hover_border(p.text_tertiary)
        .focus_border(p.focus)
        .focus_ring(2.0, 1.0, p.focus.alpha(0.30))
        .on_press(TxHandler::new(|s: &mut State, _: &mut Tx| {
            s.detail_persona_select_open = !s.detail_persona_select_open;
        }))
        .on_key(|s: &mut State, ev: &KeyEvent, _: &mut Tx| -> bool {
            if ev.mods != Mods::default() {
                return false;
            }
            match &ev.key {
                Key::Enter | Key::Down | Key::Up => {
                    s.detail_persona_select_open = !s.detail_persona_select_open;
                    true
                }
                Key::Text(chunk) if chunk == " " => {
                    s.detail_persona_select_open = !s.detail_persona_select_open;
                    true
                }
                Key::Escape if s.detail_persona_select_open => {
                    s.detail_persona_select_open = false;
                    true
                }
                _ => false,
            }
        })
        .child(
            text(&current_label)
                .key("label")
                .font(theme::body())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(
            ui::icon_colored(
                if open { "chevron-up" } else { "chevron-down" },
                16.0,
                p.text_tertiary,
            )
            .key("chevron"),
        );

    let mut wrapper = col()
        .key("persona-select-wrap")
        .w_full()
        .gap(SPACE_1)
        .child(trigger);
    if open {
        let mut list = col()
            .key("persona-select-listbox")
            .role("listbox")
            .label(&current_label)
            .w_full()
            .gap(2.0)
            .padding(SPACE_1)
            .radius(RADIUS_MD)
            .fill(p.elevated)
            .border(1.0, p.border_strong)
            .shadow(6.0, 20.0, p.shadow_strong)
            .focus_group()
            .focus_follows()
            .on_escape(|s: &mut State, _: &mut Tx| {
                s.detail_persona_select_open = false;
            });
        for (id, label) in &options {
            let selected = id.as_str() == selected_id.as_str();
            let id_owned = id.clone();
            let option_key = if id.is_empty() {
                "persona-select-option-new".to_string()
            } else {
                format!("persona-select-option-{}", crate::ui::key_part(id))
            };
            let option = row()
                .key(option_key)
                .role("option")
                .label(label.as_str())
                .checked(selected)
                .focus_selected(selected)
                .focusable(true)
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .w_full()
                .h(34.0)
                .px(10.0)
                .gap(SPACE_2)
                .center_y()
                .radius(RADIUS_SM)
                .fill(if selected {
                    p.accent_soft
                } else {
                    Color::TRANSPARENT
                })
                .hover_fill(p.hover)
                .press_fill(p.active)
                .focus_ring(2.0, -2.0, p.focus)
                .on_press(TxHandler::new(move |s: &mut State, _: &mut Tx| {
                    actions::select_persona_option(s, &id_owned);
                    s.detail_persona_select_open = false;
                }))
                .child(
                    text(label.as_str())
                        .key("label")
                        .font(theme::label())
                        .color(if selected { p.accent_text } else { p.text })
                        .grow(1.0)
                        .shrink()
                        .truncate()
                        .a11y_hidden(),
                )
                .child(if selected {
                    ui::icon_colored("check", 14.0, p.accent).key("check")
                } else {
                    el().key("check").size(14.0, 14.0).a11y_hidden()
                });
            list = list.child(option);
        }
        wrapper = wrapper.child(list);
    }
    ui::field(p, &title_label, None, None, wrapper)
}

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

pub fn persona_section(s: &State, p: &Palette) -> El {
    let form = &s.detail.persona;
    let busy = !form.busy.is_empty();
    let creating = form.creating;
    let personas: &[crate::model::PersonaItem] = s
        .personas
        .as_ref()
        .map(|resp| resp.personas.as_slice())
        .unwrap_or(&[]);
    let current_id = s
        .personas
        .as_ref()
        .map(|resp| resp.current.as_str())
        .unwrap_or("default");
    let current_name = personas
        .iter()
        .find(|persona| persona.id == current_id)
        .map(|persona| {
            if persona.name.is_empty() {
                persona.id.clone()
            } else {
                persona.name.clone()
            }
        })
        .unwrap_or_else(|| current_id.to_string());
    let current_text = format!("{}: {current_name}", s.t("personaCurrent"));
    let current_badge =
        ui::badge(p, &current_text, BadgeTone::Neutral).key("persona-current-badge");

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
        |s: &mut State| &mut s.detail.persona.persona_id,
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
        |s: &mut State| &mut s.detail.persona.name,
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
        |s: &mut State| &mut s.detail.persona.description,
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
        |s: &mut State| &mut s.detail.persona.tags,
        &s.t("personaTagsPlaceholder"),
        false,
        (),
    )
    .disabled(busy)
    .dim(if busy { 0.7 } else { 1.0 });
    let body_input = ui::textarea_control(
        p,
        "persona-body",
        &form.body,
        |s: &mut State| &mut s.detail.persona.body,
        "",
        220.0,
        true,
        (),
    )
    .disabled(busy)
    .dim(if busy { 0.7 } else { 1.0 });

    let form_col = col()
        .key("persona-form")
        .w_full()
        .gap(SPACE_4)
        .child(persona_select(s, p, personas))
        .child(ui::field(
            p,
            &s.t("personaId"),
            None,
            id_error,
            id_input,
        ))
        .child(ui::field(
            p,
            &s.t("personaName"),
            None,
            name_error,
            name_input,
        ))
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
        .child(ui::field(
            p,
            &s.t("personaBody"),
            None,
            body_error,
            body_input,
        ));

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
    let draft_id = form.persona_id.text.trim().to_string();
    let delete_disabled = busy
        || creating
        || draft_id.is_empty()
        || draft_id == "default"
        || draft_id == current_id;
    let delete_btn = ui::button(
        p,
        "persona-delete",
        &s.t("delete"),
        ButtonVariant::Danger,
        ButtonSize::Sm,
        !delete_disabled,
        |s: &mut State, _: &mut Tx| {
            s.detail.persona.confirming_delete = true;
        },
    );
    let actions_row = row()
        .key("persona-actions")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(save_btn)
        .child(activate_btn)
        .child(template_btn)
        .child(delete_btn);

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
                s.detail.persona.confirming_delete = false;
            },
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

    ui::card(
        p,
        "sec-persona",
        Some(&s.t("detailSectionPersona")),
        Some(&s.t("personaFormat")),
        Some(current_badge),
        children,
    )
}
