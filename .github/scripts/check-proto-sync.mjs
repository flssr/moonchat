import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanJsSource } from "./js-lexer.mjs";

const CANONICAL_PROTO = "backend/mondchat-common/src/main/proto/ws.proto";
const DART_PROTO_DIR = "desktop/lib/dispatch/proto";
const JK_PROTO_TS = "apps/jadekaninchen/packages/core/src/transport/proto.ts";
const JK_DISPATCH_TS =
  "apps/jadekaninchen/packages/core/src/transport/dispatch-client.ts";

const SKIPPED_DIRS = new Set([
  ".git",
  ".dart_tool",
  ".gradle",
  ".idea",
  ".pnpm-store",
  "node_modules",
  "dist",
  "dist_electron",
  "build",
  "release",
  "coverage",
  "staged-resources",
  "target",
]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

export function snakeToCamel(name) {
  return name.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function stripProtoComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function findMatchingBrace(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Parses top-level proto3 messages (including oneof fields) and enums from ws.proto.
 */
export function parseProtoSchema(source) {
  const clean = stripProtoComments(source);
  const messages = new Map();
  const enums = new Map();
  const headerRe = /\b(message|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;

  let i = 0;
  while (i < clean.length) {
    headerRe.lastIndex = i;
    const match = headerRe.exec(clean);
    if (!match) break;

    const kind = match[1];
    const name = match[2];
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingBrace(clean, openIdx);
    if (closeIdx < 0) {
      throw new Error(`Unclosed ${kind} block: ${name}`);
    }
    const body = clean.slice(openIdx + 1, closeIdx);

    if (kind === "message") {
      const fields = new Map();
      // Remove oneof wrapper tokens while preserving their inner field declarations.
      const flattened = body.replace(
        /\boneof\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/g,
        "",
      );
      const fieldRe =
        /(?:^|[;}\s])(?:(?:optional|repeated)\s+)?(?:map\s*<[^>]+>|[A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)\s*(?:\[[^\]]*\])?\s*;/g;
      for (const fm of flattened.matchAll(fieldRe)) {
        fields.set(fm[1], Number(fm[2]));
      }
      messages.set(name, fields);
    } else {
      const values = new Map();
      const valRe =
        /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(-?\d+)\s*(?:\[[^\]]*\])?\s*;/g;
      for (const vm of body.matchAll(valRe)) {
        values.set(vm[1], Number(vm[2]));
      }
      enums.set(name, values);
    }

    i = closeIdx + 1;
  }

  return { messages, enums };
}

/**
 * Parses GeneratedMessage classes and ProtobufEnum classes from protoc-gen-dart output.
 */
export function parseDartProto(sources) {
  const messages = new Map();
  const enums = new Map();

  for (const source of sources) {
    const classRe =
      /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\s+extends\s+\$pb\.(GeneratedMessage|ProtobufEnum)\s*\{/g;
    for (const match of source.matchAll(classRe)) {
      const name = match[1];
      const base = match[2];
      const openIdx = match.index + match[0].length - 1;
      const closeIdx = findMatchingBrace(source, openIdx);
      if (closeIdx < 0) continue;
      const body = source.slice(openIdx + 1, closeIdx);

      if (base === "GeneratedMessage") {
        const fields = new Map();
        const builderIdx = body.indexOf("BuilderInfo(");
        if (builderIdx >= 0) {
          const builderEnd = body.indexOf(";", builderIdx);
          const builderBlock =
            builderEnd >= 0
              ? body.slice(builderIdx, builderEnd)
              : body.slice(builderIdx);
          const fieldRe =
            /\.\.[A-Za-z0-9_]+(?:<[^>]+>)?\(\s*(\d+)\s*,\s*(?:_omitFieldNames\s*\?\s*''\s*:\s*)?'([^']+)'/g;
          for (const fm of builderBlock.matchAll(fieldRe)) {
            fields.set(fm[2], Number(fm[1]));
          }
        }
        messages.set(name, fields);
      } else {
        const values = new Map();
        const valRe = new RegExp(
          `static\\s+const\\s+${name}\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*${name}\\._\\(\\s*(-?\\d+)`,
          "g",
        );
        for (const vm of body.matchAll(valRe)) {
          values.set(vm[1], Number(vm[2]));
        }
        enums.set(name, values);
      }
    }
  }

  return { messages, enums };
}

export function compareDartWithProto(proto, dart) {
  const errors = [];

  for (const [msgName, protoFields] of proto.messages) {
    const dartFields = dart.messages.get(msgName);
    if (!dartFields) {
      errors.push(
        `Flutter (${DART_PROTO_DIR}): missing message ${msgName}. Regenerate ws.pb.dart from ${CANONICAL_PROTO}.`,
      );
      continue;
    }
    const expectedCamel = new Map();
    for (const [snake, tag] of protoFields) {
      const camel = snakeToCamel(snake);
      expectedCamel.set(camel, { snake, tag });
      const dartTag = dartFields.get(camel);
      if (dartTag === undefined) {
        errors.push(
          `Flutter (${DART_PROTO_DIR}): message ${msgName} is missing field ${snake} (Dart '${camel}', tag ${tag}).`,
        );
      } else if (dartTag !== tag) {
        errors.push(
          `Flutter (${DART_PROTO_DIR}): message ${msgName}.${snake} tag mismatch (proto=${tag}, dart=${dartTag}).`,
        );
      }
    }
    for (const [camel, dartTag] of dartFields) {
      if (!expectedCamel.has(camel)) {
        errors.push(
          `Flutter (${DART_PROTO_DIR}): message ${msgName} has stale extra field '${camel}' (tag ${dartTag}).`,
        );
      }
    }
  }

  for (const msgName of dart.messages.keys()) {
    if (!proto.messages.has(msgName)) {
      errors.push(
        `Flutter (${DART_PROTO_DIR}): stale extra message ${msgName} not present in ${CANONICAL_PROTO}.`,
      );
    }
  }

  for (const [enumName, protoValues] of proto.enums) {
    const dartValues = dart.enums.get(enumName);
    if (!dartValues) {
      errors.push(
        `Flutter (${DART_PROTO_DIR}): missing enum ${enumName}. Regenerate Dart protobuf bindings.`,
      );
      continue;
    }
    for (const [valName, num] of protoValues) {
      const dartNum = dartValues.get(valName);
      if (dartNum === undefined) {
        errors.push(
          `Flutter (${DART_PROTO_DIR}): enum ${enumName} is missing value ${valName}=${num}.`,
        );
      } else if (dartNum !== num) {
        errors.push(
          `Flutter (${DART_PROTO_DIR}): enum ${enumName}.${valName} value mismatch (proto=${num}, dart=${dartNum}).`,
        );
      }
    }
    for (const [valName, dartNum] of dartValues) {
      if (!protoValues.has(valName)) {
        errors.push(
          `Flutter (${DART_PROTO_DIR}): enum ${enumName} has stale extra value ${valName}=${dartNum}.`,
        );
      }
    }
  }

  for (const enumName of dart.enums.keys()) {
    if (!proto.enums.has(enumName)) {
      errors.push(
        `Flutter (${DART_PROTO_DIR}): stale extra enum ${enumName} not present in ${CANONICAL_PROTO}.`,
      );
    }
  }

  return errors;
}

/**
 * Jadekaninchen loads ws.proto directly via protobufjs, so verify it still resolves
 * the canonical proto path (in string literals, not comments) and references every
 * proto field and enum value in its comment-stripped transport layer.
 */
export function compareJadekaninchenWithProto(proto, protoTs, dispatchTs) {
  const errors = [];
  const protoLex = scanJsSource(protoTs);
  const dispatchLex = scanJsSource(dispatchTs);
  const protoStrings = protoLex.stringTokens.map((t) => t.value);
  const hasProtoString = (needle) =>
    protoStrings.some((s) => s.includes(needle));

  if (
    !hasProtoString("mondchat-common") ||
    !hasProtoString("ws.proto") ||
    !hasProtoString("mondchat.ws.ClientFrame") ||
    !hasProtoString("mondchat.ws.ServerFrame")
  ) {
    errors.push(
      `Jadekaninchen (${JK_PROTO_TS}): must load ${CANONICAL_PROTO} via protobufjs and look up ClientFrame/ServerFrame.`,
    );
  }

  const combinedCode = `${protoLex.code}\n${dispatchLex.code}`;
  const combinedStrings = [
    ...protoLex.stringTokens.map((t) => t.value),
    ...dispatchLex.stringTokens.map((t) => t.value),
  ];
  for (const [msgName, protoFields] of proto.messages) {
    for (const [snake, tag] of protoFields) {
      const camel = snakeToCamel(snake);
      const camelRe = new RegExp(`\\b${camel}\\b`);
      const snakeRe = new RegExp(`\\b${snake}\\b`);
      if (!camelRe.test(combinedCode) && !snakeRe.test(combinedCode)) {
        errors.push(
          `Jadekaninchen (${JK_PROTO_TS} / ${JK_DISPATCH_TS}): field ${msgName}.${snake} (camelCase '${camel}', tag ${tag}) is not referenced. Update proto.ts or dispatch-client.ts to handle it.`,
        );
      }
    }
  }

  for (const [enumName, protoValues] of proto.enums) {
    for (const [valName, num] of protoValues) {
      const valRe = new RegExp(`\\b${valName}\\b`);
      if (!valRe.test(combinedCode) && !combinedStrings.includes(valName)) {
        errors.push(
          `Jadekaninchen (${JK_PROTO_TS} / ${JK_DISPATCH_TS}): enum value ${enumName}.${valName}=${num} is not referenced.`,
        );
      }
    }
  }

  return errors;
}

function findWsProtoFiles(dir, root, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findWsProtoFiles(full, root, out);
    } else if (entry.isFile() && entry.name === "ws.proto") {
      out.push(toPosix(path.relative(root, full)));
    }
  }
}

export function runProtoSyncCheck(root) {
  const errors = [];
  const found = [];
  findWsProtoFiles(root, root, found);
  found.sort();

  if (found.length !== 1 || found[0] !== CANONICAL_PROTO) {
    errors.push(
      `Expected exactly one ws.proto at ${CANONICAL_PROTO}, found: ${found.length ? found.join(", ") : "(none)"}. Remove duplicate copies.`,
    );
    return { errors, messageCount: 0, fieldCount: 0 };
  }

  const protoSrc = fs.readFileSync(path.join(root, CANONICAL_PROTO), "utf8");
  const proto = parseProtoSchema(protoSrc);

  const dartDir = path.join(root, DART_PROTO_DIR);
  const dartFiles = fs.existsSync(dartDir)
    ? fs
        .readdirSync(dartDir)
        .filter((f) => /^ws\.pb.*\.dart$/.test(f))
        .sort()
    : [];
  if (dartFiles.length === 0) {
    errors.push(
      `Flutter (${DART_PROTO_DIR}): no ws.pb*.dart files found. Regenerate from ${CANONICAL_PROTO}.`,
    );
  } else {
    const dartSources = dartFiles.map((f) =>
      fs.readFileSync(path.join(dartDir, f), "utf8"),
    );
    const dart = parseDartProto(dartSources);
    errors.push(...compareDartWithProto(proto, dart));
  }

  const protoTsPath = path.join(root, JK_PROTO_TS);
  const dispatchTsPath = path.join(root, JK_DISPATCH_TS);
  if (!fs.existsSync(protoTsPath) || !fs.existsSync(dispatchTsPath)) {
    errors.push(
      `Jadekaninchen: expected ${JK_PROTO_TS} and ${JK_DISPATCH_TS} to exist.`,
    );
  } else {
    const protoTs = fs.readFileSync(protoTsPath, "utf8");
    const dispatchTs = fs.readFileSync(dispatchTsPath, "utf8");
    errors.push(...compareJadekaninchenWithProto(proto, protoTs, dispatchTs));
  }

  let fieldCount = 0;
  for (const fields of proto.messages.values()) fieldCount += fields.size;
  return { errors, messageCount: proto.messages.size, fieldCount };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  const { errors, messageCount, fieldCount } = runProtoSyncCheck(root);
  if (errors.length > 0) {
    for (const err of errors) console.error(err);
    console.error(`proto sync check failed (${errors.length} issue(s))`);
    process.exit(1);
  }
  console.log(
    `proto sync check passed (${messageCount} messages, ${fieldCount} fields verified across proto/Flutter/Jadekaninchen)`,
  );
}
