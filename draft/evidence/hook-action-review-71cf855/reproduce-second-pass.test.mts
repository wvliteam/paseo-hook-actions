// Review evidence only. Execute from repository root with HOOK_ACTION_REVIEW_OUTPUT set to an existing temporary directory.
// SDK calls are mocked; this script does not connect to a daemon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsSchema } from '../../../shared/contracts.ts';
import { EventRuntime } from '../../../server/event-runtime.ts';
import { HookRunner } from '../../../server/hook-runner.ts';
import { Controller } from '../../../server/controller.ts';
import { Store } from '../../../server/store.ts';
const evidence: any[]=[];
const base:any={id:'review-agent',workspaceId:'w',provider:'codex',title:'review',cwd:'/tmp',background:false,metadata:{},parentAgentId:null,status:'idle',activeTurn:null,archivedAt:null,pendingPermissions:[]};
const hook=(event:string,actions:any[])=>({id:'rule-'+event,event,enabled:true,providers:['*'],workspaceIds:['w'],actions});
async function setup(t:any, input:any){
 const dir=await mkdtemp(join(tmpdir(),'hook-review-second-'));
 const config=settingsSchema.parse({rules:[],...input});
 const settings=async()=>structuredClone(config);
 const store=new Store(dir);
 const controller=new Controller(store,settings,1);
 const runner=new HookRunner(store,settings,id=>controller.busy(id));
 const runtime=new EventRuntime(join(dir,'events'),runner,controller,settings);
 t.after(async()=>{await Promise.all([runtime.stop(),runner.stop(),controller.dispose()]);await rm(dir,{force:true,recursive:true});});
 return {dir,config,settings,store,controller,runner,runtime};
}
for(const kind of ['rule','global']) test(`permission must stop when ${kind} is disabled during submission-marker persistence`,async t=>{
 const f=await setup(t,{hookRules:[hook('permission',[{type:'permission',decision:'allow'}])]});
 const request={id:'request-'+kind,kind:'tool',provider:'codex',name:'shell',actions:[]};
 const live={...base,pendingPermissions:[request]};
 const responses:any[]=[];
 let changed=false;
 const rawDispatch=f.runner.dispatch.bind(f.runner);
 f.runner.dispatch=(async(event:any,agent:any,id:any,facts:any,perform:any)=>rawDispatch(event,agent,id,facts,async(action:any,delivery:any,config:any,signal:any,beforePermission:any)=>perform(action,delivery,config,signal,async(attempt:any)=>{
  await beforePermission(attempt);
  if(kind==='rule') f.config.hookRules[0].enabled=false; else f.config.enabled=false;
  changed=true;
 }))) as any;
 f.runtime.connect({agents:{ref:()=>({refresh:async()=>({agent:live}),respondToPermission:async(p:any)=>responses.push(p)}),list:async()=>({entries:[],pageInfo:{nextCursor:null}})}} as any);
 await f.runtime.permission({agent:base,request} as any);
 evidence.push({name:'permission-disabled-'+kind,changedBeforeSdkCall:changed,enabledAtCall:kind==='rule'?f.config.hookRules[0].enabled:f.config.enabled,responses,record:(await f.runner.history(base.id))[0]});
 assert.equal(responses.length,0,'Rule/global disabled before the SDK call, but permission was still submitted');
});
test('contextHigh must execute the compact alias that the schema accepts',async t=>{
 const f=await setup(t,{hookRules:[{...hook('contextHigh',[{type:'compact'}]),tests:[[{field:'context.percent',op:'gte',value:'80'}]]}]});
 const calls:any[]=[];
 f.controller.compact=async(...args:any[])=>{calls.push(args[1]);};
 f.runtime.connect({agents:{ref:()=>({}),list:async()=>({entries:[],pageInfo:{nextCursor:null}})}} as any);
 await (f.runtime as any).dispatch('contextHigh',base,'crossing',{'context.percent':90});
 const [record]=await f.runner.history(base.id);
 evidence.push({name:'compact-alias',schemaAccepted:true,compactCalls:calls.length,record});
 assert.equal(calls.length,1,'compact alias passes validation but never reaches compact executor');
});
test('workflow ownership must block threshold compact while a success submission remains uncertain',async t=>{
 const context={...hook('contextHigh',[{type:'command',command:'compact'}]),tests:[[{field:'context.percent',op:'gte',value:'80'}]]};
 const f=await setup(t,{hookRules:[hook('completed',[{type:'prompt',prompt:'continue user task'}]),context]});
 const rows:any[]=[],sent:any[]=[];
 const snapshot={...base,lastUsage:{contextWindowUsedTokens:90,contextWindowMaxTokens:100}};
 const page=()=>({entries:rows,epoch:'e',error:null,reset:false,gap:false,staleCursor:false,hasNewer:false,window:{maxSeq:rows.length}});
 const after=async()=>({epoch:'e',entries:[{seqEnd:rows.length+1,item:{type:'compaction',trigger:'manual',status:'completed'}}]});
 const session:any={id:base.id,snapshot:async()=>snapshot,page:async()=>page(),commands:async()=>true,after,observe:()=>({ready:Promise.resolve(),close:()=>{}}),appendNote:async()=>{},publish:async()=>{},send:async(text:string,messageId:string)=>{sent.push({text,messageId});if(text!=='/compact')throw new Error('send acknowledgement lost');}};
 const receipt=await f.runner.userInput(base.id);
 rows.push({seqStart:1,seqEnd:1,turnId:'user-turn',item:{type:'user_message',text:'task',clientMessageId:receipt}});
 await f.runner.turn({agent:base,turnId:'user-turn',outcome:{kind:'completed'}},session,async()=>{});
 const [pending]=await f.runner.history(base.id);
 const handle:any={refresh:async()=>({agent:snapshot}),commands:async()=>({commands:[{name:'compact'}]}),send:async(text:string,opts:any)=>session.send(text,opts.messageId),timeline:{refetch:async(opts:any)=>opts.direction==='after'?after():page()}};
 f.runtime.connect({agents:{ref:()=>handle,list:async()=>({entries:[],pageInfo:{nextCursor:null}})}} as any);
 await (f.runtime as any).dispatch('contextHigh',base,'crossing',{'context.percent':90});
 const compact=(await f.runner.history(base.id)).find(r=>r.event==='contextHigh');
 evidence.push({name:'workflow-submission-after-uncertain-prompt',prompt:{state:pending.state,reason:pending.reason,submission:pending.steps[0].submission},controllerBusy:f.controller.busy(base.id),sent:structuredClone(sent),compact:{state:compact?.state,reason:compact?.reason}});
 assert.equal(sent.filter(x=>x.text==='/compact').length,0,'real contextHigh route sent compact despite the same agent having an uncertain model submission');
});
process.once('beforeExit',async()=>{await writeFile(process.env.HOOK_ACTION_REVIEW_OUTPUT+'/observations-second-pass.json',JSON.stringify(evidence,null,2));});
