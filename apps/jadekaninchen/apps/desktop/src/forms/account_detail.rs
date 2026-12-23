use super::*;
use crate::model::{AccountItem, GroupPolicyConfig, ProactiveConfig};
use rune::TextEdit;

pub struct AccountDetailForm {
    pub account_id: String,
    pub label: TextEdit,
    pub api_base: TextEdit,
    pub preset_id: String,
    pub require_mention: bool,
    pub whitelist: TextEdit,
    pub ignore_senders: TextEdit,
    pub max_replies: TextEdit,
    pub cooldown_min: TextEdit,
    pub proactive_enabled: bool,
    pub quiet_hours: TextEdit,
    pub idle_minutes: TextEdit,
    pub max_per_hour_conv: TextEdit,
    pub max_per_day_conv: TextEdit,
    pub account_max_per_hour: TextEdit,
    pub allow_group_silence: bool,
    pub allow_group_proactive: bool,
    pub account_key_replacing: bool,
    pub account_key: TextEdit,
    pub llm_api_key_replacing: bool,
    pub llm_api_key: TextEdit,
    pub saving: bool,
    pub show_errors: bool,
    pub error: String,
    pub notice: String,
    pub remove_confirm: bool,
    pub removing: bool,
    pub remove_error: String,
    pub proactive_loaded: bool,
    pub loaded_signature: String,
    pub persona: PersonaForm,
}

impl Default for AccountDetailForm {
    fn default() -> Self {
        Self {
            account_id: String::new(),
            label: edit(""),
            api_base: edit(""),
            preset_id: String::new(),
            require_mention: true,
            whitelist: edit(""),
            ignore_senders: edit(""),
            max_replies: edit("3"),
            cooldown_min: edit("5"),
            proactive_enabled: true,
            quiet_hours: edit("23:00-08:00"),
            idle_minutes: edit("120"),
            max_per_hour_conv: edit("1"),
            max_per_day_conv: edit("3"),
            account_max_per_hour: edit("6"),
            allow_group_silence: false,
            allow_group_proactive: false,
            account_key_replacing: false,
            account_key: edit(""),
            llm_api_key_replacing: false,
            llm_api_key: edit(""),
            saving: false,
            show_errors: false,
            error: String::new(),
            notice: String::new(),
            remove_confirm: false,
            removing: false,
            remove_error: String::new(),
            proactive_loaded: false,
            loaded_signature: String::new(),
            persona: PersonaForm::default(),
        }
    }
}

impl AccountDetailForm {
    pub fn signature(account: &AccountItem, proactive: Option<&ProactiveConfig>) -> String {
        let p = proactive
            .map(|c| {
                format!(
                    "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
                    c.enabled,
                    c.quiet_hours,
                    c.idle_minutes,
                    c.max_per_hour_per_conv,
                    c.max_per_day_per_conv,
                    c.account_max_per_hour,
                    c.allow_group_silence,
                    c.allow_group_proactive,
                    c.max_unanswered_streak,
                    c.utc_offset_hours
                )
            })
            .unwrap_or_default();
        format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
            account.id,
            account.label,
            account.preset_id,
            account.api_base,
            account.group_policy.require_mention_or_reply,
            account.group_policy.allowed_room_ids.join(","),
            account.group_policy.ignore_sender_ids.join(","),
            account.group_policy.max_consecutive_auto_replies,
            account.group_policy.cooldown_ms,
            account.updated_at,
            p
        )
    }

    pub fn load(
        &mut self,
        account: &AccountItem,
        proactive: Option<&ProactiveConfig>,
        force: bool,
    ) {
        let signature = Self::signature(account, proactive);
        let secrets_open = self.account_key_replacing && !self.account_key.text.trim().is_empty()
            || self.llm_api_key_replacing && !self.llm_api_key.text.trim().is_empty();
        if !force && (self.account_id == account.id && (self.loaded_signature == signature || secrets_open)) {
            return;
        }
        self.account_id = account.id.clone();
        self.label.replace_text(account.label.clone());
        self.api_base.replace_text(account.api_base.clone());
        self.preset_id = account.preset_id.clone();
        self.require_mention = account.group_policy.require_mention_or_reply;
        self.whitelist
            .replace_text(account.group_policy.allowed_room_ids.join(", "));
        self.ignore_senders
            .replace_text(account.group_policy.ignore_sender_ids.join(", "));
        self.max_replies
            .replace_text(account.group_policy.max_consecutive_auto_replies.max(1).to_string());
        self.cooldown_min.replace_text(
            (account.group_policy.cooldown_ms.max(60_000) / 60_000)
                .max(1)
                .to_string(),
        );
        match proactive {
            Some(config) => {
                self.proactive_enabled = config.enabled;
                self.quiet_hours.replace_text(config.quiet_hours.clone());
                self.idle_minutes.replace_text(config.idle_minutes.max(1).to_string());
                self.max_per_hour_conv
                    .replace_text(config.max_per_hour_per_conv.max(1).to_string());
                self.max_per_day_conv
                    .replace_text(config.max_per_day_per_conv.max(1).to_string());
                self.account_max_per_hour
                    .replace_text(config.account_max_per_hour.max(1).to_string());
                self.allow_group_silence = config.allow_group_silence;
                self.allow_group_proactive = config.allow_group_proactive;
                self.proactive_loaded = true;
            }
            None => {
                let defaults = ProactiveConfig::default();
                if !self.proactive_loaded {
                    self.proactive_enabled = defaults.enabled;
                    self.quiet_hours.replace_text(defaults.quiet_hours);
                    self.idle_minutes.replace_text(defaults.idle_minutes.to_string());
                    self.max_per_hour_conv
                        .replace_text(defaults.max_per_hour_per_conv.to_string());
                    self.max_per_day_conv
                        .replace_text(defaults.max_per_day_per_conv.to_string());
                    self.account_max_per_hour
                        .replace_text(defaults.account_max_per_hour.to_string());
                    self.allow_group_silence = defaults.allow_group_silence;
                    self.allow_group_proactive = defaults.allow_group_proactive;
                }
            }
        }
        self.loaded_signature = signature;
        self.persona.synced_signature.clear();
    }

    pub fn to_drafts(
        &self,
        _account: &AccountItem,
        _proactive: Option<&ProactiveConfig>,
    ) -> crate::logic::account_detail::AccountDetailDrafts {
        use crate::logic::account_detail::*;
        AccountDetailDrafts {
            base: BaseDraft {
                label: self.label.text.trim().to_string(),
                preset_id: self.preset_id.trim().to_string(),
                api_base: self.api_base.text.trim().to_string(),
            },
            policy: PolicyDraft {
                require_mention: self.require_mention,
                whitelist_text: self.whitelist.text.clone(),
                ignore_senders_text: self.ignore_senders.text.clone(),
                max_replies: self
                    .max_replies
                    .text
                    .trim()
                    .parse::<i64>()
                    .unwrap_or(-1),
                cooldown_min: self
                    .cooldown_min
                    .text
                    .trim()
                    .parse::<i64>()
                    .unwrap_or(-1),
            },
            proactive: ProactiveDraft {
                enabled: self.proactive_enabled,
                quiet_hours: self.quiet_hours.text.trim().to_string(),
                idle_minutes: self.idle_minutes.text.trim().parse::<i64>().unwrap_or(-1),
                max_per_hour_per_conv: self
                    .max_per_hour_conv
                    .text
                    .trim()
                    .parse::<i64>()
                    .unwrap_or(-1),
                max_per_day_per_conv: self
                    .max_per_day_conv
                    .text
                    .trim()
                    .parse::<i64>()
                    .unwrap_or(-1),
                account_max_per_hour: self
                    .account_max_per_hour
                    .text
                    .trim()
                    .parse::<i64>()
                    .unwrap_or(-1),
                allow_group_silence: self.allow_group_silence,
                allow_group_proactive: self.allow_group_proactive,
            },
            account_key: SecretDraft {
                replacing: self.account_key_replacing,
                value: self.account_key.text.trim().to_string(),
            },
            llm_api_key: SecretDraft {
                replacing: self.llm_api_key_replacing,
                value: self.llm_api_key.text.trim().to_string(),
            },
        }
    }

    pub fn is_dirty(&self, account: &AccountItem, proactive: Option<&ProactiveConfig>) -> bool {
        let drafts = self.to_drafts(account, proactive);
        crate::logic::account_detail::account_detail_dirty(&drafts, account, proactive).any
    }

    pub fn to_policy_draft(&self) -> GroupPolicyConfig {
        let rooms = crate::logic::account_detail::parse_group_numbers_strict(&self.whitelist.text);
        let senders =
            crate::logic::account_detail::parse_sender_ids(&self.ignore_senders.text);
        let max_replies = self
            .max_replies
            .text
            .trim()
            .parse::<u32>()
            .unwrap_or(1)
            .max(1);
        let cooldown_min = self
            .cooldown_min
            .text
            .trim()
            .parse::<u32>()
            .unwrap_or(1)
            .max(1);
        GroupPolicyConfig {
            require_mention_or_reply: self.require_mention,
            allowed_room_ids: rooms.numbers,
            ignore_sender_ids: senders.numbers,
            max_consecutive_auto_replies: max_replies,
            cooldown_ms: u64::from(cooldown_min) * 60_000,
        }
    }
}
