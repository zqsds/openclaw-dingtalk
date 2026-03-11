import { resolveInboundRouteEnvelopeBuilderWithRuntime } from "openclaw/plugin-sdk/compat";
import { isSenderAllowed } from "./accounts.js";
import { sendSessionWebhookReply } from "./client.js";
import { logDingTalkEvent, type DingTalkLogger } from "./observability.js";
import type {
  DingTalkMentionNormalizationResult,
  DingTalkRobotMessage,
  DingTalkRuntimeDecision,
  ResolvedDingTalkAccount
} from "./types.js";

const UNSUPPORTED_MESSAGE_TEXT = "首版仅支持文本消息";

function normalizeString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeMentionToken(value: string): string {
  return value.trim().replace(/[：:,，]+$/u, "").toLowerCase();
}

function extractLeadingMentionTokens(text: string): { tokenValue: string; tokenCount: number; remainder: string } {
  const source = text.trimStart();
  let remainder = source;
  const tokens: string[] = [];

  while (remainder.startsWith("@")) {
    const match = remainder.match(/^@([^\s@：:,，]+)([：:,，]?)([\s\u3000]*)/u);
    if (!match) {
      break;
    }
    const token = `@${match[1]}${match[2] ?? ""}`;
    tokens.push(token);
    remainder = remainder.slice(match[0].length);
    if (!remainder.startsWith("@")) {
      break;
    }
  }

  if (tokens.length === 0) {
    return { tokenValue: "", tokenCount: 0, remainder: source };
  }

  const normalizedTokens = tokens.map(normalizeMentionToken);
  const firstToken = normalizedTokens[0] ?? "";
  const tokensIdentical = normalizedTokens.every((token) => token === firstToken);
  if (!tokensIdentical) {
    return { tokenValue: "mixed", tokenCount: tokens.length, remainder: source };
  }

  return { tokenValue: firstToken, tokenCount: tokens.length, remainder: remainder.trimStart() };
}

export function isGroupConversation(message: DingTalkRobotMessage): boolean {
  const raw = String(message.conversationType ?? "").trim().toLowerCase();
  if (["1", "single", "direct", "private"].includes(raw)) {
    return false;
  }
  if (["2", "group", "chat", "conversation"].includes(raw)) {
    return true;
  }
  if (message.isInAtList) {
    return true;
  }
  return Boolean(message.conversationTitle?.trim()) || message.conversationId !== message.senderStaffId;
}

export function normalizeIncomingText(params: {
  rawText: string;
  isInAtList?: boolean;
  atUsers?: Array<{ dingtalkId?: string; staffId?: string }>;
  chatbotUserId?: string;
  robotCode?: string;
  conversationType?: string;
  groupReplyAll?: boolean;
}): DingTalkMentionNormalizationResult {
  const rawText = params.rawText.trim();
  const conversationType = normalizeString(params.conversationType).toLowerCase();
  const isGroup = ["2", "group", "chat", "conversation"].includes(conversationType);
  if (!isGroup) {
    return {
      cleanedText: rawText,
      removedMentionPrefix: false,
      normalizationReason: "direct_passthrough",
      prefixTokenCount: 0
    };
  }

  if (!params.isInAtList) {
    return {
      cleanedText: rawText,
      removedMentionPrefix: false,
      normalizationReason: "group_passthrough",
      prefixTokenCount: 0
    };
  }

  const prefix = extractLeadingMentionTokens(rawText);
  if (prefix.tokenCount === 0) {
    return {
      cleanedText: rawText,
      removedMentionPrefix: false,
      normalizationReason: "not_prefixed_with_mention",
      prefixTokenCount: 0
    };
  }

  if (prefix.tokenValue === "mixed") {
    return {
      cleanedText: rawText,
      removedMentionPrefix: false,
      normalizationReason: "kept_mixed_leading_mentions",
      prefixTokenCount: prefix.tokenCount
    };
  }

  const cleanedText = prefix.remainder.trim();
  if (!cleanedText) {
    return {
      cleanedText,
      removedMentionPrefix: true,
      normalizationReason: "empty_after_normalization",
      prefixTokenCount: prefix.tokenCount
    };
  }

  return {
    cleanedText,
    removedMentionPrefix: true,
    normalizationReason: "stripped_leading_bot_mention",
    prefixTokenCount: prefix.tokenCount
  };
}

function isOldMessage(createAt: number | undefined, startedAt: number): boolean {
  if (!createAt || !Number.isFinite(createAt)) {
    return false;
  }
  return createAt < startedAt - 5000;
}

function extractText(message: DingTalkRobotMessage): string {
  return typeof message.text?.content === "string" ? message.text.content.trim() : "";
}

function resolveChatType(message: DingTalkRobotMessage): "direct" | "channel" {
  return isGroupConversation(message) ? "channel" : "direct";
}

function buildBaseLogFields(message: DingTalkRobotMessage, accountId: string): Record<string, string | boolean> {
  return {
    accountId,
    chatType: resolveChatType(message),
    conversationId: message.conversationId,
    mentionedBot: Boolean(message.isInAtList),
    msgId: message.msgId,
    msgtype: message.msgtype,
    senderStaffId: message.senderStaffId ?? "unknown"
  };
}

class MessageDedupe {
  private readonly seen = new Set<string>();
  private readonly order: string[] = [];

  constructor(private readonly maxEntries = 2000) {}

  has(messageId: string): boolean {
    return this.seen.has(messageId);
  }

  add(messageId: string): void {
    if (!messageId || this.seen.has(messageId)) {
      return;
    }
    this.seen.add(messageId);
    this.order.push(messageId);
    while (this.order.length > this.maxEntries) {
      const oldest = this.order.shift();
      if (oldest) {
        this.seen.delete(oldest);
      }
    }
  }
}

export type RobotHandlerDeps = {
  cfg: any;
  account: ResolvedDingTalkAccount;
  log?: DingTalkLogger;
  channelRuntime: NonNullable<any>;
  setStatus: (patch: Record<string, unknown>) => void;
  dispatchReply: (params: { ctx: Record<string, unknown>; cfg: any; sessionWebhook: string }) => Promise<void>;
  unsupportedReply?: (params: {
    sessionWebhook: string;
    text: string;
    sessionWebhookExpiredTime?: number | null;
  }) => Promise<void>;
  startedAt: number;
  dedupe: MessageDedupe;
};

function recordDecision(params: {
  deps: RobotHandlerDeps;
  message: DingTalkRobotMessage;
  decision: DingTalkRuntimeDecision;
  level?: "info" | "warn" | "error" | "debug";
  details?: Record<string, string | number | boolean | null | undefined>;
  patch?: Record<string, unknown>;
}): void {
  const now = Date.now();
  const patch = {
    lastDecision: params.decision,
    lastMessageId: params.message.msgId,
    lastEventAt: now,
    ...(params.patch ?? {})
  };
  params.deps.setStatus(patch);
  logDingTalkEvent({
    log: params.deps.log,
    level: params.level ?? "debug",
    accountId: params.deps.account.accountId,
    event: params.decision,
    fields: {
      ...buildBaseLogFields(params.message, params.deps.account.accountId),
      ...(params.details ?? {}),
      decision: params.decision
    }
  });
}

export async function processRobotMessage(message: DingTalkRobotMessage, deps: RobotHandlerDeps): Promise<void> {
  recordDecision({
    deps,
    message,
    decision: "received",
    level: "info"
  });

  if (deps.dedupe.has(message.msgId)) {
    recordDecision({
      deps,
      message,
      decision: "duplicate",
      patch: {
        connected: true,
        lastError: null
      }
    });
    return;
  }
  deps.dedupe.add(message.msgId);

  if (isOldMessage(message.createAt, deps.startedAt)) {
    recordDecision({
      deps,
      message,
      decision: "old_message",
      patch: {
        connected: true,
        lastError: null
      }
    });
    return;
  }

  if (!isSenderAllowed(deps.account, message.senderStaffId)) {
    recordDecision({
      deps,
      message,
      decision: "sender_not_allowed",
      patch: {
        connected: true,
        lastError: null
      }
    });
    return;
  }

  const isGroup = isGroupConversation(message);
  if (isGroup && !deps.account.groupReplyAll && !message.isInAtList) {
    recordDecision({
      deps,
      message,
      decision: "group_not_mentioned",
      patch: {
        connected: true,
        lastError: null
      }
    });
    return;
  }

  if (message.msgtype !== "text") {
    recordDecision({
      deps,
      message,
      decision: "unsupported_message_type",
      level: "warn",
      patch: {
        connected: true,
        lastError: null
      }
    });
    await (deps.unsupportedReply ?? sendSessionWebhookReply)({
      sessionWebhook: message.sessionWebhook,
      sessionWebhookExpiredTime: message.sessionWebhookExpiredTime,
      text: UNSUPPORTED_MESSAGE_TEXT
    });
    return;
  }

  const rawText = extractText(message);
  const normalization = normalizeIncomingText({
    rawText,
    isInAtList: message.isInAtList,
    atUsers: message.atUsers,
    chatbotUserId: message.chatbotUserId,
    robotCode: message.robotCode,
    conversationType: message.conversationType,
    groupReplyAll: deps.account.groupReplyAll
  });
  const cleanedText = isGroup ? normalization.cleanedText : rawText;
  if (!cleanedText) {
    recordDecision({
      deps,
      message,
      decision: "empty_after_normalization",
      details: {
        normalizationReason: normalization.normalizationReason,
        removedMentionPrefix: normalization.removedMentionPrefix,
        prefixTokenCount: normalization.prefixTokenCount
      },
      patch: {
        connected: true,
        lastError: null
      }
    });
    return;
  }

  const { route, buildEnvelope } = resolveInboundRouteEnvelopeBuilderWithRuntime({
    cfg: deps.cfg,
    channel: "dingtalk",
    accountId: deps.account.accountId,
    peer: {
      kind: isGroup ? "group" : "direct",
      id: isGroup ? message.conversationId : message.senderStaffId
    },
    runtime: deps.channelRuntime,
    sessionStore: deps.cfg?.session?.store
  });

  const fromLabel = isGroup
    ? message.conversationTitle?.trim() || `group:${message.conversationId}`
    : message.senderNick?.trim() || `user:${message.senderStaffId}`;
  const { body } = buildEnvelope({
    channel: "DingTalk",
    from: fromLabel,
    timestamp: message.createAt,
    body: cleanedText
  });

  const ctxPayload = deps.channelRuntime.reply.finalizeInboundContext({
    Body: body,
    RawBody: cleanedText,
    CommandBody: cleanedText,
    From: `dingtalk:${message.senderStaffId}`,
    To: `dingtalk:${message.conversationId}`,
    SessionKey: route.sessionKey,
    AccountId: deps.account.accountId,
    ChatType: isGroup ? "channel" : "direct",
    ConversationLabel: fromLabel,
    SenderName: message.senderNick || undefined,
    SenderId: message.senderStaffId,
    WasMentioned: isGroup ? Boolean(message.isInAtList) : undefined,
    Provider: "dingtalk",
    Surface: "dingtalk",
    MessageSid: message.msgId,
    MessageSidFull: message.msgId,
    Timestamp: message.createAt || Date.now(),
    CommandAuthorized: true
  });

  recordDecision({
    deps,
    message,
    decision: "routed_to_agent",
    level: "info",
    details: {
      normalizationReason: normalization.normalizationReason,
      removedMentionPrefix: normalization.removedMentionPrefix,
      prefixTokenCount: normalization.prefixTokenCount
    },
    patch: {
      connected: true,
      lastMessageAt: Date.now(),
      lastError: null
    }
  });

  await deps.dispatchReply({
    ctx: ctxPayload,
    cfg: deps.cfg,
    sessionWebhook: message.sessionWebhook
  });
}

export function createMessageDedupe(maxEntries?: number): MessageDedupe {
  return new MessageDedupe(maxEntries);
}

export { UNSUPPORTED_MESSAGE_TEXT };
