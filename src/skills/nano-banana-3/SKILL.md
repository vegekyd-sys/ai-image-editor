---
name: nano-banana-3
description: Estimate a metric depth map or camera-space surface normals from a single image with Nano Banana 3.
allowed-tools: generate_image
metadata:
  makaron:
    builtIn: true
    userSelectable: false
    manifestVisible: false
    tipsEnabled: false
    tags: [depth, normal, image]
---

# Nano Banana 3 geometry maps

Use this for a requested depth map (深度图) or surface normal map (法线图, 法向图). A request for background blur, relighting, a cutout or movable layers alone does not require a map. Respect explicit model choices.

1. Identify the source photo and keep its original Media Index. Ask for a missing source or resolve an ambiguous target before generation.
2. Call `generate_image` once per requested map with `model="gemini-3"`, the same source `media_index`, and the appropriate `nanoBananaTask`. Both maps cost two image generations. Never feed the first map into the second. No mask, aspect ratio, extra references, transparency or SVG.
3. Supply a short `editPrompt` describing the intended geometry. For glass specify the glass surface or the scene behind it as requested. For clothing follow real folds and ignore printed graphics. The adapter supplies the RGB encoding, high reasoning and lossless 2K PNG by default. Use 1K if requested.
4. Deliver each original PNG with its Media Index and encoding. Keep successful outputs on partial failure. Preserve unresolved request IDs and do not repeat paid calls. Verify size, framing and important edges before compositing. Never promise calibrated measurements or exact pixel correspondence.

| Task | Interpretation |
| --- | --- |
| `depth` | Estimated metric depth. Near black through red, yellow, green, cyan, blue and pink to white at infinity. Use the Google metric palette for distances. Luminance alone cannot recover depth. |
| `normal` | Camera-space normals with axes right, up and toward camera. Decode raw 8-bit RGB as `normalize(1-R/127.5, G/127.5-1, B/127.5-1)`. Discard near-zero vectors. A front-facing patch is approximately (128,128,255). Tangent-space game textures need mesh-specific conversion. |

If the user explicitly asks for another encoding, such as white-near grayscale, explain the conversion and keep the original PNG available. Do not label an unconverted rainbow map as grayscale.
