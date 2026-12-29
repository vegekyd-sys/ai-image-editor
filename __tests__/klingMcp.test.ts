// @vitest-environment node
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createMakaronMcpServer } from '@/mcp/server';

describe('Kling MCP public contract', () => {
  it('removes O3 from advertised tools and rejects it before billing callbacks', async () => {
    const before = vi.fn(async () => ({ allowed:true }));
    const submit = vi.fn(async () => ({success:true,taskId:'candidate',message:'test receipt'}));
    const server=createMakaronMcpServer({onToolStart:before,submitVideo:submit});
    const client=new Client({name:'kling-contract-test',version:'1'});
    const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    try {
      const {tools}=await client.listTools();
      for(const name of ['makaron_create_video','makaron_edit_video']) {
        const model=(tools.find(t=>t.name===name)!.inputSchema.properties!.videoModel as {enum:string[]});
        expect(model.enum).not.toContain('kling'); expect(model.enum).toContain('kling-4');
      }
      const rejected=await client.callTool({name:'makaron_create_video',arguments:{script:'old',images:[],videoModel:'kling'}});
      expect(rejected.isError).toBe(true); expect(before).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
      const accepted=await client.callTool({name:'makaron_create_video',arguments:{script:'Shot 1 (30s): continuous take',images:[],videoModel:'kling-4',duration:30,videoResolution:'1080p'}});
      expect(accepted.isError).not.toBe(true);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit).toHaveBeenCalledWith(expect.objectContaining({videoModel:'kling-4',duration:30,videoResolution:'1080p'}),'makaron_create_video');
      const args = {script:'Promote', images:[], videoModel:'kling-4.5', draftTaskId:'k45-preview-test', videoResolution:'1080p'};
      const promoted = await client.callTool({name:'makaron_create_video',arguments:args});
      expect(promoted.isError).not.toBe(true);
      expect(submit).toHaveBeenLastCalledWith(expect.objectContaining(args),'makaron_create_video');
      const ending = {script:'Wave', images:['https://cdn.makaron.app/end.png'], videoModel:'kling-4.5', endFrameOnly:true};
      expect((await client.callTool({name:'makaron_create_video',arguments:ending})).isError).toBe(true);
      expect(submit).toHaveBeenCalledTimes(2);
      const references = { script:'@Image2 follows @Image1', images:['https://cdn.makaron.app/a.png','https://cdn.makaron.app/b.png'], videoModel:'kling-4.5', imageWorkflow:'reference-to-video' };
      expect((await client.callTool({ name:'makaron_create_video', arguments:references })).isError).not.toBe(true);
      expect(submit).toHaveBeenLastCalledWith(expect.objectContaining(references),'makaron_create_video');
    } finally { await client.close(); await server.close(); }
  });
});
