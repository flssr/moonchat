import assert from "node:assert/strict";
import test from "node:test";
import {
  parsePersonaContent,
  parsePersonaTags,
  PERSONA_LIMITS,
  serializePersonaContent,
  validatePersonaDraft,
} from "../lib/persona-model.ts";
import { DICTS } from "../locale/index.ts";

test("parsePersonaContent reads YAML frontmatter fields and keeps the body", () => {
  const raw = `---
name: Jadekaninchen
description: Default companion persona
tags: [default, companion]
---

You are Jadekaninchen.

## Boundaries
- Stay honest.
`;
  const parsed = parsePersonaContent(raw);
  assert.equal(parsed.name, "Jadekaninchen");
  assert.equal(parsed.description, "Default companion persona");
  assert.deepEqual(parsed.tags, ["default", "companion"]);
  assert.equal(
    parsed.body,
    "You are Jadekaninchen.\n\n## Boundaries\n- Stay honest.",
  );
  assert.deepEqual(parsed.extraLines, []);
});

test("parsePersonaContent handles BOM, CRLF, quoted values, and no frontmatter", () => {
  const parsed = parsePersonaContent(
    `\uFEFF---\r\nname: "玉兔"\r\ndescription: '伙伴'\r\ntags: [默认，伙伴]\r\n---\r\n\r\n正文\r\n`,
  );
  assert.equal(parsed.name, "玉兔");
  assert.equal(parsed.description, "伙伴");
  assert.deepEqual(parsed.tags, ["默认", "伙伴"]);
  assert.equal(parsed.body, "正文");

  const plain = parsePersonaContent("Just body text\n");
  assert.equal(plain.name, "");
  assert.equal(plain.description, "");
  assert.deepEqual(plain.tags, []);
  assert.equal(plain.body, "Just body text");
});

test("serializePersonaContent preserves unknown frontmatter lines and body formatting", () => {
  const raw = `---
name: Old
description: Old desc
tags: [a, b]
author: rabbit
version: 2
---

Body line 1

Body line 2
`;
  const parsed = parsePersonaContent(raw);
  assert.deepEqual(parsed.extraLines, ["author: rabbit", "version: 2"]);

  const serialized = serializePersonaContent({
    name: "New",
    description: "New desc",
    tags: ["x", "y"],
    body: parsed.body,
    extraLines: parsed.extraLines,
  });
  assert.equal(
    serialized,
    `---
name: New
description: New desc
tags: [x, y]
author: rabbit
version: 2
---

Body line 1

Body line 2
`,
  );

  const roundTrip = parsePersonaContent(serialized);
  assert.equal(roundTrip.name, "New");
  assert.equal(roundTrip.description, "New desc");
  assert.deepEqual(roundTrip.tags, ["x", "y"]);
  assert.equal(roundTrip.body, parsed.body);
  assert.deepEqual(roundTrip.extraLines, ["author: rabbit", "version: 2"]);
});

test("parsePersonaTags splits comma forms and trims empty entries", () => {
  assert.deepEqual(parsePersonaTags(" a, b ，c , "), ["a", "b", "c"]);
  assert.deepEqual(parsePersonaTags("[default, companion]"), [
    "default",
    "companion",
  ]);
  assert.deepEqual(parsePersonaTags(""), []);
});

test("validatePersonaDraft requires ID, name, and body", () => {
  const issues = validatePersonaDraft({
    id: " ",
    name: "",
    description: "",
    tags: [],
    body: "\n ",
    creating: true,
  });
  assert.deepEqual(
    issues.map((issue) => [issue.field, issue.key]),
    [
      ["id", "personaRequired"],
      ["name", "personaRequired"],
      ["body", "personaRequired"],
    ],
  );
});

test("validatePersonaDraft enforces ID, name, description, tag, and body limits", () => {
  const valid = validatePersonaDraft({
    id: "ok_id-1",
    name: "n".repeat(PERSONA_LIMITS.name),
    description: "d".repeat(PERSONA_LIMITS.description),
    tags: Array.from({ length: PERSONA_LIMITS.tags }, (_, i) => `t${i}`),
    body: "b".repeat(PERSONA_LIMITS.body),
    creating: true,
  });
  assert.deepEqual(valid, []);

  const badId = validatePersonaDraft({
    id: "bad id!",
    name: "Name",
    description: "",
    tags: [],
    body: "Body",
    creating: true,
  });
  assert.deepEqual(
    badId.map((issue) => [issue.field, issue.key, issue.values]),
    [["id", "personaErrId", { max: PERSONA_LIMITS.id }]],
  );

  const existingId = validatePersonaDraft({
    id: "legacy.dot",
    name: "Name",
    description: "",
    tags: [],
    body: "Body",
    creating: false,
  });
  assert.deepEqual(existingId, []);

  const longName = validatePersonaDraft({
    id: "id",
    name: "n".repeat(PERSONA_LIMITS.name + 1),
    description: "d".repeat(PERSONA_LIMITS.description + 1),
    tags: ["t".repeat(PERSONA_LIMITS.tag + 1)],
    body: "b".repeat(PERSONA_LIMITS.body + 1),
    creating: true,
  });
  assert.deepEqual(
    longName.map((issue) => [issue.field, issue.key, issue.values]),
    [
      ["name", "personaErrNameMax", { max: PERSONA_LIMITS.name }],
      [
        "description",
        "personaErrDescriptionMax",
        { max: PERSONA_LIMITS.description },
      ],
      ["tags", "personaErrTagMax", { max: PERSONA_LIMITS.tag }],
      ["body", "personaErrBodyMax", { max: PERSONA_LIMITS.body }],
    ],
  );

  const tooManyTags = validatePersonaDraft({
    id: "id",
    name: "Name",
    description: "",
    tags: Array.from({ length: PERSONA_LIMITS.tags + 1 }, (_, i) => `t${i}`),
    body: "Body",
    creating: true,
  });
  assert.deepEqual(
    tooManyTags.map((issue) => [issue.field, issue.key, issue.values]),
    [["tags", "personaErrTagsCount", { count: PERSONA_LIMITS.tags }]],
  );
});

test("all persona validation keys exist in every locale dictionary", () => {
  const keys = [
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
  ] as const;
  for (const dict of Object.values(DICTS)) {
    for (const key of keys) {
      assert.ok(key in dict, `missing key ${key}`);
    }
  }
});
