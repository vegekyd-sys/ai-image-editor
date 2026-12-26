# Codex subscription — GPT Image Auto (2026-12-26)

The existing signed Responses relay exposes an image tool. In non-generating
probes (tool_choice=none), requesting either gpt-image-2.6-flare or
gpt-image-2.6-sunburst under both Luna and Astra returned gpt-image-2-codex,
quality=auto and size=auto. This does **not** identify the underlying weights.
A real forced image call requesting Flare through Luna returned the alias,
a 1312 × 1199 PNG in 15.842 s, visually checked. This was a direct adapter
test, not a hosted or billed app run. No provider images or account data
are needed in this repository.

## Evidence and decision

[OpenAI's announcement](https://openai.com/index/introducing-images-2-6/)
confirms Codex availability, not a mapping from the alias to either API tier.
[Codex 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/ext/image-generation/src/tool.rs#L74)
requests gpt-image-2 for both generation and editing; this is a client ID,
not evidence of backend weights. The sample C2PA action says only gpt-image.
[Community observations](https://github.com/openai/codex/issues/59890)
also report the alias even when requesting Sunburst.

Keep CODEX_IMAGE_VERIFIED_TIERS **unset**. Auto and both named tiers
retain their original API routes and billing even for subscription members.
The alias is not eligible. A zero image credit quote requires membership,
a configured relay, supported automatic settings and an explicitly verified
exact planned tier. Do not activate based on HTTP success or a requested ID.

## Recheck

Run the codexImage, wanImageAgentBilling, wanImageMcpBilling, modelPriceTool
and modelPriceCliRoute Vitest suites. Confirm the default Auto plan and
both named tiers skip the subscription relay. Check original API billing.
Before enabling any tier, verify the effective model ID in both generation
and edit on an authorized independent Preview. Only list verified full tier
IDs, comma-separated, in CODEX_IMAGE_VERIFIED_TIERS. Then check Agent and
hosted MCP for exact receipt, zero image debit, single usage row, reference
order and project reload. A mismatched receipt or relay failure must stop
without paid resubmission. Nonmembers and unsupported formats stay on API.
