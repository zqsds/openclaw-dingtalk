import { DWClient, TOPIC_ROBOT } from "dingtalk-stream-sdk-nodejs";
import { DEFAULT_ACCOUNT_ID, buildChannelConfigSchema, setAccountEnabledInConfigSection, waitUntilAbort } from "openclaw/plugin-sdk/compat";
import { z } from "zod";
import { formatAllowFrom, inspectAccount, isAccountConfigured, listAccountIds, resolveAccount } from "./accounts.js";
import { sendSessionWebhookReply, summarizeReplyError } from "./client.js";
import { createMessageDedupe, processRobotMessage } from "./inbound.js";
import { logDingTalkEvent } from "./observability.js";
import { getDefaultRuntimeState, readRuntimeState, writeRuntimeState } from "./runtime.js";
import type { DingTalkRobotMessage, ResolvedDingTalkAccount } from "./types.js";

const CHANNEL_ID = "dingtalk";
const activeClients = new Map<string, DWClient>();

const SecretRefSchema = z.object({
  source: z.enum(["env", "file", "exec"]),
  provider: z.string().min(1).optional(),
  id: z.string().min(1)
}).strict();

const SecretInputSchema = z.union([z.string().min(1), SecretRefSchema]);
const AllowFromSchema = z.union([z.literal("*"), z.array(z.string().min(1))]);
const AccountSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().min(1).optional(),
  clientId: SecretInputSchema.optional(),
  clientSecret: SecretInputSchema.optional(),
  allowFrom: AllowFromSchema.optional(),
  groupReplyAll: z.boolean().optional()
});
const DingTalkConfigSchema = buildChannelConfigSchema(AccountSchema.extend({
  accounts: z.record(z.string(), AccountSchema).optional()
}).passthrough());

async function fetchJson(url: string, init?: RequestInit): Promise<any> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.headers ?? {})
    }
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}${body ? `: ${body}` : ""}`);
  }
  return body ? JSON.parse(body) : null;
}

async function connectDingTalkClientQuietly(client: DWClient): Promise<void> {
  const unsafeClient = client as any;
  const config = unsafeClient.getConfig() as {
    clientId: string;
    clientSecret: string;
    ua?: string;
    subscriptions: Array<{ type: string; topic: string }>;
  };
  const tokenRes = await fetchJson(
    `https://oapi.dingtalk.com/gettoken?appkey=${encodeURIComponent(config.clientId)}&appsecret=${encodeURIComponent(config.clientSecret)}`
  );
  const accessToken = typeof tokenRes?.access_token === "string" ? tokenRes.access_token : "";
  if (!accessToken) {
    throw new Error("DingTalk gettoken returned no access_token");
  }
  unsafeClient.config.access_token = accessToken;
  const endpointRes = await fetchJson("https://api.dingtalk.com/v1.0/gateway/connections/open", {
    method: "POST",
    headers: {
      "access-token": accessToken,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      ua: config.ua,
      subscriptions: config.subscriptions
    })
  });
  const endpoint = typeof endpointRes?.endpoint === "string" ? endpointRes.endpoint : "";
  const ticket = typeof endpointRes?.ticket === "string" ? endpointRes.ticket : "";
  if (!endpoint || !ticket) {
    throw new Error("DingTalk gateway endpoint response missing endpoint or ticket");
  }
  unsafeClient.config.endpoint = endpointRes;
  unsafeClient.dw_url = `${endpoint}?ticket=${ticket}`;
  await unsafeClient._connect();
}

function quietDingTalkClient(client: DWClient): DWClient {
  const unsafeClient = client as any;
  unsafeClient.debug = false;
  unsafeClient.printDebug = () => {};
  unsafeClient.disconnect = () => {
    unsafeClient.userDisconnect = true;
    if (unsafeClient.config.keepAlive && unsafeClient.heartbeatIntervallId !== undefined) {
      clearInterval(unsafeClient.heartbeatIntervallId);
    }
    unsafeClient.socket?.close();
  };
  unsafeClient.onDownStream = (data: string) => {
    const msg = JSON.parse(data);
    switch (msg.type) {
      case "SYSTEM":
        unsafeClient.onSystem(msg);
        break;
      case "EVENT":
        unsafeClient.onEvent(msg);
        break;
      case "CALLBACK":
        unsafeClient.onCallback(msg);
        break;
      default:
        break;
    }
  };
  unsafeClient.connect = async () => {
    await connectDingTalkClientQuietly(client);
  };
  return client;
}

function normalizeAllowEntry(value: string): string {
  return value.trim().toLowerCase();
}

function resolveDmPolicy(account: ResolvedDingTalkAccount, accountId: string): { policy: string; allowFrom?: string[]; policyPath?: string; allowFromPath: string; approveHint: string; normalizeEntry: (raw: string) => string } {
  const basePath = accountId === DEFAULT_ACCOUNT_ID ? "channels.dingtalk." : `channels.dingtalk.accounts.${accountId}.`;
  return {
    policy: account.allowFromAll ? "open" : "allowlist",
    allowFrom: account.allowFromAll ? ["*"] : account.allowFrom,
    policyPath: account.allowFromAll ? undefined : `${basePath}allowFrom`,
    allowFromPath: `${basePath}allowFrom`,
    approveHint: 'openclaw config set channels.dingtalk.allowFrom ["staffId"]',
    normalizeEntry: normalizeAllowEntry
  };
}

function describeRuntime(accountId: string) {
  const runtime = readRuntimeState(accountId) ?? getDefaultRuntimeState(accountId);
  return {
    mode: "stream",
    connected: runtime.connected,
    lastConnectedAt: runtime.lastConnectedAt,
    lastMessageAt: runtime.lastMessageAt,
    lastEventAt: runtime.lastEventAt,
    lastError: runtime.lastError,
    lastStartAt: runtime.lastStartAt,
    lastStopAt: runtime.lastStopAt,
    lastDecision: runtime.lastDecision,
    lastMessageId: runtime.lastMessageId,
    lastReplyAt: runtime.lastReplyAt,
    lastReplyError: runtime.lastReplyError
  };
}

function parseRobotMessage(raw: string): DingTalkRobotMessage {
  return JSON.parse(raw) as DingTalkRobotMessage;
}

function resolvePayloadText(payload: any): string {
  const text = typeof payload?.text === "string" ? payload.text : typeof payload?.body === "string" ? payload.body : "";
  return text.trim();
}

export function createDingTalkPlugin() {
  return {
    id: CHANNEL_ID,
    meta: {
      id: CHANNEL_ID,
      label: "DingTalk",
      selectionLabel: "DingTalk (Stream)",
      detailLabel: "DingTalk (Stream)",
      docsPath: "/channels/dingtalk",
      docsLabel: "dingtalk",
      blurb: "Connect DingTalk bot messages to OpenClaw over Stream mode.",
      order: 90,
      aliases: ["dingtalk"]
    },
    capabilities: {
      chatTypes: ["direct", "channel"] as ("direct" | "channel")[],
      media: false,
      threads: false,
      reactions: false,
      edit: false,
      unsend: false,
      reply: true,
      effects: false,
      blockStreaming: false
    },
    reload: {
      configPrefixes: ["channels.dingtalk"]
    },
    configSchema: DingTalkConfigSchema,
    config: {
      listAccountIds,
      resolveAccount,
      inspectAccount,
      defaultAccountId: () => DEFAULT_ACCOUNT_ID,
      isEnabled: (account: ResolvedDingTalkAccount) => account.enabled,
      isConfigured: (account: ResolvedDingTalkAccount) => isAccountConfigured(account),
      describeAccount: (account: ResolvedDingTalkAccount) => ({
        accountId: account.accountId,
        name: account.name,
        enabled: account.enabled,
        configured: isAccountConfigured(account),
        mode: "stream",
        allowFrom: formatAllowFrom(account)
      }),
      resolveAllowFrom: ({ cfg, accountId }: { cfg: any; accountId?: string | null }) => formatAllowFrom(resolveAccount(cfg, accountId)),
      formatAllowFrom: ({ allowFrom }: { allowFrom: Array<string | number> }) => allowFrom.map(String),
      setAccountEnabled: ({ cfg, accountId, enabled }: any) => {
        const channelConfig = cfg?.channels?.[CHANNEL_ID] ?? {};
        if (accountId === DEFAULT_ACCOUNT_ID) {
          return {
            ...cfg,
            channels: {
              ...cfg.channels,
              [CHANNEL_ID]: {
                ...channelConfig,
                enabled
              }
            }
          };
        }
        return setAccountEnabledInConfigSection({
          cfg,
          sectionKey: `channels.${CHANNEL_ID}`,
          accountId,
          enabled
        });
      }
    },
    security: {
      resolveDmPolicy: ({ accountId, account }: { accountId?: string | null; account: ResolvedDingTalkAccount }) => resolveDmPolicy(account, accountId ?? account.accountId),
      collectWarnings: ({ account }: { account: ResolvedDingTalkAccount }) => {
        const warnings: string[] = [];
        if (!account.clientId) {
          warnings.push("- DingTalk: clientId 未配置，渠道无法建立 Stream 连接。");
        }
        if (!account.clientSecret) {
          warnings.push("- DingTalk: clientSecret 未配置，渠道无法建立 Stream 连接。");
        }
        if (!account.allowFromAll && account.allowFrom.length === 0) {
          warnings.push("- DingTalk: allowFrom 为空且未设置 '*'，所有用户消息都会被拒绝。");
        }
        if (account.groupReplyAll) {
          warnings.push("- DingTalk: groupReplyAll=true 会响应群内全部文本消息，生产环境请谨慎开启。");
        }
        return warnings;
      }
    },
    status: {
      defaultRuntime: getDefaultRuntimeState(DEFAULT_ACCOUNT_ID),
      buildAccountSnapshot: async ({ account, cfg }: { account: ResolvedDingTalkAccount; cfg: any }) => {
        const runtime = describeRuntime(account.accountId);
        const inspected = inspectAccount(cfg, account.accountId);
        return {
          accountId: account.accountId,
          name: account.name,
          enabled: account.enabled,
          configured: inspected.configured,
          mode: runtime.mode,
          connected: runtime.connected,
          lastConnectedAt: runtime.lastConnectedAt,
          lastMessageAt: runtime.lastMessageAt,
          lastEventAt: runtime.lastEventAt,
          lastError: runtime.lastError,
          lastStartAt: runtime.lastStartAt,
          lastStopAt: runtime.lastStopAt,
          lastDecision: runtime.lastDecision,
          lastMessageId: runtime.lastMessageId,
          lastReplyAt: runtime.lastReplyAt,
          lastReplyError: runtime.lastReplyError,
          allowFrom: inspected.allowFrom,
          credentialSource: "config",
          tokenSource: inspected.tokenSource,
          tokenStatus: inspected.tokenStatus,
          secretSource: inspected.secretSource,
          secretStatus: inspected.secretStatus
        };
      }
    },
    gateway: {
      startAccount: async (ctx: any) => {
        const account = ctx.account as ResolvedDingTalkAccount;
        const accountId = ctx.accountId as string;
        const log = ctx.log;
        const setStatus = (patch: Record<string, unknown>) => {
          const next = writeRuntimeState(accountId, patch as any);
          ctx.setStatus({ ...ctx.getStatus(), ...next });
        };

        if (!ctx.channelRuntime) {
          throw new Error("DingTalk channel requires OpenClaw channelRuntime support");
        }

        if (!account.enabled) {
          logDingTalkEvent({
            log,
            level: "info",
            accountId,
            event: "account_disabled"
          });
          setStatus({ connected: false, lastError: null });
          return waitUntilAbort(ctx.abortSignal);
        }

        if (!isAccountConfigured(account)) {
          logDingTalkEvent({
            log,
            level: "warn",
            accountId,
            event: "account_not_configured"
          });
          setStatus({ connected: false, lastError: null });
          return waitUntilAbort(ctx.abortSignal);
        }

        const client = quietDingTalkClient(new DWClient({
          clientId: account.clientId,
          clientSecret: account.clientSecret,
          keepAlive: true
        }));
        activeClients.set(accountId, client);

        const dedupe = createMessageDedupe();
        const startedAt = Date.now();
        setStatus({
          connected: false,
          lastError: null,
          lastReplyError: null,
          lastStartAt: startedAt,
          lastStopAt: null,
          lastDecision: null,
          lastMessageId: null
        });

        client.registerCallbackListener(TOPIC_ROBOT, (downstream: any) => {
          void (async () => {
            const message = parseRobotMessage(downstream.data);
            try {
              await processRobotMessage(message, {
                cfg: ctx.cfg,
                account,
                log,
                channelRuntime: ctx.channelRuntime,
                setStatus,
                startedAt,
                dedupe,
                unsupportedReply: async ({ sessionWebhook, text, sessionWebhookExpiredTime }) => {
                  await sendSessionWebhookReply({
                    sessionWebhook,
                    sessionWebhookExpiredTime,
                    text
                  });
                },
                dispatchReply: async ({ ctx: replyCtx, cfg, sessionWebhook }) => {
                  await ctx.channelRuntime.reply.dispatchReplyWithBufferedBlockDispatcher({
                    ctx: replyCtx,
                    cfg,
                    dispatcherOptions: {
                      deliver: async (payload: any) => {
                        const text = resolvePayloadText(payload);
                        if (!text) {
                          return;
                        }
                        try {
                          const result = await sendSessionWebhookReply({
                            sessionWebhook,
                            sessionWebhookExpiredTime: message.sessionWebhookExpiredTime,
                            text
                          });
                          setStatus({
                            lastDecision: "reply_sent",
                            lastMessageId: message.msgId,
                            lastReplyAt: Date.now(),
                            lastReplyError: null,
                            lastError: null
                          });
                          logDingTalkEvent({
                            log,
                            level: "info",
                            accountId,
                            event: "reply_sent",
                            fields: {
                              chatType: message.conversationType,
                              conversationId: message.conversationId,
                              decision: "reply_sent",
                              msgId: message.msgId,
                              senderStaffId: message.senderStaffId,
                              webhookTarget: result.webhookTarget
                            }
                          });
                        } catch (error) {
                          const summary = summarizeReplyError(error);
                          setStatus({
                            lastDecision: "reply_failed",
                            lastMessageId: message.msgId,
                            lastReplyError: summary.message,
                            lastError: summary.message
                          });
                          logDingTalkEvent({
                            log,
                            level: "error",
                            accountId,
                            event: "reply_failed",
                            fields: {
                              bodyPreview: summary.bodyPreview,
                              chatType: message.conversationType,
                              code: summary.code,
                              conversationId: message.conversationId,
                              decision: "reply_failed",
                              msgId: message.msgId,
                              senderStaffId: message.senderStaffId,
                              status: summary.status,
                              webhookTarget: summary.webhookTarget
                            }
                          });
                          throw error;
                        }
                      },
                      onError: (error: unknown, info: { kind: string }) => {
                        const summary = summarizeReplyError(error);
                        const messageText = `DingTalk ${info.kind} reply failed: ${summary.message}`;
                        setStatus({
                          lastDecision: "reply_failed",
                          lastMessageId: message.msgId,
                          lastReplyError: messageText,
                          lastError: messageText
                        });
                        logDingTalkEvent({
                          log,
                          level: "error",
                          accountId,
                          event: "reply_failed",
                          fields: {
                            bodyPreview: summary.bodyPreview,
                            code: summary.code,
                            conversationId: message.conversationId,
                            decision: "reply_failed",
                            kind: info.kind,
                            msgId: message.msgId,
                            status: summary.status,
                            webhookTarget: summary.webhookTarget
                          }
                        });
                      }
                    }
                  });
                }
              });
            } catch (error) {
              const errorText = error instanceof Error ? error.message : String(error);
              setStatus({
                lastDecision: "inbound_failed",
                lastMessageId: message.msgId,
                lastError: errorText
              });
              logDingTalkEvent({
                log,
                level: "error",
                accountId,
                event: "inbound_failed",
                fields: {
                  conversationId: message.conversationId,
                  decision: "inbound_failed",
                  msgId: message.msgId,
                  senderStaffId: message.senderStaffId
                }
              });
            }
          })();
        });

        try {
          await client.connect();
          logDingTalkEvent({
            log,
            level: "info",
            accountId,
            event: "stream_connected"
          });
          setStatus({
            connected: true,
            lastConnectedAt: Date.now(),
            lastDecision: "stream_connected",
            lastError: null
          });
        } catch (error) {
          const errorText = `DingTalk stream connect failed: ${String(error)}`;
          setStatus({
            connected: false,
            lastDecision: "stream_connect_failed",
            lastError: errorText
          });
          logDingTalkEvent({
            log,
            level: "error",
            accountId,
            event: "stream_connect_failed"
          });
          activeClients.delete(accountId);
          throw new Error(errorText);
        }

        try {
          await waitUntilAbort(ctx.abortSignal);
        } finally {
          activeClients.delete(accountId);
          client.disconnect();
          setStatus({
            connected: false,
            lastDecision: "stream_stopped",
            lastStopAt: Date.now()
          });
          logDingTalkEvent({
            log,
            level: "info",
            accountId,
            event: "stream_stopped"
          });
        }
      },
      stopAccount: async (ctx: any) => {
        const client = activeClients.get(ctx.accountId);
        if (client) {
          client.disconnect();
          activeClients.delete(ctx.accountId);
        }
        const next = writeRuntimeState(ctx.accountId, {
          connected: false,
          lastDecision: "stream_stopped",
          lastStopAt: Date.now()
        });
        ctx.setStatus({ ...ctx.getStatus(), ...next });
      }
    }
  };
}
