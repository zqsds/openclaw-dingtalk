import { describe, expect, it, vi } from "vitest";
import { DingTalkReplyError, sendSessionWebhookReply, summarizeReplyError } from "./client.js";

describe("sendSessionWebhookReply", () => {
  it("sends markdown replies", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));

    const result = await sendSessionWebhookReply({
      sessionWebhook: "https://example.com/session",
      text: "hello",
      fetchImpl
    });

    expect(result).toEqual({ status: 200, webhookTarget: "example.com" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fails fast when the session webhook is expired", async () => {
    await expect(sendSessionWebhookReply({
      sessionWebhook: "https://example.com/session",
      text: "hello",
      sessionWebhookExpiredTime: Date.now() - 1
    })).rejects.toMatchObject({
      code: "expired_session_webhook"
    });
  });

  it("captures non-200 responses without leaking full webhook", async () => {
    const fetchImpl = vi.fn(async () => new Response("token expired", { status: 410 }));

    await expect(sendSessionWebhookReply({
      sessionWebhook: "https://example.com/session/secret-token",
      text: "hello",
      fetchImpl
    })).rejects.toMatchObject({
      code: "http_error",
      status: 410,
      webhookTarget: "example.com"
    });
  });

  it("summarizes timeout errors for logs", () => {
    const summary = summarizeReplyError(new DingTalkReplyError({
      code: "timeout",
      message: "DingTalk reply timed out",
      webhookTarget: "example.com"
    }));

    expect(summary).toEqual({
      code: "timeout",
      message: "DingTalk reply timed out",
      status: undefined,
      bodyPreview: undefined,
      webhookTarget: "example.com"
    });
  });
});
