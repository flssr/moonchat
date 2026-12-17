import type { DictKey } from "../locale/index.js";

/** Mirrors the persona card limits enforced by the companion package. */
export const PERSONA_LIMITS = {
  id: 40,
  name: 40,
  description: 120,
  tag: 20,
  tags: 8,
  body: 20_000,
} as const;

export type PersonaField = "id" | "name" | "description" | "tags" | "body";

export interface PersonaContent {
  name: string;
  description: string;
  tags: string[];
  body: string;
  /** Frontmatter lines other than name/description/tags, kept verbatim. */
  extraLines: string[];
}

export interface PersonaValidationIssue {
  field: PersonaField;
  key: DictKey;
  values?: Record<string, string | number>;
}

export interface PersonaValidationInput {
  id: string;
  name: string;
  description: string;
  tags: string[];
  body: string;
  creating?: boolean;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parsePersonaTags(raw: string): string[] {
  return String(raw ?? "")
    .replace(/^\[|\]$/g, "")
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function parsePersonaContent(raw: string): PersonaContent {
  let text = String(raw ?? "").replace(/^\uFEFF/, "");
  const parsed: PersonaContent = {
    name: "",
    description: "",
    tags: [],
    body: "",
    extraLines: [],
  };
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (header) {
    for (const line of header[1].split(/\r?\n/)) {
      const match = line.match(/^(\w+):\s*(.*)$/);
      if (!match) {
        parsed.extraLines.push(line);
        continue;
      }
      const key = match[1];
      const value = match[2];
      if (key === "name") {
        parsed.name = unquote(value);
      } else if (key === "description") {
        parsed.description = unquote(value);
      } else if (key === "tags") {
        parsed.tags = parsePersonaTags(value);
      } else {
        parsed.extraLines.push(line);
      }
    }
    text = text.slice(header[0].length);
  }
  parsed.body = text.trim();
  return parsed;
}

function oneLine(value: string): string {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

export function serializePersonaContent(input: {
  name: string;
  description: string;
  tags: string | readonly string[];
  body: string;
  extraLines?: readonly string[];
}): string {
  const tags = (
    Array.isArray(input.tags)
      ? input.tags
      : parsePersonaTags(String(input.tags))
  )
    .map((tag) =>
      oneLine(tag)
        .replace(/[,[\]]/g, "")
        .trim(),
    )
    .filter(Boolean);
  const lines = [
    "---",
    `name: ${oneLine(input.name)}`,
    `description: ${oneLine(input.description)}`,
    `tags: [${tags.join(", ")}]`,
    ...(input.extraLines ?? []),
    "---",
    "",
    String(input.body ?? "").trim(),
    "",
  ];
  return lines.join("\n");
}

export function validatePersonaDraft(
  input: PersonaValidationInput,
): PersonaValidationIssue[] {
  const issues: PersonaValidationIssue[] = [];
  const id = input.id.trim();
  const name = input.name.trim();
  const description = input.description.trim();
  const body = input.body.trim();

  if (!id) {
    issues.push({ field: "id", key: "personaRequired" });
  } else if (
    input.creating &&
    (!/^[A-Za-z0-9_-]+$/.test(id) || id.length > PERSONA_LIMITS.id)
  ) {
    issues.push({
      field: "id",
      key: "personaErrId",
      values: { max: PERSONA_LIMITS.id },
    });
  }

  if (!name) {
    issues.push({ field: "name", key: "personaRequired" });
  } else if (name.length > PERSONA_LIMITS.name) {
    issues.push({
      field: "name",
      key: "personaErrNameMax",
      values: { max: PERSONA_LIMITS.name },
    });
  }

  if (description.length > PERSONA_LIMITS.description) {
    issues.push({
      field: "description",
      key: "personaErrDescriptionMax",
      values: { max: PERSONA_LIMITS.description },
    });
  }

  if (input.tags.length > PERSONA_LIMITS.tags) {
    issues.push({
      field: "tags",
      key: "personaErrTagsCount",
      values: { count: PERSONA_LIMITS.tags },
    });
  } else if (input.tags.some((tag) => tag.length > PERSONA_LIMITS.tag)) {
    issues.push({
      field: "tags",
      key: "personaErrTagMax",
      values: { max: PERSONA_LIMITS.tag },
    });
  }

  if (!body) {
    issues.push({ field: "body", key: "personaRequired" });
  } else if (body.length > PERSONA_LIMITS.body) {
    issues.push({
      field: "body",
      key: "personaErrBodyMax",
      values: { max: PERSONA_LIMITS.body },
    });
  }

  return issues;
}
