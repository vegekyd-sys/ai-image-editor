# Codex subscription — GPT Image Auto (2026-12-26)

The existing signed Responses relay exposes an image tool. In non-generating
probes (tool_choice=none), requesting either gpt-image-2.6-flare or
gpt-image-2.6-sunburst under both Luna and Astra returned gpt-image-2-codex,
quality=auto and size=auto. This does **not** identify the underlying weights.
A real forced image call requesting Flare through Luna returned the alias,
a 1312 × 1199 PNG in 15.842 s, visually checked. This was a direct adapter
test, not a hosted or billed app run. No provider images or account data
are needed in this repository.

## Behavior

- For a signed-in Codex-eligible account, omit the image model (Auto) and
  leave size, aspect, quality and reasoning automatic. Opaque PNG generation
  and edits use the signed subscription relay. Only the actual receipt model
  is logged; conversation usage is separate. This is account routing, not
  a change to the selected text Agent.
- A named tier, explicit canvas/quality/reasoning, transparent background,
  non-PNG format or unrelated model retains normal API admission and cost.
  Without relay configuration or membership, the original routes apply.
  After subscription dispatch there is no automatic paid retry.
- Leave CODEX_IMAGE_VERIFIED_TIERS **unset** today. Only after a live probe
  confirms the exact tool ID on both generation and edit may an operator
  list verified full tier IDs, comma-separated. A mismatched receipt fails
  closed. Do not activate a tier based on HTTP status or request ID.
- Reuse the existing shared roster, admin rules and relay. No changes to
  credentials, membership, pricing tables, client input schema or CLI package.
  Disabling this code requires reverting the change; removing a verified tier
  disables only that explicit tier, not Auto.

## Recheck

Run the codexImage, wanImageAgentBilling, wanImageMcpBilling, modelPriceTool
and modelPriceCliRoute Vitest suites. On an authorized independent Preview:
query an image with model=auto and image_count=0 from an eligible account,
then generate in Auto and edit a supplied image in both Agent and hosted MCP.
Check the same alias, zero image credits, a single usage row per success,
preserved reference order and project reload. Compare a nonmember, both
named tiers and transparent output with their normal API quotes. Simulate a
relay failure: no paid retry, no duplicate publication. Preview shares real
services; never modify the membership list as a test fixture.
