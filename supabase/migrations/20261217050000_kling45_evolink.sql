-- Leave the original tariff available for fal draft conversion and old app versions.
-- Separate IDs prevent new submissions from silently using old pricing before rollout.
INSERT INTO public.media_pricing (id,kind,model_id,resolution,operation,output_usd_per_second)
VALUES
('video:kling-4.5-evolink:480p:generate','video','kling-4.5-evolink','480p','generate',0.0441),
('video:kling-4.5-evolink:1080p:generate','video','kling-4.5-evolink','1080p','generate',0.1773)
ON CONFLICT (id) DO NOTHING;
