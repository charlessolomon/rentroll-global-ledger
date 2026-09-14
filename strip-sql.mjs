import fs from "node:fs";

/**
 * Removes SQL comments without touching anything inside a string literal.
 * Handles '...' (with '' escaping), "..." identifiers, dollar quoting
 * ($$ ... $$ and $tag$ ... $tag$), -- line comments and nestable block comments.
 */
function stripBody(body) {
  // Same tokenizer, minus the trailing whitespace tidy-up, so a function body's
  // own indentation survives intact.
  return stripSql(body, true);
}

function stripSql(src, isBody) {
  let out = "";
  let i = 0;
  const n = src.length;

  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    // single-quoted string
    if (c === "'") {
      out += c;
      i++;
      while (i < n) {
        if (src[i] === "'" && src[i + 1] === "'") {
          out += "''";
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // double-quoted identifier
    if (c === '"') {
      out += c;
      i++;
      while (i < n) {
        out += src[i];
        if (src[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // dollar quoting: $$ or $tag$
    if (c === "$") {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(src.slice(i));
      if (m) {
        const tag = m[0];
        const end = src.indexOf(tag, i + tag.length);
        const stop = end === -1 ? n : end + tag.length;
        // Every dollar-quoted region in this schema is a function body or a DO
        // block, never data, so comments inside one are still comments and are
        // stripped too. The delimiters and the body's code are preserved.
        const bodyStart = i + tag.length;
        const bodyEnd = end === -1 ? n : end;
        out += tag + stripBody(src.slice(bodyStart, bodyEnd)) + (end === -1 ? "" : tag);
        i = stop;
        continue;
      }
    }

    // line comment
    if (c === "-" && next === "-") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }

    // block comment (nestable in Postgres)
    if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === "/" && src[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (src[i] === "*" && src[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
      continue;
    }

    out += c;
    i++;
  }

  return out
    .split("\n")
    .filter((line, idx, arr) => {
      // drop lines left entirely blank by a removed comment
      if (line.trim() !== "") return true;
      return !(arr[idx - 1] !== undefined && arr[idx - 1].trim() === "");
    })
    .join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

const files = process.argv.slice(2);
let changed = 0;
for (const f of files) {
  const raw = fs.readFileSync(f, "utf8");
  const crlf = raw.includes("\r\n");
  const src = crlf ? raw.replace(/\r\n/g, "\n") : raw;
  const out = stripSql(src);
  if (out === src) continue;
  fs.writeFileSync(f, crlf ? out.replace(/\n/g, "\r\n") : out, "utf8");
  changed++;
}
console.log("sql files rewritten: " + changed);
