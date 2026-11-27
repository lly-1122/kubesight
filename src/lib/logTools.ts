export type LogSeverity = 'error' | 'warn' | 'info';
export type LogLevelFilter = 'all' | 'warn_error' | 'error';

export interface ParsedLogLine {
  lineNumber: number;
  raw: string;
  level: LogSeverity;
}

export interface LogSegment {
  text: string;
  match: boolean;
}

const COMPOUND_ERROR_PATTERN = /\b[A-Z][A-Za-z0-9]*(?:Error|Exception)\b(?=\s|[:([,]|$)/;

const BASE_ERROR_PATTERN =
  /(?:^|\s|["'[(=:,])(?:error|err|fatal|panic|exception|traceback|crit|critical|oomkilled|crashloopbackoff|failed)(?:\s|["'\])=:,!]|$)|(?:^|\s)E\d{4}\s/i;

const WARN_PATTERN =
  /(?:^|\s|["'[(=:,])(?:warn|warning|deprecated)(?:\s|["'\])=:,!]|$)|(?:^|\s)W\d{4}\s/i;

export function classifyLogLevel(line: string): LogSeverity {
  if (!line) return 'info';
  if (BASE_ERROR_PATTERN.test(line) || COMPOUND_ERROR_PATTERN.test(line)) return 'error';
  if (WARN_PATTERN.test(line)) return 'warn';
  return 'info';
}

export function parseLogLines(rawText: string): ParsedLogLine[] {
  if (!rawText) return [];
  const normalized = rawText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  // Drop a single trailing empty line caused by final newline
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.map((line, idx) => ({
    lineNumber: idx + 1,
    raw: line,
    level: classifyLogLevel(line),
  }));
}

export function filterLogLines(
  lines: ParsedLogLine[],
  options: { levelFilter: LogLevelFilter; keyword: string },
): ParsedLogLine[] {
  const kw = options.keyword.trim().toLowerCase();
  return lines.filter((item) => {
    if (options.levelFilter === 'error' && item.level !== 'error') {
      return false;
    }
    if (
      options.levelFilter === 'warn_error' &&
      item.level !== 'error' &&
      item.level !== 'warn'
    ) {
      return false;
    }
    if (kw && !item.raw.toLowerCase().includes(kw)) {
      return false;
    }
    return true;
  });
}

export function splitHighlightSegments(text: string, keyword: string): LogSegment[] {
  const kw = keyword.trim();
  if (!kw || !text) {
    return [{ text, match: false }];
  }
  const lowerText = text.toLowerCase();
  const lowerKw = kw.toLowerCase();
  const segments: LogSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerKw, cursor);
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), match: false });
    }
    segments.push({ text: text.slice(idx, idx + kw.length), match: true });
    cursor = idx + kw.length;
  }

  return segments.length > 0 ? segments : [{ text, match: false }];
}

export function formatK8sLogError(rawErrorText: string, statusCode: number, previous = false): string {
  let message = rawErrorText.trim();
  if (message.startsWith('{')) {
    try {
      const parsed = JSON.parse(message) as { message?: string };
      if (parsed && typeof parsed.message === 'string' && parsed.message.trim()) {
        message = parsed.message.trim();
      }
    } catch {
      // keep raw text
    }
  }
  if (previous && /previous terminated container .* not found/i.test(message)) {
    return '该容器尚未发生崩溃重启，暂无上次容器日志 (--previous)。';
  }
  if (/container .* is waiting to start/i.test(message)) {
    return `容器尚未启动完成，暂无法拉取日志：${message}`;
  }
  return message || `拉取容器日志失败 (HTTP ${statusCode})`;
}
