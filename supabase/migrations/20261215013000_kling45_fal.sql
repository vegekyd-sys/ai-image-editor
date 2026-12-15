-- Service-only reservation records bind fal draft handles to their authenticated owner.
ALTER TABLE public.mcp_video_reservations ADD COLUMN IF NOT EXISTS kling_draft jsonb;
INSERT INTO public.media_pricing (id,kind,model_id,resolution,operation,output_usd_per_second)
VALUES
('video:kling-4.5:480p:generate','video','kling-4.5','480p','generate',0.049),
('video:kling-4.5:1080p:generate','video','kling-4.5','1080p','generate',0.197)
ON CONFLICT (id) DO NOTHING;
