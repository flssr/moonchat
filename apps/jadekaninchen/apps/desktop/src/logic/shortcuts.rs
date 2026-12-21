//! Platform-aware shortcut labels and command palette scoring.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlatformKind {
    Mac,
    Other,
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

    #[test]
    fn shortcut_labels_use_platform_primary_modifier() {
        assert_eq!(format_shortcut_label("k", PlatformKind::Mac), "⌘+K");
        assert_eq!(format_shortcut_label("k", PlatformKind::Other), "Ctrl+K");
        assert_eq!(format_shortcut_label(",", PlatformKind::Other), "Ctrl+,");
        assert_eq!(format_shortcut_label(" ", PlatformKind::Mac), "⌘+Space");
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
