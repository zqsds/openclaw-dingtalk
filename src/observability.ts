export type DingTalkLogger = {
  info?: (msg: string) => void;
  warn?: (msg: string) => void;
  error?: (msg: string) => void;
  debug?: (msg: string) => void;
};

type LogLevel = keyof DingTalkLogger;
type LogFieldValue = string | number | boolean | null | undefined;

function sanitizeLogValue(value: LogFieldValue): string {
  if (value === null || value === undefined) {
    return "-";
  }
  return String(value)
    .replace(/\s+/g, " ")
    .replace(/[\r\n]+/g, " ")
    .trim() || "-";
}

export function compactText(value: string, maxLength = 160): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function safeWebhookTarget(sessionWebhook: string): string {
  const trimmed = sessionWebhook.trim();
  if (!trimmed) {
    return "empty";
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.host || "unknown-host";
  } catch {
    return "invalid-url";
  }
}

export function logDingTalkEvent(params: {
  log?: DingTalkLogger;
  level?: LogLevel;
  accountId: string;
  event: string;
  fields?: Record<string, LogFieldValue>;
}): void {
  const level = params.level ?? "info";
  const writer = params.log?.[level];
  if (!writer) {
    return;
  }
  const orderedFields = Object.entries(params.fields ?? {})
    .filter(([, value]) => value !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  const suffix = orderedFields.map(([key, value]) => `${key}=${sanitizeLogValue(value)}`).join(" ");
  writer(`[${params.accountId}] dingtalk event=${params.event}${suffix ? ` ${suffix}` : ""}`);
}
