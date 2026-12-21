//! Pure keyboard shortcut matching, editable-target checks and command scoring.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlatformKind {
    Mac,
    Other,
}

pub fn detect_platform(user_agent: Option<&str>) -> PlatformKind {
    match user_agent {
        Some(agent) => {
            let lower = agent.to_lowercase();
            if lower.contains("mac") || lower.contains("iphone") || lower.contains("ipad") {
                PlatformKind::Mac
            } else {
                PlatformKind::Other
            }
        }
        None => PlatformKind::Other,
    }
}

pub fn current_platform() -> PlatformKind {
    if std::env::consts::OS == "macos" || std::env::consts::OS == "ios" {
        PlatformKind::Mac
    } else {
        PlatformKind::Other
    }
}

pub fn primary_modifier_label(platform: PlatformKind) -> &'static str {
    match platform {
        PlatformKind::Mac => "⌘",
        PlatformKind::Other => "Ctrl",
    }
}

pub fn format_shortcut_label(key: &str, platform: PlatformKind) -> String {
    let normalized = if key == " " {
        "Space".to_string()
    } else {
        key.to_uppercase()
    };
    format!("{}+{}", primary_modifier_label(platform), normalized)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShortcutDefinition {
    pub key: String,
    pub primary: bool,
    pub alt: bool,
    pub shift: bool,
    pub allow_in_input: bool,
}

impl ShortcutDefinition {
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EditableTarget {
    pub tag_name: Option<String>,
    pub is_content_editable: bool,
    pub content_editable_attr: Option<String>,
}

pub fn is_editable_target(target: Option<&EditableTarget>) -> bool {
    let Some(target) = target else {
        return false;
    };
    let tag = target.tag_name.as_deref().unwrap_or("").to_uppercase();
    if matches!(tag.as_str(), "INPUT" | "TEXTAREA" | "SELECT") {
        return true;
    }
    if target.is_content_editable {
        return true;
    }
    target.content_editable_attr.as_deref() == Some("true")
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShortcutEvent {
    pub key: String,
    pub ctrl_key: bool,
    pub meta_key: bool,
    pub alt_key: bool,
    pub shift_key: bool,
    pub is_composing: bool,
    pub key_code: Option<u32>,
    pub editable_target: bool,
}

impl ShortcutEvent {
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            ..Default::default()
        }
    }

    pub fn with_target(mut self, target: Option<&EditableTarget>) -> Self {
        self.editable_target = is_editable_target(target);
        self
    }
}

pub fn is_composing_event(event: &ShortcutEvent) -> bool {
    event.is_composing || event.key_code == Some(229)
}

pub fn matches_shortcut(
    event: &ShortcutEvent,
    shortcut: &ShortcutDefinition,
    platform: PlatformKind,
) -> bool {
    if is_composing_event(event) {
        return false;
    }
    let primary_down = match platform {
        PlatformKind::Mac => event.meta_key,
        PlatformKind::Other => event.ctrl_key,
    };
    if shortcut.primary {
        if !primary_down {
            return false;
        }
        let secondary_down = match platform {
            PlatformKind::Mac => event.ctrl_key,
            PlatformKind::Other => event.meta_key,
        };
        if secondary_down {
            return false;
        }
    } else if primary_down {
        return false;
    }
    if shortcut.alt != event.alt_key {
        return false;
    }
    if shortcut.shift != event.shift_key {
        return false;
    }
    if !shortcut.primary && !shortcut.allow_in_input && event.editable_target {
        return false;
    }
    event.key.to_lowercase() == shortcut.key.to_lowercase()
}

pub trait CommandLike {
    fn id(&self) -> &str;
    fn label(&self) -> &str;
    fn group(&self) -> Option<&str> {
        None
    }
    fn keywords(&self) -> &[String] {
        &[]
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CommandItem {
    pub id: String,
    pub label: String,
    pub group: Option<String>,
    pub keywords: Vec<String>,
}

impl CommandLike for CommandItem {
    fn id(&self) -> &str {
        &self.id
    }

    fn label(&self) -> &str {
        &self.label
    }

    fn group(&self) -> Option<&str> {
        self.group.as_deref()
    }

    fn keywords(&self) -> &[String] {
        &self.keywords
    }
}

pub fn filter_commands<T: CommandLike + Clone>(commands: &[T], query: &str) -> Vec<T> {
    let normalized = query.trim().to_lowercase();
    if normalized.is_empty() {
        return commands.to_vec();
    }
    let terms: Vec<&str> = normalized
        .split_whitespace()
        .filter(|t| !t.is_empty())
        .collect();
    let mut scored: Vec<(T, i64, usize)> = Vec::new();
    for (index, command) in commands.iter().enumerate() {
        let label = command.label().to_lowercase();
        let group = command.group().unwrap_or("").to_lowercase();
        let keywords: Vec<String> = command
            .keywords()
            .iter()
            .map(|keyword| keyword.to_lowercase())
            .collect();
        let mut score = 0i64;
        let mut matched_all = true;
        for term in &terms {
            let term = *term;
            if label.starts_with(term) {
                score += 120;
            } else if label.contains(term) {
                score += 90;
            } else if keywords.iter().any(|keyword| keyword == term) {
                score += 80;
            } else if keywords.iter().any(|keyword| keyword.starts_with(term)) {
                score += 70;
            } else if keywords.iter().any(|keyword| keyword.contains(term)) {
                score += 50;
            } else if group.contains(term) {
                score += 20;
            } else {
                matched_all = false;
                break;
            }
        }
        if matched_all {
            scored.push((command.clone(), score, index));
        }
    }
    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2)));
    scored.into_iter().map(|(command, _, _)| command).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC_UA: &str =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Safari/537.36";
    const WIN_UA: &str =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";

    fn primary(key: &str) -> ShortcutDefinition {
        ShortcutDefinition {
            primary: true,
            ..ShortcutDefinition::new(key)
        }
    }

    #[test]
    fn detect_platform_recognizes_macos_user_agents_only() {
        assert_eq!(detect_platform(Some(MAC_UA)), PlatformKind::Mac);
        assert_eq!(detect_platform(Some(WIN_UA)), PlatformKind::Other);
        assert_eq!(detect_platform(Some("")), PlatformKind::Other);
        assert_eq!(detect_platform(None), PlatformKind::Other);
    }

    #[test]
    fn shortcut_labels_use_platform_primary_modifier() {
        assert_eq!(format_shortcut_label("k", PlatformKind::Mac), "⌘+K");
        assert_eq!(format_shortcut_label("k", PlatformKind::Other), "Ctrl+K");
        assert_eq!(format_shortcut_label(",", PlatformKind::Other), "Ctrl+,");
        assert_eq!(format_shortcut_label(" ", PlatformKind::Mac), "⌘+Space");
    }

    #[test]
    fn matches_shortcut_requires_platform_primary_modifier() {
        let base = primary("k");
        assert!(matches_shortcut(
            &ShortcutEvent {
                meta_key: true,
                ..ShortcutEvent::new("k")
            },
            &base,
            PlatformKind::Mac
        ));
        assert!(!matches_shortcut(
            &ShortcutEvent {
                ctrl_key: true,
                ..ShortcutEvent::new("k")
            },
            &base,
            PlatformKind::Mac
        ));
        assert!(matches_shortcut(
            &ShortcutEvent {
                ctrl_key: true,
                ..ShortcutEvent::new("k")
            },
            &base,
            PlatformKind::Other
        ));
        assert!(!matches_shortcut(
            &ShortcutEvent {
                meta_key: true,
                ..ShortcutEvent::new("k")
            },
            &base,
            PlatformKind::Other
        ));
        assert!(!matches_shortcut(
            &ShortcutEvent::new("k"),
            &base,
            PlatformKind::Other
        ));
    }

    #[test]
    fn matches_shortcut_rejects_extra_modifier_combinations() {
        let base = primary("k");
        for event in [
            ShortcutEvent {
                ctrl_key: true,
                shift_key: true,
                ..ShortcutEvent::new("k")
            },
            ShortcutEvent {
                ctrl_key: true,
                alt_key: true,
                ..ShortcutEvent::new("k")
            },
            ShortcutEvent {
                ctrl_key: true,
                meta_key: true,
                ..ShortcutEvent::new("k")
            },
        ] {
            assert!(!matches_shortcut(&event, &base, PlatformKind::Other));
        }
    }

    #[test]
    fn ime_composition_events_never_match_shortcuts() {
        assert!(is_composing_event(&ShortcutEvent {
            is_composing: true,
            ..ShortcutEvent::new("k")
        }));
        assert!(is_composing_event(&ShortcutEvent {
            key_code: Some(229),
            ..ShortcutEvent::new("Process")
        }));
        let composing = [
            ShortcutEvent {
                ctrl_key: true,
                is_composing: true,
                ..ShortcutEvent::new("k")
            },
            ShortcutEvent {
                ctrl_key: true,
                key_code: Some(229),
                ..ShortcutEvent::new("1")
            },
            ShortcutEvent {
                is_composing: true,
                ..ShortcutEvent::new("Escape")
            },
        ];
        for event in composing {
            assert!(!matches_shortcut(
                &event,
                &primary(&event.key),
                PlatformKind::Other
            ));
        }
    }

    #[test]
    fn plain_shortcuts_respect_editable_targets_while_primary_still_fires() {
        let input = EditableTarget {
            tag_name: Some("INPUT".into()),
            is_content_editable: false,
            content_editable_attr: None,
        };
        let textarea = EditableTarget {
            tag_name: Some("textarea".into()),
            ..Default::default()
        };
        let div = EditableTarget {
            tag_name: Some("DIV".into()),
            ..Default::default()
        };
        assert!(is_editable_target(Some(&input)));
        assert!(is_editable_target(Some(&textarea)));
        assert!(!is_editable_target(Some(&div)));
        assert!(is_editable_target(Some(&EditableTarget {
            is_content_editable: true,
            ..Default::default()
        })));
        assert!(is_editable_target(Some(&EditableTarget {
            content_editable_attr: Some("true".into()),
            ..Default::default()
        })));
        assert!(!is_editable_target(None));

        let slash_event = ShortcutEvent::new("/").with_target(Some(&input));
        assert!(!matches_shortcut(
            &slash_event,
            &ShortcutDefinition::new("/"),
            PlatformKind::Other
        ));
        assert!(matches_shortcut(
            &slash_event,
            &ShortcutDefinition {
                allow_in_input: true,
                ..ShortcutDefinition::new("/")
            },
            PlatformKind::Other
        ));
        let ctrl_one = ShortcutEvent {
            ctrl_key: true,
            ..ShortcutEvent::new("1").with_target(Some(&input))
        };
        assert!(matches_shortcut(
            &ctrl_one,
            &primary("1"),
            PlatformKind::Other
        ));
    }

    fn commands() -> Vec<CommandItem> {
        vec![
            CommandItem {
                id: "view:settings".into(),
                label: "前往设置".into(),
                group: Some("导航".into()),
                keywords: vec!["settings".into(), "config".into()],
            },
            CommandItem {
                id: "account:bunny".into(),
                label: "切换到 兔子一号".into(),
                group: Some("账号".into()),
                keywords: vec!["bunny".into(), "兔子一号".into()],
            },
            CommandItem {
                id: "action:logs".into(),
                label: "打开日志".into(),
                group: Some("操作".into()),
                keywords: vec!["logs".into(), "log".into()],
            },
        ]
    }

    fn ids(items: &[CommandItem]) -> Vec<&str> {
        items.iter().map(|item| item.id.as_str()).collect()
    }

    #[test]
    fn filter_commands_returns_every_command_for_blank_query() {
        assert_eq!(
            ids(&filter_commands(&commands(), "   ")),
            vec!["view:settings", "account:bunny", "action:logs"]
        );
    }

    #[test]
    fn filter_commands_matches_labels_and_keywords() {
        assert_eq!(
            ids(&filter_commands(&commands(), "设置")),
            vec!["view:settings"]
        );
        assert_eq!(
            ids(&filter_commands(&commands(), "log")),
            vec!["action:logs"]
        );
        assert_eq!(
            ids(&filter_commands(&commands(), "兔子一号")),
            vec!["account:bunny"]
        );
        assert_eq!(
            ids(&filter_commands(&commands(), "settings")),
            vec!["view:settings"]
        );
    }

    #[test]
    fn filter_commands_ranks_label_above_keyword_and_group_hits() {
        let ranked = vec![
            CommandItem {
                id: "group-hit".into(),
                label: "日志".into(),
                group: Some("设置".into()),
                keywords: vec![],
            },
            CommandItem {
                id: "keyword-hit".into(),
                label: "刷新数据".into(),
                group: None,
                keywords: vec!["设置".into()],
            },
            CommandItem {
                id: "label-hit".into(),
                label: "设置".into(),
                group: None,
                keywords: vec![],
            },
        ];
        assert_eq!(
            ids(&filter_commands(&ranked, "设置")),
            vec!["label-hit", "keyword-hit", "group-hit"]
        );
        assert!(filter_commands(&commands(), "没有这个命令").is_empty());
    }
}
