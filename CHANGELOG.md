# Changelog

## 0.2.0 - 2026-03-11
- add conservative group mention normalization for DingTalk inbound text
- add structured observability for receive / decision / reply flows
- add runtime status fields for last decision, last event, last reply, and reply errors
- add safe read-only account inspection for SecretRef based configs
- prepare package metadata, README, license, and CI for third-party publication

## 0.1.0 - 2026-03-11
- initial DingTalk Stream MVP for OpenClaw
- support direct chat and mention-gated group chat
- reply through DingTalk session webhook
- reject non-text inbound messages with a fixed reply
