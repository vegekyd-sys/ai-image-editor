---
name: ai-video-gen
description: >
  Makaron adapter with native support for OpenMontage's ai-video-gen
  craft skill, using existing Makaron tools and durable project outputs.
allowed-tools: read_file analyze_image analyze_video generate_image generate_animation transcribe_audio run_code write_file
metadata:
  makaron:
    icon: "▶"
    color: "#d946ef"
    tipsEnabled: false
    builtIn: true
    userSelectable: false
    manifestVisible: false
    sourceProject: "openmontage"
    sourceSkill: "ai-video-gen"
    sourceKind: "agent-skill"
    supportLevel: "native"
    adapterFamily: "video-generation"
    canonicalSkill: "photo-to-video"
    tags: [openmontage, agent-skill, video-generation, native]
---

# Ai Video Gen

This is a Makaron-native adaptation of the OpenMontage capability. Preserve the
production intent, but use Makaron's existing tools and workspace contract. Do
not invoke OpenMontage Python tools, HyperFrames, or unexposed provider APIs.

## Required Reading

1. Follow this adapter before using tools.

## Execution Contract

- Use Makaron video models and their real reference limits. With no source, call generate_animation as native text-to-video; with images, use image/reference-to-video; with a video, use the supported video-edit route. Submit once. Preserve the requested provider when supported; otherwise disclose the mapped native model and do not silently substitute.
- Choose the Makaron model from the user request or active app selection, keep duration/aspect/reference count within that model contract, and submit one generation without inventing an intermediate image.
- Keep provider and runtime claims honest. An adapted skill preserves the goal,
  not an unavailable vendor implementation.
- Use project timeline media and workspace files as the source of truth.
- For auto-approved Studio Runs, batch adjacent text stages when possible,
  preview hook/body/end in one contact sheet, publish once, and materialize once.
- If the exact capability is unavailable, stop with the concrete gap instead of
  silently producing a different class of result.

## Completion

Return a submitted or completed video with the selected model, duration, references, and next action made explicit.

## Seedance 2.6

Only an explicit request for Mature Mode on this job or a confirmed Mature Mode retry enables `content_filter: false` (+10%) for quotes and submissions. For Seedance Mature Mode without a version, select `seedance-2.6` Standard at 720p. Flash does not support it. Ask before switching an explicit model. Never infer consent from subject matter or a previous attempt.

When the user names only Seedance, use `seedance-2.6-flash` at 720p for pricing, generation, editing, extension and Retake. Honor explicit model and size choices. Use 1080p only for an explicit selection or a required delivery size. High quality alone stays at 720p. When the user names Seedance 2.5 without a size, explicitly request Eco at 720p unless they chose another variant. Use `seedance-2.6-flash` for Flash (720p/1080p, 10 images, 5 videos, 5 audios, edit one video, extend one video alone). Use `seedance-2.6` for standard. Both bill video inputs at output + max(input, output) seconds. Standard limits follow. Generate 4–30 whole seconds at 720p (default), 1080p or 4k with optional synchronized sound. Use up to 30 reference images, 10 MP4s and 10 MP3/WAV clips, each clip 2–30s, up to 30s per modality. Use @Image1, @Video1 and @Audio1. For fixed boundaries select image-to-video with one or two images alone and auto aspect. Edit follows the first video (at least 4s). Extend adds new footage forward. Preserve the billing request ID across retries.

## Muse Video 2

Use `muse-video-2` when selected. Request 4–30 whole seconds at 720p with native sound. For a locked opening, use one image alone with `image_workflow="image-to-video"`. Otherwise use text or up to 20 image and 5 audio references (first 30s each). Bind timeline media with `<<<media_N>>>` and audio with `<<<audio_N>>>`. Describe who speaks, what moves and when sound cues land.

Use `video_operation="edit"` for changes to footage or generate with video references (up to five MP4s, ≥4s each and ≤30s total). For `extend`, give one video ≥4s and describe only what happens next. The last 30s provide context. Return only the new clip unless the user asks to join it. Quotes include processed input video and new output seconds.

## Kling 4.0

Explicit `kling-4.5` Preview supports 3–45s text or a JPG/PNG first frame and optional last frame. For characters, props or settings rather than locked frames, set image_workflow=reference-to-video and use 1–9 JPG/PNG timeline markers <<<media_N>>>. They become @Image1, @Image2 etc. in selected timeline order, not mention order. Include image_workflow and image_count in a requested reference quote. Omit image_workflow for promotion. Default 480p drafts can be promoted with draft_task_id to separately billed 1080p before the reported expiration. Keep the same account, original channel and duration. Include draft_task_id in conversion quotes. Do not switch models. With multiple references, an opening collage may take up part of the video duration. Keep the full original unless asked to trim.

Opt in with `kling-4`: native text/reference generation, integer 3–30s at 720p/1080p; max 10 images / 5 videos, no audio references. Video inputs each >=3s, total <=30s. Typed edit requires exactly one video and preserves its audio/canvas. Keyframe I2V and extend are not exposed. Retake defaults to Kling 4.0 at 720p and supports original audio only. `kling-4-flash` (Kling 4.0 Flash) is the faster, lower-cost variant with the same inputs and edit route, but integer 3–20s, 720p only and video inputs <=20s total. Never substitute one Kling 4 variant for the other.
