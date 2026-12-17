const REGEX_PRECEDING_KEYWORDS = new Set([
  "await",
  "case",
  "default",
  "delete",
  "do",
  "else",
  "export",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["for", "if", "while", "with"]);

function unescapeJsString(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "v":
        out += "\v";
        break;
      case "0":
        out += "\0";
        break;
      case "\n":
        break;
      case "\r":
        if (raw[i + 1] === "\n") i += 1;
        break;
      case "x": {
        const hex = raw.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 2;
        } else {
          out += next;
        }
        break;
      }
      case "u": {
        if (raw[i + 1] === "{") {
          const close = raw.indexOf("}", i + 2);
          const hex = close > i + 2 ? raw.slice(i + 2, close) : "";
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            out += String.fromCodePoint(Number.parseInt(hex, 16));
            i = close;
            break;
          }
        }
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          out += next;
        }
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

function isIdentStart(ch) {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Peeks ahead on the same line to verify whether `/` opens a syntactically closed
 * JS regex literal. Returns the index right after the closing `/` and flags, or -1.
 */
function matchRegexLiteral(source, start) {
  const n = source.length;
  let i = start + 1;
  let inClass = false;
  while (i < n) {
    const ch = source[i];
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === "\\") {
      if (i + 1 >= n || source[i + 1] === "\n" || source[i + 1] === "\r") {
        return -1;
      }
      i += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "/") {
      i += 1;
      while (i < n && /[a-zA-Z]/.test(source[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * Lexes JS/TS source into an equal-length, newline-preserving `code` string
 * (comments, string literals, template literals, and regex literals blanked to spaces),
 * along with `comments`, `commentLines`, `stringTokens`, and structural `tokens`.
 */
export function scanJsSource(source, { isJsx = false } = {}) {
  const n = source.length;
  const codeChars = [];
  const comments = [];
  const commentLines = new Map();
  const stringTokens = [];
  const tokens = [];
  const braceStack = [];
  const parenStack = [];
  const templateStack = [];
  let i = 0;
  let line = 1;
  let expectRegex = true;
  let lastWord = "";
  let inJsxClosingTag = false;
  let unterminated = false;

  const pushBlank = (ch) => {
    codeChars.push(ch === "\n" ? "\n" : " ");
    if (ch === "\n") line += 1;
  };

  const pushCode = (ch) => {
    codeChars.push(ch);
    if (ch === "\n") line += 1;
  };

  const recordCommentLine = (ln, text) => {
    const prev = commentLines.get(ln);
    commentLines.set(ln, prev ? `${prev} ${text}` : text);
  };

  const scanTemplateChunk = (tpl) => {
    let rawChunk = "";
    while (i < n) {
      const ch = source[i];
      if (ch === "\\") {
        rawChunk += ch;
        pushBlank(ch);
        i += 1;
        if (i < n) {
          rawChunk += source[i];
          pushBlank(source[i]);
          i += 1;
        } else {
          unterminated = true;
        }
        continue;
      }
      if (ch === "$" && source[i + 1] === "{") {
        tpl.hasInterpolation = true;
        tpl.raw += rawChunk;
        pushBlank(ch);
        pushBlank("{");
        i += 2;
        braceStack.push({ kind: "templateExpr", isBlock: false });
        expectRegex = true;
        lastWord = "";
        return;
      }
      if (ch === "`") {
        tpl.raw += rawChunk;
        pushBlank(ch);
        i += 1;
        templateStack.pop();
        if (!tpl.hasInterpolation) {
          const tok = {
            kind: "string",
            start: tpl.start,
            end: i,
            line: tpl.line,
            quote: "`",
            value: unescapeJsString(tpl.raw),
          };
          stringTokens.push(tok);
          tokens.push(tok);
        } else {
          tokens.push({
            kind: "template",
            start: tpl.start,
            end: i,
            line: tpl.line,
          });
        }
        expectRegex = false;
        lastWord = "";
        return;
      }
      rawChunk += ch;
      pushBlank(ch);
      i += 1;
    }
    unterminated = true;
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      const startLine = line;
      const start = i;
      let text = "";
      while (i < n && source[i] !== "\n") {
        text += source[i];
        pushBlank(source[i]);
        i += 1;
      }
      comments.push({ line: startLine, start, end: i, text });
      recordCommentLine(startLine, text.slice(2));
      continue;
    }

    if (ch === "/" && next === "*") {
      const startLine = line;
      const start = i;
      let text = "/*";
      pushBlank("/");
      pushBlank("*");
      i += 2;
      let curLineText = "";
      let curLine = line;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        const c = source[i];
        text += c;
        if (c === "\n") {
          recordCommentLine(curLine, curLineText);
          curLineText = "";
          pushBlank(c);
          curLine = line;
        } else {
          curLineText += c;
          pushBlank(c);
        }
        i += 1;
      }
      if (curLineText.length > 0) recordCommentLine(curLine, curLineText);
      if (i < n) {
        text += "*/";
        pushBlank("*");
        pushBlank("/");
        i += 2;
      } else {
        unterminated = true;
      }
      comments.push({ line: startLine, start, end: i, text });
      continue;
    }

    // Avoid treating TSX closing tags (`</Tag>`) as regex openers.
    if (isJsx && ch === "<" && next === "/") {
      const start = i;
      const startLine = line;
      pushCode("<");
      pushCode("/");
      i += 2;
      tokens.push({
        kind: "punct",
        value: "</",
        start,
        end: i,
        line: startLine,
      });
      inJsxClosingTag = true;
      expectRegex = false;
      lastWord = "";
      continue;
    }

    if (ch === '"' || ch === "'") {
      // Single-line JS/TS string literals cannot cross an unescaped newline; guard against JSX text apostrophes.
      const start = i;
      const startLine = line;
      let raw = "";
      pushBlank(ch);
      i += 1;
      let closed = false;
      while (i < n) {
        const c = source[i];
        if (c === "\\") {
          raw += c;
          pushBlank(c);
          i += 1;
          if (i < n) {
            raw += source[i];
            pushBlank(source[i]);
            i += 1;
          }
          continue;
        }
        if (c === ch) {
          pushBlank(c);
          i += 1;
          closed = true;
          break;
        }
        if (isJsx && c === "\n") {
          break;
        }
        raw += c;
        pushBlank(c);
        i += 1;
      }
      if (closed) {
        const tok = {
          kind: "string",
          start,
          end: i,
          line: startLine,
          quote: ch,
          value: unescapeJsString(raw),
        };
        stringTokens.push(tok);
        tokens.push(tok);
        expectRegex = false;
      } else if (!isJsx) {
        unterminated = true;
      }
      lastWord = "";
      continue;
    }

    if (ch === "`") {
      const tpl = { start: i, line, hasInterpolation: false, raw: "" };
      templateStack.push(tpl);
      pushBlank(ch);
      i += 1;
      scanTemplateChunk(tpl);
      continue;
    }

    if (ch === "/" && expectRegex && !inJsxClosingTag) {
      const regexEnd = matchRegexLiteral(source, i);
      if (regexEnd > 0) {
        const start = i;
        const startLine = line;
        while (i < regexEnd) {
          pushBlank(source[i]);
          i += 1;
        }
        tokens.push({ kind: "regex", start, end: i, line: startLine });
        expectRegex = false;
        lastWord = "";
        continue;
      }
    }

    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\r" ||
      ch === "\n" ||
      ch === "\f" ||
      ch === "\v"
    ) {
      pushCode(ch);
      i += 1;
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      while (i < n && isIdentPart(source[i])) {
        pushCode(source[i]);
        i += 1;
      }
      const value = source.slice(start, i);
      tokens.push({ kind: "ident", value, start, end: i, line: startLine });
      expectRegex = REGEX_PRECEDING_KEYWORDS.has(value);
      lastWord = value;
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      const start = i;
      const startLine = line;
      while (i < n && /[0-9a-fA-FxXoObBn._]/.test(source[i])) {
        pushCode(source[i]);
        i += 1;
      }
      tokens.push({
        kind: "number",
        value: source.slice(start, i),
        start,
        end: i,
        line: startLine,
      });
      expectRegex = false;
      lastWord = "";
      continue;
    }

    const start = i;
    const startLine = line;
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);

    if (ch === "{") {
      pushCode(ch);
      i += 1;
      braceStack.push({
        kind: "brace",
        isBlock:
          !expectRegex ||
          lastWord === "else" ||
          lastWord === "do" ||
          lastWord === "try" ||
          lastWord === "finally" ||
          lastWord === "export",
      });
      tokens.push({
        kind: "punct",
        value: "{",
        start,
        end: i,
        line: startLine,
      });
      expectRegex = true;
      lastWord = "";
      continue;
    }

    if (ch === "}") {
      const top = braceStack.pop();
      if (top && top.kind === "templateExpr") {
        pushBlank(ch);
        i += 1;
        const tpl = templateStack[templateStack.length - 1];
        if (tpl) scanTemplateChunk(tpl);
        continue;
      }
      pushCode(ch);
      i += 1;
      tokens.push({
        kind: "punct",
        value: "}",
        start,
        end: i,
        line: startLine,
      });
      expectRegex = top ? top.isBlock : true;
      lastWord = "";
      continue;
    }

    if (ch === "(") {
      pushCode(ch);
      i += 1;
      parenStack.push(CONTROL_PAREN_KEYWORDS.has(lastWord));
      tokens.push({
        kind: "punct",
        value: "(",
        start,
        end: i,
        line: startLine,
      });
      expectRegex = true;
      lastWord = "";
      continue;
    }

    if (ch === ")") {
      pushCode(ch);
      i += 1;
      const isControl = parenStack.pop() ?? false;
      tokens.push({
        kind: "punct",
        value: ")",
        start,
        end: i,
        line: startLine,
      });
      expectRegex = isControl;
      lastWord = "";
      continue;
    }

    if (ch === "[" || ch === "," || ch === ";" || ch === ":" || ch === "?") {
      pushCode(ch);
      i += 1;
      tokens.push({ kind: "punct", value: ch, start, end: i, line: startLine });
      expectRegex = true;
      lastWord = "";
      continue;
    }

    if (ch === "]") {
      pushCode(ch);
      i += 1;
      tokens.push({
        kind: "punct",
        value: "]",
        start,
        end: i,
        line: startLine,
      });
      expectRegex = false;
      lastWord = "";
      continue;
    }

    if (
      three === "..." ||
      three === "===" ||
      three === "!==" ||
      three === ">>>" ||
      three === "&&=" ||
      three === "||=" ||
      three === "??="
    ) {
      for (let k = 0; k < 3; k += 1) pushCode(source[i + k]);
      i += 3;
      tokens.push({
        kind: "punct",
        value: three,
        start,
        end: i,
        line: startLine,
      });
      expectRegex = true;
      lastWord = "";
      continue;
    }

    if (
      two === "=>" ||
      two === "&&" ||
      two === "||" ||
      two === "??" ||
      two === "==" ||
      two === "!=" ||
      two === "<=" ||
      two === ">=" ||
      two === "+=" ||
      two === "-=" ||
      two === "*=" ||
      two === "/=" ||
      two === "%=" ||
      two === "**" ||
      two === "<<" ||
      two === ">>" ||
      two === "?."
    ) {
      pushCode(source[i]);
      pushCode(source[i + 1]);
      i += 2;
      tokens.push({
        kind: "punct",
        value: two,
        start,
        end: i,
        line: startLine,
      });
      expectRegex = two !== "?.";
      lastWord = "";
      continue;
    }

    if (two === "++" || two === "--") {
      pushCode(source[i]);
      pushCode(source[i + 1]);
      i += 2;
      tokens.push({
        kind: "punct",
        value: two,
        start,
        end: i,
        line: startLine,
      });
      lastWord = "";
      continue;
    }

    if (ch === ">" && inJsxClosingTag) {
      inJsxClosingTag = false;
    }

    pushCode(ch);
    i += 1;
    tokens.push({ kind: "punct", value: ch, start, end: i, line: startLine });
    expectRegex = ch !== "." && !(isJsx && ch === ">");
    lastWord = "";
  }

  return {
    code: codeChars.join(""),
    comments,
    commentLines,
    stringTokens,
    tokens,
    unterminated: unterminated || templateStack.length > 0,
  };
}
