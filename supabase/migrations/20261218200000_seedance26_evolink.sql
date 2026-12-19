-- EvoLink public USD/s rates, 2026-12-19. Video tariff applies to both output and max(input, output).
INSERT INTO public.media_pricing
(id,kind,model_id,resolution,operation,output_usd_per_second,video_reference_usd_per_second,
 input_usd_per_second,input_usd_per_image,free_image_references,markup,unfiltered_multiplier)
SELECT 'video:' || model || ':' || res || ':' || op, 'video', model, res, op, base, ref, 0, 0, n, 2, 1
FROM (VALUES ('seedance-2.6','720p',0.313,0.191,30),
             ('seedance-2.6','1080p',0.781,0.475,30),
             ('seedance-2.6','4k',1.250,0.766,30),
             ('seedance-2.6-flash','720p',0.152,0.091,10),
             ('seedance-2.6-flash','1080p',0.304,0.181,10)) rates(model,res,base,ref,n)
CROSS JOIN (VALUES ('generate'),('edit'),('extend')) operations(op)
ON CONFLICT (id) DO NOTHING;
