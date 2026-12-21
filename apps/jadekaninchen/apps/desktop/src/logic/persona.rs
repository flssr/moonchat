//! Persona frontmatter parsing, serialization and validation limits.

use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PersonaLimits {
    pub id: usize,
    pub name: usize,
    pub description: usize,
    pub tag: usize,
    pub tags: usize,
    pub body: usize,
}

pub const PERSONA_LIMITS: PersonaLimits = PersonaLimits {
    id: 40,
    name: 40,
    description: 120,
    tag: 20,
    tags: 8,
    body: 20_000,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PersonaField {
    Id,
    Name,
    Description,
    Tags,
    Body,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PersonaContent {
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub body: String,
    pub extra_lines: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PersonaValidationIssue {
    pub field: PersonaField,
    pub key: &'static str,
    pub values: BTreeMap<&'static str, String>,
}

impl PersonaValidationIssue {
    pub fn params(&self) -> Vec<(&'static str, &str)> {
        self.values
            .iter()
            .map(|(key, value)| (*key, value.as_str()))
            .collect()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PersonaValidationInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub body: String,
    pub creating: bool,
}

fn unquote(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 {
        let bytes = trimmed.as_bytes();
        let first = bytes[0];
        let last = bytes[trimmed.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return trimmed[1..trimmed.len() - 1].to_string();
        }
    }
    trimmed.to_string()
}

pub fn parse_persona_tags(raw: &str) -> Vec<String> {
    let stripped = raw.strip_prefix('[').unwrap_or(raw);
    let stripped = stripped.strip_suffix(']').unwrap_or(stripped);
    stripped
        .split(|ch| ch == ',' || ch == '，')
        .map(str::trim)
        .filter(|tag| !tag.is_empty())
        .map(str::to_string)
        .collect()
}

fn split_lines_compat(text: &str) -> Vec<&str> {
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect()
}

fn header_rest(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("---")?;
    if let Some(rest) = rest.strip_prefix("\r\n") {
        return Some(rest);
    }
    rest.strip_prefix('\n')
}

fn split_header(rest: &str) -> Option<(&str, usize)> {
    let bytes = rest.as_bytes();
    let mut line_start = 0usize;
    loop {
        let newline_pos = rest[line_start..].find('\n').map(|index| line_start + index);
        let line_end = newline_pos.unwrap_or(rest.len());
        let line = &rest[line_start..line_end];
        let content = line.strip_suffix('\r').unwrap_or(line);
        if line_start > 0 && content == "---" {
            let capture_end =
                if line_start >= 2 && bytes[line_start - 2] == b'\r' && bytes[line_start - 1] == b'\n'
                {
                    line_start - 2
                } else {
                    line_start - 1
                };
            let body_start = match newline_pos {
                Some(pos) => pos + 1,
                None => rest.len(),
            };
            return Some((&rest[..capture_end], body_start));
        }
        match newline_pos {
            Some(pos) => line_start = pos + 1,
            None => return None,
        }
    }
}

fn parse_header_line(line: &str) -> Option<(&str, &str)> {
    let colon = line.find(':')?;
    let key = &line[..colon];
    if key.is_empty()
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    {
        return None;
    }
    let value = line[colon + 1..].trim_start_matches(char::is_whitespace);
    Some((key, value))
}

pub fn parse_persona_content(raw: &str) -> PersonaContent {
    let text = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
    let mut parsed = PersonaContent::default();
    let mut body_text = text;
    if let Some(rest) = header_rest(text) {
        if let Some((capture, body_start)) = split_header(rest) {
            for line in split_lines_compat(capture) {
                match parse_header_line(line) {
                    None => parsed.extra_lines.push(line.to_string()),
                    Some((key, value)) => match key {
                        "name" => parsed.name = unquote(value),
                        "description" => parsed.description = unquote(value),
                        "tags" => parsed.tags = parse_persona_tags(value),
                        _ => parsed.extra_lines.push(line.to_string()),
                    },
                }
            }
            body_text = &rest[body_start..];
        }
    }
    parsed.body = body_text.trim().to_string();
    parsed
}

fn one_line(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut in_newline = false;
    for ch in value.chars() {
        if ch == '\r' || ch == '\n' {
            if !in_newline {
                out.push(' ');
                in_newline = true;
            }
        } else {
            out.push(ch);
            in_newline = false;
        }
    }
    out.trim().to_string()
}

fn clean_tag(tag: &str) -> String {
    let line = one_line(tag);
    let filtered: String = line
        .chars()
        .filter(|ch| *ch != ',' && *ch != '[' && *ch != ']')
        .collect();
    filtered.trim().to_string()
}

pub fn serialize_persona_content(content: &PersonaContent) -> String {
    let tags: Vec<String> = content
        .tags
        .iter()
        .map(|tag| clean_tag(tag))
        .filter(|tag| !tag.is_empty())
        .collect();
    let mut lines = vec![
        "---".to_string(),
        format!("name: {}", one_line(&content.name)),
        format!("description: {}", one_line(&content.description)),
        format!("tags: [{}]", tags.join(", ")),
    ];
    lines.extend(content.extra_lines.iter().cloned());
    lines.push("---".into());
    lines.push(String::new());
    lines.push(content.body.trim().to_string());
    lines.push(String::new());
    lines.join("\n")
}

fn issue(field: PersonaField, key: &'static str) -> PersonaValidationIssue {
    PersonaValidationIssue {
        field,
        key,
        values: BTreeMap::new(),
    }
}

fn issue_with(
    field: PersonaField,
    key: &'static str,
    name: &'static str,
    value: usize,
) -> PersonaValidationIssue {
    let mut values = BTreeMap::new();
    values.insert(name, value.to_string());
    PersonaValidationIssue { field, key, values }
}

pub fn validate_persona_draft(input: &PersonaValidationInput) -> Vec<PersonaValidationIssue> {
    let mut issues = Vec::new();
    let id = input.id.trim();
    let name = input.name.trim();
    let description = input.description.trim();
    let body = input.body.trim();

    if id.is_empty() {
        issues.push(issue(PersonaField::Id, "personaRequired"));
    } else if input.creating
        && (!id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
            || id.chars().count() > PERSONA_LIMITS.id)
    {
        issues.push(issue_with(
            PersonaField::Id,
            "personaErrId",
            "max",
            PERSONA_LIMITS.id,
        ));
    }

    if name.is_empty() {
        issues.push(issue(PersonaField::Name, "personaRequired"));
    } else if name.chars().count() > PERSONA_LIMITS.name {
        issues.push(issue_with(
            PersonaField::Name,
            "personaErrNameMax",
            "max",
            PERSONA_LIMITS.name,
        ));
    }

    if description.chars().count() > PERSONA_LIMITS.description {
        issues.push(issue_with(
            PersonaField::Description,
            "personaErrDescriptionMax",
            "max",
            PERSONA_LIMITS.description,
        ));
    }

    if input.tags.len() > PERSONA_LIMITS.tags {
        issues.push(issue_with(
            PersonaField::Tags,
            "personaErrTagsCount",
            "count",
            PERSONA_LIMITS.tags,
        ));
    } else if input
        .tags
        .iter()
        .any(|tag| tag.chars().count() > PERSONA_LIMITS.tag)
    {
        issues.push(issue_with(
            PersonaField::Tags,
            "personaErrTagMax",
            "max",
            PERSONA_LIMITS.tag,
        ));
    }

    if body.is_empty() {
        issues.push(issue(PersonaField::Body, "personaRequired"));
    } else if body.chars().count() > PERSONA_LIMITS.body {
        issues.push(issue_with(
            PersonaField::Body,
            "personaErrBodyMax",
            "max",
            PERSONA_LIMITS.body,
        ));
    }

    issues
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::{dict, Locale};

    fn triples(issues: &[PersonaValidationIssue]) -> Vec<(PersonaField, &'static str, BTreeMap<&'static str, String>)> {
        issues
            .iter()
            .map(|issue| (issue.field, issue.key, issue.values.clone()))
            .collect()
    }

    fn values(pairs: &[(&'static str, &str)]) -> BTreeMap<&'static str, String> {
        pairs
            .iter()
            .map(|(key, value)| (*key, (*value).to_string()))
            .collect()
    }

    #[test]
    fn parse_persona_content_reads_frontmatter_and_keeps_body() {
        let raw = "---\nname: Jadekaninchen\ndescription: Default companion persona\ntags: [default, companion]\n---\n\nYou are Jadekaninchen.\n\n## Boundaries\n- Stay honest.\n";
        let parsed = parse_persona_content(raw);
        assert_eq!(parsed.name, "Jadekaninchen");
        assert_eq!(parsed.description, "Default companion persona");
        assert_eq!(parsed.tags, vec!["default", "companion"]);
        assert_eq!(
            parsed.body,
            "You are Jadekaninchen.\n\n## Boundaries\n- Stay honest."
        );
        assert!(parsed.extra_lines.is_empty());
    }

    #[test]
    fn parse_persona_content_handles_bom_crlf_quotes_and_no_frontmatter() {
        let parsed = parse_persona_content(
            "\u{FEFF}---\r\nname: \"玉兔\"\r\ndescription: '伙伴'\r\ntags: [默认，伙伴]\r\n---\r\n\r\n正文\r\n",
        );
        assert_eq!(parsed.name, "玉兔");
        assert_eq!(parsed.description, "伙伴");
        assert_eq!(parsed.tags, vec!["默认", "伙伴"]);
        assert_eq!(parsed.body, "正文");

        let plain = parse_persona_content("Just body text\n");
        assert_eq!(plain.name, "");
        assert_eq!(plain.description, "");
        assert!(plain.tags.is_empty());
        assert_eq!(plain.body, "Just body text");
    }

    #[test]
    fn serialize_preserves_extra_frontmatter_and_body_formatting() {
        let raw = "---\nname: Old\ndescription: Old desc\ntags: [a, b]\nauthor: rabbit\nversion: 2\n---\n\nBody line 1\n\nBody line 2\n";
        let parsed = parse_persona_content(raw);
        assert_eq!(
            parsed.extra_lines,
            vec!["author: rabbit".to_string(), "version: 2".to_string()]
        );

        let serialized = serialize_persona_content(&PersonaContent {
            name: "New".into(),
            description: "New desc".into(),
            tags: vec!["x".into(), "y".into()],
            body: parsed.body.clone(),
            extra_lines: parsed.extra_lines.clone(),
        });
        assert_eq!(
            serialized,
            "---\nname: New\ndescription: New desc\ntags: [x, y]\nauthor: rabbit\nversion: 2\n---\n\nBody line 1\n\nBody line 2\n"
        );

        let round_trip = parse_persona_content(&serialized);
        assert_eq!(round_trip.name, "New");
        assert_eq!(round_trip.description, "New desc");
        assert_eq!(round_trip.tags, vec!["x", "y"]);
        assert_eq!(round_trip.body, parsed.body);
        assert_eq!(round_trip.extra_lines, vec!["author: rabbit", "version: 2"]);
    }

    #[test]
    fn parse_persona_tags_splits_forms_and_trims_empty_entries() {
        assert_eq!(parse_persona_tags(" a, b ，c , "), vec!["a", "b", "c"]);
        assert_eq!(
            parse_persona_tags("[default, companion]"),
            vec!["default", "companion"]
        );
        assert!(parse_persona_tags("").is_empty());
    }

    #[test]
    fn validate_persona_draft_requires_id_name_and_body() {
        let issues = validate_persona_draft(&PersonaValidationInput {
            id: " ".into(),
            name: String::new(),
            description: String::new(),
            tags: vec![],
            body: "\n ".into(),
            creating: true,
        });
        let pairs: Vec<(PersonaField, &'static str)> = issues
            .iter()
            .map(|issue| (issue.field, issue.key))
            .collect();
        assert_eq!(
            pairs,
            vec![
                (PersonaField::Id, "personaRequired"),
                (PersonaField::Name, "personaRequired"),
                (PersonaField::Body, "personaRequired"),
            ]
        );
    }

    #[test]
    fn validate_persona_draft_enforces_limits() {
        let valid = validate_persona_draft(&PersonaValidationInput {
            id: "ok_id-1".into(),
            name: "n".repeat(PERSONA_LIMITS.name),
            description: "d".repeat(PERSONA_LIMITS.description),
            tags: (0..PERSONA_LIMITS.tags).map(|i| format!("t{i}")).collect(),
            body: "b".repeat(PERSONA_LIMITS.body),
            creating: true,
        });
        assert!(valid.is_empty());

        let bad_id = validate_persona_draft(&PersonaValidationInput {
            id: "bad id!".into(),
            name: "Name".into(),
            description: String::new(),
            tags: vec![],
            body: "Body".into(),
            creating: true,
        });
        assert_eq!(
            triples(&bad_id),
            vec![(
                PersonaField::Id,
                "personaErrId",
                values(&[("max", "40")])
            )]
        );

        let existing_id = validate_persona_draft(&PersonaValidationInput {
            id: "legacy.dot".into(),
            name: "Name".into(),
            description: String::new(),
            tags: vec![],
            body: "Body".into(),
            creating: false,
        });
        assert!(existing_id.is_empty());

        let long_name = validate_persona_draft(&PersonaValidationInput {
            id: "id".into(),
            name: "n".repeat(PERSONA_LIMITS.name + 1),
            description: "d".repeat(PERSONA_LIMITS.description + 1),
            tags: vec!["t".repeat(PERSONA_LIMITS.tag + 1)],
            body: "b".repeat(PERSONA_LIMITS.body + 1),
            creating: true,
        });
        assert_eq!(
            triples(&long_name),
            vec![
                (
                    PersonaField::Name,
                    "personaErrNameMax",
                    values(&[("max", "40")])
                ),
                (
                    PersonaField::Description,
                    "personaErrDescriptionMax",
                    values(&[("max", "120")])
                ),
                (
                    PersonaField::Tags,
                    "personaErrTagMax",
                    values(&[("max", "20")])
                ),
                (
                    PersonaField::Body,
                    "personaErrBodyMax",
                    values(&[("max", "20000")])
                ),
            ]
        );

        let too_many = validate_persona_draft(&PersonaValidationInput {
            id: "id".into(),
            name: "Name".into(),
            description: String::new(),
            tags: (0..=PERSONA_LIMITS.tags).map(|i| format!("t{i}")).collect(),
            body: "Body".into(),
            creating: true,
        });
        assert_eq!(
            triples(&too_many),
            vec![(
                PersonaField::Tags,
                "personaErrTagsCount",
                values(&[("count", "8")])
            )]
        );
    }

    #[test]
    fn validation_issue_params_feed_placeholder_substitution() {
        let issues = validate_persona_draft(&PersonaValidationInput {
            id: "id".into(),
            name: "n".repeat(PERSONA_LIMITS.name + 1),
            ..Default::default()
        });
        let issue = issues
            .iter()
            .find(|issue| issue.key == "personaErrNameMax")
            .unwrap();
        let params = issue.params();
        let rendered = crate::i18n::tf(Locale::En, issue.key, &params);
        assert!(rendered.contains("40"));
    }

    #[test]
    fn all_persona_validation_keys_exist_in_every_locale() {
        let keys = [
            "personaName",
            "personaDescription",
            "personaTags",
            "personaTagsPlaceholder",
            "personaDescriptionHint",
            "personaTagsHint",
            "personaRequired",
            "personaErrId",
            "personaErrNameMax",
            "personaErrDescriptionMax",
            "personaErrTagsCount",
            "personaErrTagMax",
            "personaErrBodyMax",
        ];
        for locale in Locale::ALL {
            for key in keys {
                assert!(
                    dict(locale).contains_key(key),
                    "missing key {key} for {}",
                    locale.code()
                );
            }
        }
    }
}
