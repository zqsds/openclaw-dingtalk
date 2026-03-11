# OpenClaw DingTalk Plugin

DingTalk Stream channel plugin for OpenClaw.

This plugin focuses on a stable text MVP:
- DingTalk Stream mode inbound connection
- Direct chat and group chat support
- Group chats require `@bot` by default
- Replies are sent back through the current message `sessionWebhook`
- Conservative leading-mention cleanup for better group chat UX
- Structured logs for receive / decision / reply troubleshooting

Current v1 limits:
- Text only
- No webhook mode
- No media upload/download
- No cards
- No arbitrary proactive messaging target API

## Install

From npm:

```bash
openclaw plugins install @zqsds/dingtalk
openclaw plugins enable dingtalk
openclaw gateway restart
```

For local development:

```bash
cd /Users/qiang/.openclaw/workspace/openclaw-dingtalk
npm install
openclaw plugins install --link /Users/qiang/.openclaw/workspace/openclaw-dingtalk
openclaw plugins enable dingtalk
openclaw gateway restart
```

## DingTalk setup

1. Create an internal enterprise app in DingTalk Open Platform.
2. Enable the bot capability for the app.
3. Turn on Stream mode for the bot.
4. Copy the app `AppKey` and `AppSecret`.
5. Grant the minimum permissions needed for bot messaging and basic sender identity.

## OpenClaw config

Add `channels.dingtalk` to your OpenClaw config file, usually `/Users/qiang/.openclaw/openclaw.json`:

```json
{
  "channels": {
    "dingtalk": {
      "clientId": "dingxxxxxxxxxxxx",
      "clientSecret": "xxxxxxxxxxxxxxxx",
      "allowFrom": ["staff_id_1", "staff_id_2"],
      "groupReplyAll": false,
      "accounts": {
        "default": {
          "name": "OpenClaw DingTalk"
        }
      }
    }
  }
}
```

Quick notes:
- `allowFrom: "*"` is okay for short live debugging, but tighten it before production.
- `groupReplyAll: false` means group messages only trigger when the bot is mentioned.
- `clientId` / `clientSecret` may be inline strings or SecretRef objects. Read-only status commands use safe inspection and do not require secret materialization.

## Group behavior

- Direct chat: allowed senders are always handled.
- Group chat: by default, only `@bot` messages are handled.
- Leading bot mentions are stripped conservatively:
  - `@机器人 /model` -> `/model`
  - `@机器人：你好` -> `你好`
  - `@机器人 @机器人 帮我总结` -> `帮我总结`
  - `@同事 帮我问下 @机器人` stays unchanged in body text
- Non-text messages receive: `首版仅支持文本消息`

## Observability

Check gateway logs here:

```bash
tail -n 200 /Users/qiang/.openclaw/logs/gateway.log
```

The plugin logs structured events such as:
- `received`
- `group_not_mentioned`
- `sender_not_allowed`
- `routed_to_agent`
- `reply_sent`
- `reply_failed`

Logged fields include `msgId`, `conversationId`, `senderStaffId`, `msgtype`, `mentionedBot`, and decision code.

Privacy and safety notes:
- The plugin does not log `clientSecret`, access tokens, or the full `sessionWebhook`.
- The upstream DingTalk Stream SDK is wrapped to suppress secret-leaking debug output.

## Validation

```bash
npm test
npx tsc --noEmit
openclaw doctor --non-interactive
openclaw gateway restart
```

## Publishing checklist

```bash
npm pack
openclaw plugins install ./zqsds-dingtalk-0.2.0.tgz
openclaw doctor --non-interactive
openclaw gateway restart
```

## Chinese notes

- 首版仅支持文本消息。
- 群聊默认需要 `@机器人` 才会触发。
- 日志已做敏感信息收敛，不打印 `clientSecret`、access token、完整 `sessionWebhook`。
- 如果你准备在生产使用，建议尽快把 `allowFrom` 从 `"*"` 收紧为明确 `staffId` 白名单。
