import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { DingTalkRuntimeState } from "./types.js";

let runtime: OpenClawPluginApi["runtime"] | null = null;
const stateByAccount = new Map<string, DingTalkRuntimeState>();

function createDefaultRuntimeState(accountId: string): DingTalkRuntimeState {
  return {
    accountId,
    mode: "stream",
    connected: false,
    lastConnectedAt: null,
    lastMessageAt: null,
    lastEventAt: null,
    lastError: null,
    lastStartAt: null,
    lastStopAt: null,
    lastDecision: null,
    lastMessageId: null,
    lastReplyAt: null,
    lastReplyError: null
  };
}

export function setDingTalkRuntime(next: OpenClawPluginApi["runtime"]): void {
  runtime = next;
}

export function getDingTalkRuntime(): OpenClawPluginApi["runtime"] {
  if (!runtime) {
    throw new Error("DingTalk runtime has not been initialized");
  }
  return runtime;
}

export function readRuntimeState(accountId: string): DingTalkRuntimeState | undefined {
  return stateByAccount.get(accountId);
}

export function writeRuntimeState(accountId: string, patch: Partial<DingTalkRuntimeState>): DingTalkRuntimeState {
  const current = stateByAccount.get(accountId) ?? createDefaultRuntimeState(accountId);
  const next = { ...current, ...patch };
  stateByAccount.set(accountId, next);
  return next;
}

export function clearRuntimeState(accountId: string): void {
  stateByAccount.delete(accountId);
}

export function getDefaultRuntimeState(accountId: string): DingTalkRuntimeState {
  return createDefaultRuntimeState(accountId);
}
