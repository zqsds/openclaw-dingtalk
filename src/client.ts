import { preprocessDingTalkMarkdown } from "./markdown.js";
import { compactText, safeWebhookTarget } from "./observability.js";

export type DingTalkReplyErrorCode =
  | "empty_session_webhook"
  | "expired_session_webhook"
  | "invalid_session_webhook"
  | "timeout"
  | "http_error"
  | "network_error";

export class DingTalkReplyError extends Error {
  readonly code: DingTalkReplyErrorCode;
  readonly status?: number;
  readonly bodyPreview?: string;
  readonly webhookTarget: string;

  constructor(params: {
    code: DingTalkReplyErrorCode;
    message: string;
    status?: number;
    bodyPreview?: string;
    webhookTarget: string;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = "DingTalkReplyError";
    this.code = params.code;
    this.status = params.status;
    this.bodyPreview = params.bodyPreview;
    this.webhookTarget = params.webhookTarget;
  }
}

function abortError(): Error {
  const error = new Error("request timed out");
  error.name = "AbortError";
  return error;
}

export function summarizeReplyError(error: unknown): {
  code: string;
  message: string;
  status?: number;
  bodyPreview?: string;
  webhookTarget?: string;
} {
  if (error instanceof DingTalkReplyError) {
    return {
      code: error.code,
      message: error.message,
      status: error.status,
      bodyPreview: error.bodyPreview,
      webhookTarget: error.webhookTarget
    };
  }
  return {
    code: "unknown",
    message: error instanceof Error ? error.message : String(error)
  };
}

export async function sendSessionWebhookReply(params: {
  sessionWebhook: string;
  text: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  sessionWebhookExpiredTime?: number | null;
  now?: () => number;
}): Promise<{ status: number; webhookTarget: string }> {
  const sessionWebhook = params.sessionWebhook.trim();
  const webhookTarget = safeWebhookTarget(sessionWebhook);
  if (!sessionWebhook) {
    throw new DingTalkReplyError({
      code: "empty_session_webhook",
      message: "DingTalk sessionWebhook is empty",
      webhookTarget
    });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(sessionWebhook);
  } catch (error) {
    throw new DingTalkReplyError({
      code: "invalid_session_webhook",
      message: "DingTalk sessionWebhook is invalid",
      webhookTarget,
      cause: error
    });
  }

  const now = params.now ?? Date.now;
  const expiresAt = params.sessionWebhookExpiredTime ?? null;
  if (typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt <= now()) {
    throw new DingTalkReplyError({
      code: "expired_session_webhook",
      message: "DingTalk sessionWebhook has expired",
      webhookTarget: parsedUrl.host || webhookTarget
    });
  }

  const controller = new AbortController();
  const timeoutMs = params.timeoutMs ?? 10000;
  const timeout = setTimeout(() => controller.abort(abortError()), timeoutMs);

  try {
    const response = await (params.fetchImpl ?? fetch)(sessionWebhook, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: {
          title: "OpenClaw",
          text: preprocessDingTalkMarkdown(params.text)
        }
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const bodyPreview = compactText(await response.text().catch(() => ""));
      throw new DingTalkReplyError({
        code: "http_error",
        message: `DingTalk reply failed with ${response.status}`,
        status: response.status,
        bodyPreview,
        webhookTarget: parsedUrl.host || webhookTarget
      });
    }

    return {
      status: response.status,
      webhookTarget: parsedUrl.host || webhookTarget
    };
  } catch (error) {
    if (error instanceof DingTalkReplyError) {
      throw error;
    }
    const isAbort = error instanceof Error && error.name === "AbortError";
    throw new DingTalkReplyError({
      code: isAbort ? "timeout" : "network_error",
      message: isAbort ? "DingTalk reply timed out" : `DingTalk reply request failed: ${String(error)}`,
      webhookTarget: parsedUrl.host || webhookTarget,
      cause: error
    });
  } finally {
    clearTimeout(timeout);
  }
}
