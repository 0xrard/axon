// Parsing for Gno vm/qeval results.
//
// The chain answers an abci_query to "vm/qeval" with a base64 payload
// whose decoded text is a Gno value tuple, e.g.
//   ("[{\"id\":1}]" string)
//   (42 int)
//   (true bool)
// This module turns that payload into a plain JS value: the unescaped
// string for string results, a number for ints, a boolean for bools.

export function parseQevalData(b64: string): string | number | boolean {
  const text = Buffer.from(b64, "base64").toString("utf8").trim();
  if (!text.startsWith("(") || !text.endsWith(")")) {
    throw new Error("unexpected qeval payload shape");
  }
  const inner = text.slice(1, -1);
  if (inner.startsWith('"')) {
    return unescapeGoString(inner);
  }
  const sp = inner.lastIndexOf(" ");
  const raw = sp >= 0 ? inner.slice(0, sp) : inner;
  const typ = sp >= 0 ? inner.slice(sp + 1) : "";
  if (typ === "bool") return raw === "true";
  const n = Number(raw);
  if (Number.isFinite(n)) return n;
  return raw;
}

// Unescape a Go double-quoted string literal (including its quotes).
export function unescapeGoString(lit: string): string {
  if (lit.length < 2 || !lit.startsWith('"')) {
    throw new Error("not a quoted string");
  }
  let out = "";
  for (let i = 1; i < lit.length; i++) {
    const c = lit[i];
    if (c === '"') break; // closing quote
    if (c !== "\\") {
      out += c;
      continue;
    }
    const e = lit[++i];
    switch (e) {
      case "n": out += "\n"; break;
      case "r": out += "\r"; break;
      case "t": out += "\t"; break;
      case "\\": out += "\\"; break;
      case '"': out += '"'; break;
      case "'": out += "'"; break;
      case "x": {
        out += String.fromCharCode(parseInt(lit.slice(i + 1, i + 3), 16));
        i += 2;
        break;
      }
      case "u": {
        out += String.fromCharCode(parseInt(lit.slice(i + 1, i + 5), 16));
        i += 4;
        break;
      }
      default:
        out += e ?? "";
    }
  }
  return out;
}
