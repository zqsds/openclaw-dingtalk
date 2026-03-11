import type { RobotMessage } from "dingtalk-stream-sdk-nodejs";

export type DingTalkSecretRef = {
  source: "env" | "file" | "exec";
  provider?: string;
  id: string;
};

export type DingTalkSecretInput = string | DingTalkSecretRef;
export type DingTalkAllowFrom = "*" | string[];

export type DingTalkAccountConfig = {
  enabled?: boolean;
  name?: string;
  clientId?: DingTalkSecretInput;
  clientSecret?: DingTalkSecretInput;
  allowFrom?: DingTalkAllowFrom;
  groupReplyAll?: boolean;
};

export type DingTalkChannelConfig = DingTalkAccountConfig & {
  accounts?: Record<string, DingTalkAccountConfig>;
};

export type ResolvedDingTalkAccount = {
  accountId: string;
  enabled: boolean;
  name?: string;
  clientId: string;
  clientSecret: string;
  allowFromAll: boolean;
  allowFrom: string[];
  groupReplyAll: boolean;
};

export type DingTalkRuntimeDecision =
  | "stream_connected"
  | "stream_connect_failed"
  | "stream_stopped"
  | "received"
  | "duplicate"
  | "old_message"
  | "sender_not_allowed"
  | "group_not_mentioned"
  | "unsupported_message_type"
  | "empty_after_normalization"
  | "routed_to_agent"
  | "reply_sent"
  | "reply_failed"
  | "inbound_failed";

export type DingTalkRuntimeState = {
  accountId: string;
  mode: "stream";
  connected: boolean;
  lastConnectedAt?: number | null;
  lastMessageAt?: number | null;
  lastEventAt?: number | null;
  lastError?: string | null;
  lastStartAt?: number | null;
  lastStopAt?: number | null;
  lastDecision?: DingTalkRuntimeDecision | null;
  lastMessageId?: string | null;
  lastReplyAt?: number | null;
  lastReplyError?: string | null;
};

export type DingTalkRobotMessage = RobotMessage & {
  conversationTitle?: string;
  isInAtList?: boolean;
  atUsers?: Array<{ dingtalkId?: string; staffId?: string }>;
};

export type DingTalkMentionNormalizationReason =
  | "direct_passthrough"
  | "group_passthrough"
  | "not_prefixed_with_mention"
  | "stripped_leading_bot_mention"
  | "kept_mixed_leading_mentions"
  | "empty_after_normalization";

export type DingTalkMentionNormalizationResult = {
  cleanedText: string;
  removedMentionPrefix: boolean;
  normalizationReason: DingTalkMentionNormalizationReason;
  prefixTokenCount: number;
};
