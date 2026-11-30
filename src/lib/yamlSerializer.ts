export type CodeTokenKind =
  | 'plain'
  | 'key'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'punctuation'
  | 'comment';

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

const YAML_SPECIAL_SCALAR =
  /^(?:true|false|yes|no|on|off|null|~|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+)$/i;

function needsYamlQuotes(str: string): boolean {
  if (str === '') return true;
  if (/^\s|\s$/.test(str)) return true;
  if (YAML_SPECIAL_SCALAR.test(str)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(str)) return true;
  if (/:\s|\s#|[\t\r]/.test(str)) return true;
  if (str.endsWith(':')) return true;
  return false;
}

function formatYamlScalar(value: unknown, indent: number): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const str = String(value);

  if (str.includes('\n')) {
    const pad = ' '.repeat(indent + 2);
    const hasTrailingNewline = str.endsWith('\n');
    const body = hasTrailingNewline ? str.slice(0, -1) : str;
    const header = hasTrailingNewline ? '|' : '|-';
    const indented = body
      .split('\n')
      .map((line) => (line === '' ? '' : `${pad}${line}`))
      .join('\n');
    return `${header}\n${indented}`;
  }

  if (needsYamlQuotes(str)) {
    return JSON.stringify(str);
  }
  return str;
}

function serializeYamlValue(value: unknown, indent: number): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return formatYamlScalar(value, indent);

  const pad = ' '.repeat(indent);

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const lines: string[] = [];
    for (const item of value) {
      if (item === null || item === undefined || typeof item !== 'object') {
        lines.push(`${pad}- ${formatYamlScalar(item, indent + 2)}`);
      } else if (Array.isArray(item)) {
        if (item.length === 0) {
          lines.push(`${pad}- []`);
        } else {
          lines.push(`${pad}-`);
          lines.push(serializeYamlValue(item, indent + 2));
        }
      } else {
        const entries = Object.entries(item as Record<string, unknown>).filter(
          ([, v]) => v !== undefined,
        );
        if (entries.length === 0) {
          lines.push(`${pad}- {}`);
        } else {
          entries.forEach(([k, v], idx) => {
            const keyStr = needsYamlQuotes(k) ? JSON.stringify(k) : k;
            const prefix = idx === 0 ? `${pad}- ` : `${pad}  `;
            if (v !== null && typeof v === 'object') {
              const isEmptyObj = !Array.isArray(v) && Object.keys(v).length === 0;
              const isEmptyArr = Array.isArray(v) && v.length === 0;
              if (isEmptyObj) {
                lines.push(`${prefix}${keyStr}: {}`);
              } else if (isEmptyArr) {
                lines.push(`${prefix}${keyStr}: []`);
              } else {
                lines.push(`${prefix}${keyStr}:`);
                lines.push(serializeYamlValue(v, indent + 4));
              }
            } else {
              lines.push(`${prefix}${keyStr}: ${formatYamlScalar(v, indent + 2)}`);
            }
          });
        }
      }
    }
    return lines.join('\n');
  }

  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, v]) => v !== undefined,
  );
  if (entries.length === 0) return '{}';

  const lines: string[] = [];
  for (const [k, v] of entries) {
    const keyStr = needsYamlQuotes(k) ? JSON.stringify(k) : k;
    if (v !== null && typeof v === 'object') {
      const isEmptyObj = !Array.isArray(v) && Object.keys(v).length === 0;
      const isEmptyArr = Array.isArray(v) && v.length === 0;
      if (isEmptyObj) {
        lines.push(`${pad}${keyStr}: {}`);
      } else if (isEmptyArr) {
        lines.push(`${pad}${keyStr}: []`);
      } else {
        lines.push(`${pad}${keyStr}:`);
        lines.push(serializeYamlValue(v, indent + 2));
      }
    } else {
      lines.push(`${pad}${keyStr}: ${formatYamlScalar(v, indent)}`);
    }
  }
  return lines.join('\n');
}

/**
 * Serializes a Kubernetes resource or plain JSON-compatible value into clean YAML.
 */
export function toYaml(value: unknown): string {
  return serializeYamlValue(value, 0);
}

function classifyScalarToken(raw: string): CodeTokenKind {
  const trimmed = raw.trim();
  if (!trimmed) return 'plain';
  if (trimmed === 'null' || trimmed === '~') return 'null';
  if (trimmed === 'true' || trimmed === 'false') return 'boolean';
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmed)) return 'number';
  if (trimmed === '{}' || trimmed === '[]' || trimmed === '|' || trimmed === '|-') {
    return 'punctuation';
  }
  return 'string';
}

export function tokenizeJsonLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const regex =
    /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\b(null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],:])/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ kind: 'plain', text: line.slice(lastIdx, match.index) });
    }
    if (match[1] !== undefined) {
      if (match[2] !== undefined) {
        tokens.push({ kind: 'key', text: match[1] });
        tokens.push({ kind: 'punctuation', text: match[2] });
      } else {
        tokens.push({ kind: 'string', text: match[1] });
      }
    } else if (match[3] !== undefined) {
      tokens.push({ kind: 'boolean', text: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ kind: 'null', text: match[4] });
    } else if (match[5] !== undefined) {
      tokens.push({ kind: 'number', text: match[5] });
    } else if (match[6] !== undefined) {
      tokens.push({ kind: 'punctuation', text: match[6] });
    }
    lastIdx = regex.lastIndex;
  }

  if (lastIdx < line.length) {
    tokens.push({ kind: 'plain', text: line.slice(lastIdx) });
  }
  return tokens.length > 0 ? tokens : [{ kind: 'plain', text: line }];
}

export function tokenizeYamlLine(line: string): CodeToken[] {
  if (!line.trim()) return [{ kind: 'plain', text: line }];
  if (/^\s*#/.test(line)) return [{ kind: 'comment', text: line }];

  const tokens: CodeToken[] = [];
  // Match optional indent + optional list dash + key + colon (must be followed by space or EOL) + optional value
  const kvMatch = line.match(/^(\s*)(-\s+)?("(?:\\.|[^"\\])*"|'[^']*'|[^:\s][^:]*?)(:)(?=\s|$)(.*)$/);
  if (kvMatch) {
    const [, indent, dash, key, colon, rest] = kvMatch;
    if (indent) tokens.push({ kind: 'plain', text: indent });
    if (dash) tokens.push({ kind: 'punctuation', text: dash });
    tokens.push({ kind: 'key', text: key });
    tokens.push({ kind: 'punctuation', text: colon });
    if (rest) {
      const leadSpace = rest.match(/^(\s+)/)?.[1] || '';
      const val = rest.slice(leadSpace.length);
      if (leadSpace) tokens.push({ kind: 'plain', text: leadSpace });
      if (val) {
        tokens.push({ kind: classifyScalarToken(val), text: val });
      }
    }
    return tokens;
  }

  const listItemMatch = line.match(/^(\s*)(-\s+)(.+)$/);
  if (listItemMatch) {
    const [, indent, dash, val] = listItemMatch;
    if (indent) tokens.push({ kind: 'plain', text: indent });
    tokens.push({ kind: 'punctuation', text: dash });
    tokens.push({ kind: classifyScalarToken(val), text: val });
    return tokens;
  }

  return [{ kind: 'string', text: line }];
}

export function tokenizeCodeLines(text: string, format: 'yaml' | 'json'): CodeToken[][] {
  if (!text) return [];
  const fn = format === 'json' ? tokenizeJsonLine : tokenizeYamlLine;
  return text.split('\n').map(fn);
}

function stripYamlInlineComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function parseYamlScalar(raw: string): unknown {
  const s = stripYamlInlineComment(raw).trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith('[') && s.endsWith(']')) ||
    (s.startsWith('{') && s.endsWith('}'))
  ) {
    try {
      return JSON.parse(s);
    } catch {
      // fall through
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (Number.isFinite(num)) return num;
  }
  return s;
}

function splitYamlKeyValue(content: string): { key: string; rawVal: string } | null {
  let keyEnd = -1;
  if (content.startsWith('"')) {
    for (let i = 1; i < content.length; i++) {
      if (content[i] === '\\') {
        i++;
        continue;
      }
      if (content[i] === '"') {
        if (content[i + 1] === ':' && (i + 2 === content.length || /\s/.test(content[i + 2]))) {
          keyEnd = i + 1;
        }
        break;
      }
    }
  } else if (content.startsWith("'")) {
    for (let i = 1; i < content.length; i++) {
      if (content[i] === "'" && content[i + 1] === "'") {
        i++;
        continue;
      }
      if (content[i] === "'") {
        if (content[i + 1] === ':' && (i + 2 === content.length || /\s/.test(content[i + 2]))) {
          keyEnd = i + 1;
        }
        break;
      }
    }
  } else {
    for (let i = 0; i < content.length; i++) {
      if (content[i] === ':' && (i + 1 === content.length || /\s/.test(content[i + 1]))) {
        keyEnd = i;
        break;
      }
    }
  }
  if (keyEnd <= 0) return null;
  let key = content.slice(0, keyEnd).trim();
  if (key.startsWith('"') && key.endsWith('"')) {
    try {
      key = String(JSON.parse(key));
    } catch {
      key = key.slice(1, -1);
    }
  } else if (key.startsWith("'") && key.endsWith("'")) {
    key = key.slice(1, -1).replace(/''/g, "'");
  }
  const rawVal = content.slice(keyEnd + 1).trim();
  return { key, rawVal };
}

/**
 * Lightweight parser for standard Kubernetes YAML manifests & patches (first document).
 * Returns a plain object or undefined if the input cannot be reliably parsed as a mapping.
 */
export function parseSimpleYamlObject(input: string): Record<string, unknown> | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  }

  const rawLines = trimmed.split(/\r?\n/);
  const docLines: string[] = [];
  let started = false;
  for (const line of rawLines) {
    const t = line.trim();
    if (t === '---') {
      if (started) break;
      continue;
    }
    if (t === '...') {
      if (started) break;
      continue;
    }
    if (t && !t.startsWith('#')) started = true;
    docLines.push(line);
  }

  let idx = 0;

  const skipEmpty = () => {
    while (idx < docLines.length) {
      const t = docLines[idx].trim();
      if (!t || t.startsWith('#')) idx++;
      else break;
    }
  };

  const getIndent = (line: string): number => {
    const m = line.match(/^(\s*)/);
    return m ? m[1].length : 0;
  };

  const readBlockScalar = (parentIndent: number, style: string): string => {
    const buf: string[] = [];
    let blockIndent = -1;
    while (idx < docLines.length) {
      const raw = docLines[idx];
      if (!raw.trim()) {
        buf.push('');
        idx++;
        continue;
      }
      const ind = getIndent(raw);
      if (blockIndent === -1) {
        if (ind <= parentIndent) break;
        blockIndent = ind;
      }
      if (ind < blockIndent) break;
      buf.push(raw.slice(blockIndent));
      idx++;
    }
    while (buf.length > 0 && buf[buf.length - 1] === '' && style.endsWith('-')) {
      buf.pop();
    }
    const joined = style.startsWith('>') ? buf.join(' ') : buf.join('\n');
    return style.endsWith('-') ? joined : `${joined}\n`;
  };

  const parseNode = (minIndent: number): unknown => {
    skipEmpty();
    if (idx >= docLines.length) return null;
    const line = docLines[idx];
    const ind = getIndent(line);
    if (ind < minIndent) return null;
    const content = line.slice(ind);
    if (content === '-' || content.startsWith('- ')) {
      return parseSeq(ind);
    }
    return parseMap(ind);
  };

  const parseSeq = (seqIndent: number): unknown[] => {
    const arr: unknown[] = [];
    while (idx < docLines.length) {
      skipEmpty();
      if (idx >= docLines.length) break;
      const line = docLines[idx];
      const ind = getIndent(line);
      if (ind < seqIndent) break;
      if (ind > seqIndent) break;
      const content = line.slice(ind);
      if (content !== '-' && !content.startsWith('- ')) break;

      const rest = content === '-' ? '' : content.slice(2);
      idx++;
      if (!rest.trim()) {
        arr.push(parseNode(seqIndent + 1));
        continue;
      }
      const restTrim = stripYamlInlineComment(rest).trim();
      if (/^[|>][+-]?$/.test(restTrim)) {
        arr.push(readBlockScalar(seqIndent, restTrim));
        continue;
      }
      const kv = splitYamlKeyValue(rest);
      if (kv) {
        const obj: Record<string, unknown> = {};
        const itemIndent = seqIndent + 2;
        const valClean = stripYamlInlineComment(kv.rawVal).trim();
        if (/^[|>][+-]?$/.test(valClean)) {
          obj[kv.key] = readBlockScalar(itemIndent, valClean);
        } else if (valClean === '') {
          skipEmpty();
          if (idx < docLines.length && getIndent(docLines[idx]) >= itemIndent) {
            obj[kv.key] = parseNode(getIndent(docLines[idx]));
          } else {
            obj[kv.key] = null;
          }
        } else {
          obj[kv.key] = parseYamlScalar(kv.rawVal);
        }
        // Continue reading remaining keys of this sequence-item map at itemIndent
        skipEmpty();
        if (idx < docLines.length && getIndent(docLines[idx]) === itemIndent) {
          const extra = parseMap(itemIndent);
          Object.assign(obj, extra);
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlScalar(rest));
      }
    }
    return arr;
  };

  const parseMap = (mapIndent: number): Record<string, unknown> => {
    const obj: Record<string, unknown> = {};
    while (idx < docLines.length) {
      skipEmpty();
      if (idx >= docLines.length) break;
      const line = docLines[idx];
      const ind = getIndent(line);
      if (ind < mapIndent) break;
      if (ind > mapIndent) break;
      const content = line.slice(ind);
      if (content === '-' || content.startsWith('- ')) break;
      const kv = splitYamlKeyValue(content);
      if (!kv) break;
      idx++;
      const valClean = stripYamlInlineComment(kv.rawVal).trim();
      if (/^[|>][+-]?$/.test(valClean)) {
        obj[kv.key] = readBlockScalar(mapIndent, valClean);
      } else if (valClean === '') {
        skipEmpty();
        if (idx < docLines.length) {
          const nextInd = getIndent(docLines[idx]);
          const nextContent = docLines[idx].slice(nextInd);
          if (
            nextInd > mapIndent ||
            (nextInd === mapIndent && (nextContent === '-' || nextContent.startsWith('- ')))
          ) {
            obj[kv.key] = parseNode(nextInd);
          } else {
            obj[kv.key] = null;
          }
        } else {
          obj[kv.key] = null;
        }
      } else {
        obj[kv.key] = parseYamlScalar(kv.rawVal);
      }
    }
    return obj;
  };

  try {
    const res = parseNode(0);
    if (res && typeof res === 'object' && !Array.isArray(res) && Object.keys(res).length > 0) {
      return res as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
