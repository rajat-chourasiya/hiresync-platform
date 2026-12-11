/**
 * Gemini sometimes emits literal newlines/tabs inside JSON string values
 * even with responseMimeType:'application/json' — which is invalid JSON.
 * This scanner walks char-by-char, tracks whether we are inside a JSON string,
 * and escapes any bare control characters it finds there.
 */
export function sanitizeJsonControlChars(raw: string): string {
  let inString = false;
  let escaped = false;
  let result = '';

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];

    if (escaped) {
      result += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\' && inString) {
      result += ch;
      escaped = true;
      continue;
    }

    if (ch === '"') {
      inString = !inString;
      result += ch;
      continue;
    }

    if (inString) {
      if (ch === '\n') { result += '\\n'; continue; }
      if (ch === '\r') { result += '\\r'; continue; }
      if (ch === '\t') { result += '\\t'; continue; }
      if (ch === '\b') { result += '\\b'; continue; }
      if (ch === '\f') { result += '\\f'; continue; }
    }

    result += ch;
  }

  return result;
}

/**
 * Strips markdown fences, escapes bare control chars inside string literals,
 * and falls back to extracting the outermost JSON object/array.
 */
export function parseAiJson(raw: string): any {
  const stripped = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  try {
    return JSON.parse(sanitizeJsonControlChars(stripped));
  } catch {
    const objStart = raw.indexOf('{');
    const objEnd = raw.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) {
      return JSON.parse(sanitizeJsonControlChars(raw.slice(objStart, objEnd + 1)));
    }
    const arrStart = raw.indexOf('[');
    const arrEnd = raw.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      return JSON.parse(sanitizeJsonControlChars(raw.slice(arrStart, arrEnd + 1)));
    }
    throw new Error('Unable to parse AI JSON output');
  }
}
