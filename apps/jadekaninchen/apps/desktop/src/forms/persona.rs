use super::*;
use crate::model::PersonaItem;
use rune::TextEdit;
use std::collections::BTreeMap;

pub struct PersonaForm {
    pub creating: bool,
    pub persona_id: TextEdit,
    pub name: TextEdit,
    pub description: TextEdit,
    pub tags: TextEdit,
    pub body: TextEdit,
    pub extra_lines: Vec<String>,
    pub field_errors: BTreeMap<String, String>,
    pub busy: String,
    pub notice: String,
    pub error: String,
    pub confirming_delete: bool,
    pub synced_signature: String,
}

impl Default for PersonaForm {
    fn default() -> Self {
        Self {
            creating: false,
            persona_id: edit(""),
            name: edit(""),
            description: edit(""),
            tags: edit(""),
            body: edit(""),
            extra_lines: Vec::new(),
            field_errors: BTreeMap::new(),
            busy: String::new(),
            notice: String::new(),
            error: String::new(),
            confirming_delete: false,
            synced_signature: String::new(),
        }
    }
}

impl PersonaForm {
    pub fn load_persona(&mut self, persona: &PersonaItem, extra_lines: Vec<String>) {
        let parsed = crate::logic::persona::parse_persona_content(&persona.content);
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
        self.error.clear();
    }
}
