import { DEFAULT_ACCOUNT_ID, normalizeResolvedSecretInputString } from "openclaw/plugin-sdk/compat";
import type { DingTalkAccountConfig, DingTalkAllowFrom, DingTalkChannelConfig, ResolvedDingTalkAccount } from "./types.js";

function getChannelConfig(cfg: any): DingTalkChannelConfig | undefined {
  return cfg?.channels?.dingtalk;
}

function hasTopLevelAccountConfig(channelCfg: DingTalkChannelConfig | undefined): boolean {
  if (!channelCfg) {
    return false;
  }
  return [
    channelCfg.enabled,
    channelCfg.name,
    channelCfg.clientId,
    channelCfg.clientSecret,
    channelCfg.allowFrom,
    channelCfg.groupReplyAll
  ].some((value) => value !== undefined);
}

function normalizeString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeAllowEntry(value: string): string {
  return value.trim().toLowerCase();
}

function resolveAllowFrom(raw: DingTalkAllowFrom | undefined): { allowFromAll: boolean; allowFrom: string[] } {
  if (raw === "*") {
    return { allowFromAll: true, allowFrom: [] };
  }
  const values = Array.isArray(raw) ? raw : [];
  return {
    allowFromAll: false,
    allowFrom: values.map(normalizeAllowEntry).filter(Boolean)
  };
}

function resolveSecret(value: unknown, path: string): string {
  const inline = normalizeString(value);
  if (inline) {
    return inline;
  }
  return normalizeResolvedSecretInputString({ value, path }) ?? "";
}

function mergeAccountConfig(channelCfg: DingTalkChannelConfig | undefined, accountId: string): DingTalkAccountConfig {
  const topLevel: DingTalkAccountConfig = channelCfg ?? {};
  const accountLevel = channelCfg?.accounts?.[accountId] ?? {};
  return {
    enabled: accountLevel.enabled ?? topLevel.enabled,
    name: accountLevel.name ?? topLevel.name,
    clientId: accountLevel.clientId ?? topLevel.clientId,
    clientSecret: accountLevel.clientSecret ?? topLevel.clientSecret,
    allowFrom: accountLevel.allowFrom ?? topLevel.allowFrom,
    groupReplyAll: accountLevel.groupReplyAll ?? topLevel.groupReplyAll
  };
}

function resolveCredentialPath(channelCfg: DingTalkChannelConfig | undefined, accountId: string, key: "clientId" | "clientSecret"): string {
  return channelCfg?.accounts?.[accountId]?.[key] !== undefined
    ? `channels.dingtalk.accounts.${accountId}.${key}`
    : `channels.dingtalk.${key}`;
}

function inspectCredential(value: unknown): { source: "config" | "secretRef" | "missing"; status: "available" | "configured_unavailable" | "missing" } {
  const inline = normalizeString(value);
  if (inline) {
    return {
      source: "config",
      status: "available"
    };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return {
      source: "secretRef",
      status: "configured_unavailable"
    };
  }
  return {
    source: "missing",
    status: "missing"
  };
}

export function listAccountIds(cfg: any): string[] {
  const channelCfg = getChannelConfig(cfg);
  if (!channelCfg) {
    return [];
  }

  const ids = new Set<string>();
  if (hasTopLevelAccountConfig(channelCfg)) {
    ids.add(DEFAULT_ACCOUNT_ID);
  }
  for (const accountId of Object.keys(channelCfg.accounts ?? {})) {
    ids.add(accountId);
  }
  return Array.from(ids);
}

export function resolveAccount(cfg: any, accountId?: string | null): ResolvedDingTalkAccount {
  const id = accountId?.trim() || DEFAULT_ACCOUNT_ID;
  const channelCfg = getChannelConfig(cfg);
  const merged = mergeAccountConfig(channelCfg, id);
  const allowConfig = resolveAllowFrom(merged.allowFrom);
  const clientIdPath = resolveCredentialPath(channelCfg, id, "clientId");
  const clientSecretPath = resolveCredentialPath(channelCfg, id, "clientSecret");

  return {
    accountId: id,
    enabled: merged.enabled !== false,
    name: normalizeString(merged.name),
    clientId: resolveSecret(merged.clientId, clientIdPath),
    clientSecret: resolveSecret(merged.clientSecret, clientSecretPath),
    allowFromAll: allowConfig.allowFromAll,
    allowFrom: allowConfig.allowFrom,
    groupReplyAll: merged.groupReplyAll === true
  };
}

export function inspectAccount(cfg: any, accountId?: string | null) {
  const id = accountId?.trim() || DEFAULT_ACCOUNT_ID;
  const channelCfg = getChannelConfig(cfg);
  const merged = mergeAccountConfig(channelCfg, id);
  const allowConfig = resolveAllowFrom(merged.allowFrom);
  const clientIdMeta = inspectCredential(merged.clientId);
  const clientSecretMeta = inspectCredential(merged.clientSecret);

  return {
    accountId: id,
    name: normalizeString(merged.name),
    enabled: merged.enabled !== false,
    configured: clientIdMeta.status !== "missing" && clientSecretMeta.status !== "missing",
    mode: "stream",
    allowFrom: allowConfig.allowFromAll ? ["*"] : allowConfig.allowFrom,
    tokenSource: clientIdMeta.source,
    tokenStatus: clientIdMeta.status,
    secretSource: clientSecretMeta.source,
    secretStatus: clientSecretMeta.status,
    clientIdPath: resolveCredentialPath(channelCfg, id, "clientId"),
    clientSecretPath: resolveCredentialPath(channelCfg, id, "clientSecret")
  };
}

export function isAccountConfigured(account: ResolvedDingTalkAccount): boolean {
  return Boolean(account.clientId && account.clientSecret);
}

export function formatAllowFrom(account: ResolvedDingTalkAccount): string[] {
  return account.allowFromAll ? ["*"] : account.allowFrom;
}

export function isSenderAllowed(account: ResolvedDingTalkAccount, senderStaffId: string | undefined): boolean {
  if (account.allowFromAll) {
    return true;
  }
  const normalized = normalizeString(senderStaffId)?.toLowerCase();
  if (!normalized) {
    return false;
  }
  return account.allowFrom.includes(normalized);
}

export function describeAccount(cfg: any, accountId?: string | null) {
  const account = resolveAccount(cfg, accountId);
  const inspected = inspectAccount(cfg, accountId);
  return {
    accountId: account.accountId,
    name: account.name,
    enabled: account.enabled,
    configured: isAccountConfigured(account),
    mode: "stream",
    allowFrom: formatAllowFrom(account),
    tokenSource: inspected.tokenSource,
    tokenStatus: inspected.tokenStatus,
    secretSource: inspected.secretSource,
    secretStatus: inspected.secretStatus
  };
}
