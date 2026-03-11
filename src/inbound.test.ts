import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ACCOUNT_ID } from "openclaw/plugin-sdk/compat";
import { createMessageDedupe, normalizeIncomingText, processRobotMessage, UNSUPPORTED_MESSAGE_TEXT } from "./inbound.js";
import type { DingTalkRobotMessage, ResolvedDingTalkAccount } from "./types.js";

function createAccount(overrides: Partial<ResolvedDingTalkAccount> = {}): ResolvedDingTalkAccount {
  return {
    accountId: DEFAULT_ACCOUNT_ID,
    enabled: true,
    name: "bot",
    clientId: "ding-app",
    clientSecret: "secret",
    allowFromAll: false,
    allowFrom: ["staff-1"],
    groupReplyAll: false,
    ...overrides
  };
}

function createMessage(overrides: Partial<DingTalkRobotMessage> = {}): DingTalkRobotMessage {
  return {
    conversationId: "cid-1",
    chatbotCorpId: "corp",
    chatbotUserId: "bot-user-id",
    msgId: "msg-1",
    senderNick: "Alice",
    isAdmin: false,
    senderStaffId: "staff-1",
    sessionWebhookExpiredTime: Date.now() + 60000,
    createAt: Date.now(),
    senderCorpId: "corp",
    conversationType: "2",
    senderId: "sender-1",
    sessionWebhook: "https://example.com/session",
    robotCode: "robot",
    msgtype: "text",
    text: { content: "@bot hello" },
    isInAtList: true,
    conversationTitle: "dev-group",
    atUsers: [{ staffId: "bot-staff", dingtalkId: "bot-user-id" }],
    ...overrides
  };
}

function createDeps(account: ResolvedDingTalkAccount) {
  const finalizeInboundContext = vi.fn((ctx) => ({ ...ctx }));
  const dispatchReplyWithBufferedBlockDispatcher = vi.fn(async ({ dispatcherOptions }) => {
    await dispatcherOptions.deliver({ text: "reply" });
  });
  const resolveAgentRoute = vi.fn(({ peer }) => ({
    agentId: "main",
    sessionKey: `agent:dingtalk:${peer.kind}:${peer.id}`,
    accountId: DEFAULT_ACCOUNT_ID
  }));
  const dispatchReply = vi.fn(async () => {});
  const unsupportedReply = vi.fn(async () => {});
  const setStatus = vi.fn();
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  };

  return {
    deps: {
      cfg: {},
      account,
      log,
      channelRuntime: {
        routing: {
          resolveAgentRoute
        },
        session: {
          resolveStorePath: () => undefined,
          readSessionUpdatedAt: async () => null
        },
        reply: {
          finalizeInboundContext,
          dispatchReplyWithBufferedBlockDispatcher,
          resolveEnvelopeFormatOptions: () => ({}),
          formatAgentEnvelope: ({ body }: { body: string }) => body
        }
      },
      setStatus,
      startedAt: Date.now() - 1000,
      dedupe: createMessageDedupe(),
      dispatchReply,
      unsupportedReply
    },
    dispatchReply,
    finalizeInboundContext,
    log,
    setStatus,
    unsupportedReply
  };
}

describe("mention normalization", () => {
  it("strips a single leading bot mention and punctuation", () => {
    expect(normalizeIncomingText({
      rawText: "@机器人：你好",
      isInAtList: true,
      conversationType: "group"
    })).toMatchObject({
      cleanedText: "你好",
      removedMentionPrefix: true,
      normalizationReason: "stripped_leading_bot_mention"
    });
  });

  it("strips repeated identical leading mentions", () => {
    expect(normalizeIncomingText({
      rawText: "@机器人 @机器人 帮我总结",
      isInAtList: true,
      conversationType: "2"
    })).toMatchObject({
      cleanedText: "帮我总结",
      removedMentionPrefix: true,
      prefixTokenCount: 2
    });
  });

  it("keeps mixed leading mentions to avoid deleting other users", () => {
    expect(normalizeIncomingText({
      rawText: "@同事 @机器人 帮我问下",
      isInAtList: true,
      conversationType: "2"
    })).toMatchObject({
      cleanedText: "@同事 @机器人 帮我问下",
      removedMentionPrefix: false,
      normalizationReason: "kept_mixed_leading_mentions"
    });
  });

  it("does not strip direct messages", () => {
    expect(normalizeIncomingText({
      rawText: "@机器人 hello",
      isInAtList: true,
      conversationType: "1"
    })).toMatchObject({
      cleanedText: "@机器人 hello",
      normalizationReason: "direct_passthrough"
    });
  });
});

describe("inbound handling", () => {
  it("dispatches group mentions into OpenClaw runtime", async () => {
    const account = createAccount();
    const { deps, dispatchReply, finalizeInboundContext, setStatus } = createDeps(account);

    await processRobotMessage(createMessage(), deps);

    expect(finalizeInboundContext).toHaveBeenCalledTimes(1);
    expect(finalizeInboundContext.mock.calls[0]?.[0]?.RawBody).toBe("hello");
    expect(dispatchReply).toHaveBeenCalledTimes(1);
    expect(setStatus).toHaveBeenCalled();
  });

  it("ignores non-mentioned group messages by default", async () => {
    const account = createAccount();
    const { deps, dispatchReply, log } = createDeps(account);

    await processRobotMessage(createMessage({ isInAtList: false, text: { content: "hello" } }), deps);

    expect(dispatchReply).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining("decision=group_not_mentioned"));
  });

  it("replies to unsupported message types without dispatching", async () => {
    const account = createAccount();
    const { deps, dispatchReply, unsupportedReply } = createDeps(account);

    await processRobotMessage(createMessage({ msgtype: "image" as "text" }), deps);

    expect(dispatchReply).not.toHaveBeenCalled();
    expect(unsupportedReply).toHaveBeenCalledWith({
      sessionWebhook: "https://example.com/session",
      sessionWebhookExpiredTime: expect.any(Number),
      text: UNSUPPORTED_MESSAGE_TEXT
    });
  });

  it("deduplicates repeated messages", async () => {
    const account = createAccount();
    const { deps, dispatchReply } = createDeps(account);
    const message = createMessage();

    await processRobotMessage(message, deps);
    await processRobotMessage(message, deps);

    expect(dispatchReply).toHaveBeenCalledTimes(1);
  });

  it("records empty_after_normalization when only the bot is mentioned", async () => {
    const account = createAccount();
    const { deps, dispatchReply, log } = createDeps(account);

    await processRobotMessage(createMessage({ text: { content: "@bot" } }), deps);

    expect(dispatchReply).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining("decision=empty_after_normalization"));
  });
});
