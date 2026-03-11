import { describe, expect, it } from "vitest";
import { DEFAULT_ACCOUNT_ID } from "openclaw/plugin-sdk/compat";
import { describeAccount, formatAllowFrom, inspectAccount, isAccountConfigured, isSenderAllowed, listAccountIds, resolveAccount } from "./accounts.js";

describe("accounts", () => {
  it("lists default and named accounts", () => {
    const cfg = {
      channels: {
        dingtalk: {
          clientId: "ding-app",
          clientSecret: "secret",
          accounts: {
            ops: {
              clientId: "ding-ops",
              clientSecret: "ops-secret"
            }
          }
        }
      }
    };

    expect(listAccountIds(cfg)).toEqual([DEFAULT_ACCOUNT_ID, "ops"]);
  });

  it("resolves allowFrom wildcard", () => {
    const account = resolveAccount({
      channels: {
        dingtalk: {
          clientId: "ding-app",
          clientSecret: "secret",
          allowFrom: "*"
        }
      }
    });

    expect(account.allowFromAll).toBe(true);
    expect(formatAllowFrom(account)).toEqual(["*"]);
    expect(isSenderAllowed(account, "anyone")).toBe(true);
  });

  it("marks account unconfigured without credentials", () => {
    const account = resolveAccount({ channels: { dingtalk: {} } });
    expect(isAccountConfigured(account)).toBe(false);
    expect(describeAccount({ channels: { dingtalk: {} } }).configured).toBe(false);
  });

  it("inspects secret refs without forcing runtime resolution", () => {
    const inspected = inspectAccount({
      channels: {
        dingtalk: {
          clientId: { source: "env", id: "DINGTALK_CLIENT_ID" },
          clientSecret: { source: "env", id: "DINGTALK_CLIENT_SECRET" }
        }
      }
    });

    expect(inspected.configured).toBe(true);
    expect(inspected.tokenSource).toBe("secretRef");
    expect(inspected.tokenStatus).toBe("configured_unavailable");
    expect(inspected.secretStatus).toBe("configured_unavailable");
  });
});
