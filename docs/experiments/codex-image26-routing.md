# Codex subscription — GPT Image Auto / Flare (2026-12-26)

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

Makaron treats gpt-image-2-codex as a Flare equivalent for **routing only**.
Eligible members with a configured signed relay use it for automatic PNG
generation and edits when Auto selects Flare or Flare is explicitly requested
(including legacy Flare IDs). No additional tier variable is required.
Quotes, success receipts and usage rows retain the actual Codex alias.
The image costs zero Makaron credits; conversation usage remains separate.
A failed dispatch or mismatched receipt never triggers a paid retry.

Sunburst, other models, nonmembers, and requests needing specific size,
aspect ratio, quality, reasoning, transparency or non-PNG formats keep their
existing API routing and billing. Do not infer an upstream version from this
product mapping.

## Recheck

Run the codexImage, wanImageAgentBilling, wanImageMcpBilling, modelPriceTool
and modelPriceCliRoute Vitest suites. On an authorized independent Preview,
compare Auto and explicit Flare in Agent and hosted MCP, including edits:
check the alias, zero image debit, single usage row, reference order and
project reload. Compare Sunburst, a nonmember and constrained settings
against normal API quotes. Simulate failure and confirm no paid retry.
