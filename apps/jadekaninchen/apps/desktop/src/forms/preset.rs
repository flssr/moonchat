use super::*;
use rune::TextEdit;

pub struct PresetForm {
    pub open: bool,
    pub mode: PresetMode,
    pub id: TextEdit,
    pub name: TextEdit,
    pub description: TextEdit,
    pub preset_type: String,
    pub command: TextEdit,
    pub args: TextEdit,
    pub acp_model: TextEdit,
    pub cwd: TextEdit,
    pub pass_env: TextEdit,
    pub extra_env: TextEdit,
    pub idle_timeout_ms: TextEdit,
    pub total_timeout_ms: TextEdit,
    pub allow_in_band_fallback: bool,
    pub base_url: TextEdit,
    pub model: TextEdit,
    pub api_key_env: TextEdit,
    pub api_key_replacing: bool,
    pub api_key: TextEdit,
    pub timeout_ms: TextEdit,
    pub details_open: bool,
    pub show_errors: bool,
    pub saving: bool,
    pub error: String,
    pub confirm_close: bool,
    pub baseline: Option<crate::logic::preset::PresetDraft>,
}

impl Default for PresetForm {
    fn default() -> Self {
        Self {
            open: false,
            mode: PresetMode::New,
            id: edit(""),
            name: edit(""),
            description: edit(""),
            preset_type: "acp".into(),
            command: edit(""),
            args: edit(""),
            acp_model: edit(""),
            cwd: edit(""),
            pass_env: edit(""),
            extra_env: edit(""),
            idle_timeout_ms: edit("45000"),
            total_timeout_ms: edit("180000"),
            allow_in_band_fallback: false,
            base_url: edit("https://api.deepseek.com/v1"),
            model: edit("deepseek-chat"),
            api_key_env: edit("JADEKANINCHEN_LLM_API_KEY"),
            api_key_replacing: false,
            api_key: edit(""),
            timeout_ms: edit("45000"),
            details_open: false,
            show_errors: false,
            saving: false,
            error: String::new(),
            confirm_close: false,
            baseline: None,
        }
    }
}

impl PresetForm {
    pub fn load(&mut self, mode: PresetMode, draft: &crate::logic::preset::PresetDraft) {
        self.open = true;
        self.mode = mode;
        self.id.replace_text(draft.id.clone());
        self.name.replace_text(draft.name.clone());
        self.description.replace_text(draft.description.clone());
        self.preset_type = draft.r#type.as_str().to_string();
        self.command.replace_text(draft.command.clone());
        self.args.replace_text(draft.args.clone());
        self.acp_model.replace_text(draft.acp_model.clone());
        self.cwd.replace_text(draft.cwd.clone());
        self.pass_env.replace_text(draft.pass_env.clone());
        self.extra_env.replace_text(draft.extra_env.clone());
        self.idle_timeout_ms
            .replace_text(draft.idle_timeout_ms.to_string());
        self.total_timeout_ms
            .replace_text(draft.total_timeout_ms.to_string());
        self.allow_in_band_fallback = draft.allow_in_band_fallback;
        self.base_url.replace_text(draft.base_url.clone());
        self.model.replace_text(draft.model.clone());
        self.api_key_env.replace_text(draft.api_key_env.clone());
        self.api_key_replacing = draft.api_key.replacing;
        self.api_key.replace_text(draft.api_key.value.clone());
        self.timeout_ms.replace_text(draft.timeout_ms.to_string());
        self.details_open = false;
        self.show_errors = false;
        self.error.clear();
        self.confirm_close = false;
        self.baseline = Some(draft.clone());
    }

    pub fn to_draft(&self) -> crate::logic::preset::PresetDraft {
        crate::logic::preset::PresetDraft {
            id: self.id.text.trim().to_string(),
            name: self.name.text.trim().to_string(),
            r#type: crate::logic::preset::PresetType::from_code(&self.preset_type),
            description: self.description.text.trim().to_string(),
            command: self.command.text.trim().to_string(),
            args: self.args.text.clone(),
            acp_model: self.acp_model.text.trim().to_string(),
            cwd: self.cwd.text.trim().to_string(),
            pass_env: self.pass_env.text.clone(),
            extra_env: self.extra_env.text.clone(),
            idle_timeout_ms: self
                .idle_timeout_ms
                .text
                .trim()
                .parse::<i64>()
                .unwrap_or(-1),
            total_timeout_ms: self
                .total_timeout_ms
                .text
                .trim()
                .parse::<i64>()
                .unwrap_or(-1),
            allow_in_band_fallback: self.allow_in_band_fallback,
            base_url: self.base_url.text.trim().to_string(),
            model: self.model.text.trim().to_string(),
            api_key_env: self.api_key_env.text.trim().to_string(),
            api_key: crate::logic::account_detail::SecretDraft {
                replacing: self.api_key_replacing,
                value: self.api_key.text.trim().to_string(),
            },
            timeout_ms: self
                .timeout_ms
                .text
                .trim()
                .parse::<i64>()
                .unwrap_or(-1),
            temperature: self.baseline.as_ref().and_then(|draft| draft.temperature),
            max_tokens: self.baseline.as_ref().and_then(|draft| draft.max_tokens),
        }
    }
}
