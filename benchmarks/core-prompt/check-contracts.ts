import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createTools } from '../../src/lib/agent-tools';
import { buildSystemPrompt } from '../../src/lib/agent';
import { bundleAgentPrompt, AGENT_PROMPT_BUNDLES } from '../../src/lib/agent-prompt-bundles';

async function main() {
 const read=(p:string)=>fs.readFileSync(p,'utf8');
 const baseline=JSON.parse(read('benchmarks/core-prompt/baseline.json'));
 const klingAmendment=JSON.parse(read('benchmarks/core-prompt/kling-retirement-amendments.json'));
 assert.ok(klingAmendment.reason.trim());
 const currentKlingContract=(text:string)=>klingAmendment.replacements.reduce((result:string,[from,to]:[string,string])=>result.replaceAll(from,to),text);
 const core=read('src/lib/prompts/agent.md');
 const video=bundleAgentPrompt('prompts/animate.md',read('src/lib/prompts/animate.md'));
 const coding=bundleAgentPrompt('prompts/agent-coding.md',read('src/lib/prompts/agent-coding.md'));
 const effective=[core,video,coding].join('\n\n');
 const paragraphs=baseline.agent.split(/\n\s*\n/).filter((s:string)=>s.trim());
 const paragraphAmendments=JSON.parse(read('benchmarks/core-prompt/core-paragraph-amendments.json'));
 const coverage=paragraphs.map((text:string,index:number)=>{
  const id=`core-${index+1}`;
  const amendment=paragraphAmendments[id];
  if(amendment){
   assert.equal(createHash('sha256').update(text).digest('hex'),amendment.baselineSha256,`Core amendment baseline mismatch: ${id}`);
   assert.ok(amendment.reason.trim(),`Core amendment needs a reason: ${id}`);
   assert.ok(amendment.replacement.trim(),`Core amendment needs its complete replacement: ${id}`);
  }
  const activeText=amendment?.replacement ?? text;
  return {id,text,...(amendment?{amendment:amendment.reason}:{}),owner:core.includes(activeText)?'core':video.includes(activeText)?'video':coding.includes(activeText)?'coding':null};
 });
 for(const id of Object.keys(paragraphAmendments))assert.ok(coverage.some((item:any)=>item.id===id),`Unknown core amendment: ${id}`);
 assert.deepEqual(coverage.filter((x:any)=>!x.owner),[], 'Every original core paragraph needs an exact owner');
 // The frozen rollback stays byte-for-byte intact; the active guide gains
 // the verified H3 Max capability and user-selected Seedance 2.5 Eco default.
 const activeVideoDescription=currentKlingContract(baseline.toolDescriptions.video).replace(
  'MuleRouter accepts provider-readable MP4/MOV',
  'Keep reference audio to 15 seconds total. MioRouter accepts provider-readable MP4/MOV').replace(
  'reference-to-video at 480p/768p (default',
  'reference-to-video at 480p/768p/1080p (default').replace(
  'Use `seedance-2.5` for a non-NSFW single 21-30 second generation',
  'Use `seedance-2.5-eco` for a non-NSFW single 21-30 second generation').replace(
  'up to 30 seconds, while older models remain shorter.',
  'up to 30 seconds; HappyWan supports up to 45 seconds.').replace(
  'defaults to Seedance 2.5. Explicit Kling 4.0',
  'defaults to Seedance 2.5. Ordinary 31-45 second Auto generation uses HappyWan in a single call; pass the exact whole-second output duration. HappyWan generation supports 2–45 seconds. Explicit Kling 4.0').replace(
  'Use Kling 4.0 (`kling-4`) when the user wants 1080p and chose no model.',
  'Use Kling 4.0 (`kling-4`) for compatible 1080p requests through 30 seconds when the user chose no model.');
 assert.ok(video.includes(activeVideoDescription));
 assert.ok(coding.includes(baseline.toolDescriptions.coding));
 assert.ok(coding.includes(baseline.workspaceAuthoring));
 // Keep the historical refactor baseline frozen; later intentional fixes have
 // explicit, reviewed amendments instead of silently rewriting the old baseline.
 const amendments=JSON.parse(read('benchmarks/core-prompt/contract-amendments.json'));
 for(const [p,amendment]of Object.entries(amendments) as Array<[string,{baselineSha256:string;sha256:string;reason:string}]>){
  assert.equal(amendment.baselineSha256,baseline.protectedFiles[p],`Amendment baseline mismatch: ${p}`);
  assert.ok(amendment.reason.trim(),`Amendment needs a reason: ${p}`);
 }
 for(const [p,hash]of Object.entries(baseline.protectedFiles))assert.equal(createHash('sha256').update(read(p)).digest('hex'),amendments[p]?.sha256 ?? hash,`Creative contract changed: ${p}`);
 assert.equal(bundleAgentPrompt('skills/custom/SKILL.md','user content'),'user content');
 assert.equal(bundleAgentPrompt('prompts/image.md','image content'),'image content');
 assert.ok(!core.includes('Reference video size:'));
 assert.ok(core.includes("read_file('prompts/animate.md')"));
 assert.ok(core.includes('Before writing or executing code, read `prompts/agent-coding.md`'));
 assert.ok(!core.includes('Return exactly one supported shape'));
 assert.ok(!video.includes('[Bundled contract: prompts/coding'));
 const ctx:any={currentImage:'',projectId:'prompt-contract-check',snapshotImages:[],explicitMediaIndices:[],currentSnapshotIndex:0};
 const runtime:any={spec:{supportsImageInput:true},model:{}};
 const tools=createTools(ctx,runtime);
 for(const guide of Object.keys(AGENT_PROMPT_BUNDLES)){
  const result:any=await tools.read_file.execute!({path:guide},{} as any);
  assert.ok(!result.error,result.error);
  for(const part of AGENT_PROMPT_BUNDLES[guide])assert.ok(result.content.includes(part.content),`Missing ${part.path} from real read_file`);
  const modelOutput:any=await tools.read_file.toModelOutput!({output:result} as any);
  for(const part of AGENT_PROMPT_BUNDLES[guide])assert.ok(JSON.stringify(modelOutput).includes(JSON.stringify(part.content).slice(1,-1)),`Missing ${part.path} in model output`);
 }
 assert.ok(!String(tools.generate_animation.description).includes(baseline.toolDescriptions.video));
 assert.ok(!String(tools.run_code.description).includes(baseline.toolDescriptions.coding));
 assert.ok(effective.includes('Do not shorten narration, scenes, animation, or visual detail'));
 // The rollback restores the complete frozen baseline, not only the Core text.
 const layeredSystem = await buildSystemPrompt();
 const legacySystem = await buildSystemPrompt(undefined, undefined, undefined, 'legacy');
 const layeredAuthoring = 'Before coding, read `prompts/agent-coding.md` once. Before creating a reusable skill, read `skills/SKILL_README.md` and an existing skill (for example `skills/makaron-mascot/SKILL.md`). Skills must work across projects; describe a style, technique, or character, not one photo.';
 assert.equal(legacySystem, layeredSystem.replace(core, currentKlingContract(baseline.agent)).replace(layeredAuthoring, baseline.workspaceAuthoring));
 const legacyTools = createTools({ ...ctx, corePromptMode: 'legacy' }, runtime);
 assert.equal(legacyTools.generate_animation.description, currentKlingContract(baseline.toolDescriptions.video));
 assert.equal(legacyTools.run_code.description, baseline.toolDescriptions.coding);
 for (const guide of Object.keys(AGENT_PROMPT_BUNDLES)) {
   const result:any = await legacyTools.read_file.execute!({ path: guide }, {} as any);
   assert.equal(result.content, read('src/lib/' + guide));
 }
 fs.mkdirSync('docs/core-prompt-refactor',{recursive:true});
 fs.writeFileSync('docs/core-prompt-refactor/rule-ownership.json',JSON.stringify({baseline:baseline.revision,coverage,protectedFiles:baseline.protectedFiles},null,2)+'\n');
 console.log(JSON.stringify({passed:true,coreParagraphs:coverage.length,protectedCreativeFiles:Object.keys(baseline.protectedFiles).length,actualReadFileBundles:2}));
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
