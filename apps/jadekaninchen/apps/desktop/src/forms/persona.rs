use super::*;
use crate::model::PersonaItem;
use rune::TextEdit;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PersonaSubView {
    #[default]
    Gallery,
    Detail,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PersonaSnapshot {
    pub creating: bool,
    pub persona_id: String,
    pub name: String,
    pub description: String,
    pub tags: String,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PersonaContextMenu {
    pub persona_id: String,
    pub x: f32,
    pub y: f32,
}

pub struct PersonaForm {
    pub account_id: String,
    pub sub_view: PersonaSubView,
    pub creating: bool,
    pub select_open: bool,
    pub persona_id: TextEdit,
    pub name: TextEdit,
    pub description: TextEdit,
    pub tags: TextEdit,
    pub body: TextEdit,
    pub extra_lines: Vec<String>,
    pub field_errors: BTreeMap<String, String>,
    pub busy: String,
    pub cover_busy: bool,
    pub cover_error: String,
    pub notice: String,
    pub error: String,
    pub confirming_delete: bool,
    pub confirming_template: bool,
    pub context_menu: Option<PersonaContextMenu>,
    pub delete_confirm_id: Option<String>,
    pub batch_mode: bool,
    pub batch_selected: BTreeSet<String>,
    pub batch_confirming: bool,
    pub synced_signature: String,
    pub baseline: Option<PersonaSnapshot>,
}

impl Default for PersonaForm {
    fn default() -> Self {
        Self {
            account_id: String::new(),
            sub_view: PersonaSubView::Gallery,
            creating: false,
            select_open: false,
            persona_id: edit(""),
            name: edit(""),
            description: edit(""),
            tags: edit(""),
            body: edit(""),
            extra_lines: Vec::new(),
            field_errors: BTreeMap::new(),
            busy: String::new(),
            cover_busy: false,
            cover_error: String::new(),
            notice: String::new(),
            error: String::new(),
            confirming_delete: false,
            confirming_template: false,
            context_menu: None,
            delete_confirm_id: None,
            batch_mode: false,
            batch_selected: BTreeSet::new(),
            batch_confirming: false,
            synced_signature: String::new(),
            baseline: None,
        }
    }
}

impl PersonaForm {
    pub fn clear_batch(&mut self) {
        self.batch_mode = false;
        self.batch_selected.clear();
        self.batch_confirming = false;
    }
    pub fn snapshot(&self) -> PersonaSnapshot {
        PersonaSnapshot {
            creating: self.creating,
            persona_id: self.persona_id.text.clone(),
            name: self.name.text.clone(),
            description: self.description.text.clone(),
            tags: self.tags.text.clone(),
            body: self.body.text.clone(),
        }
    }

    pub fn is_dirty(&self) -> bool {
        self.baseline
            .as_ref()
            .is_some_and(|baseline| baseline != &self.snapshot())
    }

    pub fn load_persona(
        &mut self,
        account_id: &str,
        persona: &PersonaItem,
        extra_lines: Vec<String>,
    ) {
        let parsed = crate::logic::persona::parse_persona_content(&persona.content);
        self.account_id = account_id.to_string();
        self.creating = false;
        self.persona_id.replace_text(persona.id.clone());
        self.name.replace_text(parsed.name);
        self.description.replace_text(parsed.description);
        self.tags.replace_text(parsed.tags.join(", "));
        self.body.replace_text(parsed.body);
        self.extra_lines = if extra_lines.is_empty() {
            parsed.extra_lines
        } else {
            extra_lines
        };
        self.field_errors.clear();
        self.cover_error.clear();
        self.error.clear();
        self.confirming_template = false;
        self.baseline = Some(self.snapshot());
    }

    pub fn start_new(&mut self, account_id: &str, template_body: String) {
        self.account_id = account_id.to_string();
        self.creating = true;
        self.persona_id.replace_text("");
        self.name.replace_text("");
        self.description.replace_text("");
        self.tags.replace_text("");
        self.body.replace_text(template_body);
        self.extra_lines.clear();
        self.field_errors.clear();
        self.cover_error.clear();
        self.error.clear();
        self.confirming_template = false;
        self.baseline = Some(self.snapshot());
    }
}
