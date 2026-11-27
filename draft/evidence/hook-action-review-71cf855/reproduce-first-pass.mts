// Review evidence only. Execute from repository root with HOOK_ACTION_REVIEW_OUTPUT set to an existing temporary directory.
// SDK calls are mocked; this script does not connect to a daemon.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsSchema } from '../../../shared/contracts.ts';
import { fieldKeys } from '../../../shared/event-catalog.ts';
import { HookRunner } from '../../../server/hook-runner.ts';
import { EventRuntime } from '../../../server/event-runtime.ts';
import { Controller } from '../../../server/controller.ts';
import { Store, hash } from '../../../server/store.ts';
const results: any[] = [];
const base: any = {id:'probe',provider:'codex',cwd:'/tmp',workspaceId:'w',title:'probe',parentAgentId:null,background:false,metadata:{},status:'idle',activeTurn:null,pendingPermissions:[],archivedAt:null};
const hook = (actions: any[], event='completed') => ({id:'rule',enabled:true,event,providers:['*'],workspaceIds:['w'],actions});
results.push({name:'schema-matrix', metadataAction:settingsSchema.safeParse({rules:[],hookRules:[hook([{type:'metadata.set',patch:{}}])]}).success, completedCompact:settingsSchema.safeParse({rules:[],hookRules:[hook([{type:'command',command:'compact'}])]}).success, completedTwoPrompts:settingsSchema.safeParse({rules:[],hookRules:[hook([{type:'prompt',prompt:'one'},{type:'prompt',prompt:'two'}])]}).success, allowWithDenyReason:settingsSchema.safeParse({rules:[],hookRules:[hook([{type:'permission',decision:'allow',reason:'deny-only'}],'permission')]}).success, permissionFields:fieldKeys('permission')});
const root = await mkdtemp(join(tmpdir(),'hook-review-probes-'));
try {
 const config:any=settingsSchema.parse({rules:[],hookRules:[hook([{type:'prompt',prompt:'next'}])]});
 // Deliberately shortened test-only value after parsing; production schema requires at least 30000 ms.
 config.resumeObservationTimeoutMs=10;
 const store = new Store(root);
 let runner = new HookRunner(store,async()=>config,()=>false);
 const controller=new Controller(store,async()=>config,1);
 const rows:any[]=[];
 const makePage=(entries:any[])=>({agentId:base.id,entries,epoch:'e',error:null,reset:false,gap:false,staleCursor:false,hasNewer:false,window:{maxSeq:rows.length},endCursor:null});
 let rejectSend=true;
 const sent:any[]=[];
 const session:any={id:base.id,snapshot:async()=>({...base}),commands:async()=>true,page:async()=>makePage(rows),after:async()=>makePage([]),observe:()=>({ready:Promise.resolve(),close:()=>{}}),appendNote:async()=>{},publish:async()=>{},send:async(text:string,id:string)=>{sent.push({text,id}); if(rejectSend) throw new Error('network ack lost');}};
 const addUser=async(turn:string)=>{const id=await runner.userInput(base.id);rows.push({turnId:turn,seqStart:rows.length+1,seqEnd:rows.length+1,item:{type:'user_message',text:'task',clientMessageId:id}});};
 await addUser('t1');
 await runner.turn({agent:base,turnId:'t1',outcome:{kind:'completed'}},session,async()=>{});
 await new Promise(resolve=>setTimeout(resolve,35));
 const before=(await runner.history(base.id))[0];
 await runner.stop();
 runner=new HookRunner(store,async()=>config,()=>false);
 const afterReload=(await runner.history(base.id))[0];
 rejectSend=false;
 await addUser('t2');
 await runner.turn({agent:base,turnId:'t2',outcome:{kind:'completed'}},session,async()=>{});
 const latest=(await runner.history(base.id))[0];
 results.push({name:'completed-pending',before:{state:before.state,reason:before.reason},afterReload:{state:afterReload.state,reason:afterReload.reason},nextRule:{state:latest.state,reason:latest.reason},sent:sent.length});
 const compactSession:any={...session,send:async()=>{},page:async()=>({epoch:'e',window:{maxSeq:0}}),after:async()=>({epoch:'e',entries:[{seqEnd:1,item:{type:'compaction',trigger:'auto',status:'completed'}},{seqEnd:2,item:{type:'error',message:'Failed to compact context'}}]})};
 const started=Date.now();
 let compactResult='confirmed';
 try {await controller.compact(compactSession,'compact-probe',new AbortController().signal,async()=>true);} catch(e:any) {compactResult=e.message;}
 results.push({name:'compact-auto-and-error',result:compactResult,settleWindowMs:config.settleWindowMs,elapsedMs:Date.now()-started});
 await runner.stop(); await controller.dispose();
 const closeRoot=join(root,'close');
 const closeConfig:any=settingsSchema.parse({rules:[],hookRules:[hook([{type:'note',text:'first'},{type:'note',text:'second'}],'canceled')]});
 const closeStore=new Store(closeRoot);
 const closeRunner=new HookRunner(closeStore,async()=>closeConfig,()=>false);
 const closeController=new Controller(closeStore,async()=>closeConfig,1);
 const runtime=new EventRuntime(join(closeRoot,'events'),closeRunner,closeController,async()=>closeConfig);
 const notes:string[]=[];
 let releaseFirst!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>releaseFirst=resolve),entry=new Promise<void>(resolve=>entered=resolve);
 const handle:any={timeline:{append:async(row:any)=>{notes.push(row.data.text);if(notes.length===1){entered();await gate;}}},refresh:async()=>({agent:{...base,status:'closed'}})};
 runtime.connect({agents:{ref:()=>handle,list:async()=>({entries:[],pageInfo:{nextCursor:null}})}} as any);
 const action=runtime.ended({agent:base,turnId:'closing',outcome:{kind:'canceled',reason:'stop'}});
 await entry;
 const closing=runtime.closed(base);
 releaseFirst();
 await Promise.all([action,closing]);
 results.push({name:'close-does-not-stop-next-step',notes,state:(await closeRunner.history(base.id))[0]?.state});
 await Promise.all([runtime.stop(),closeRunner.stop()]);await closeController.dispose();
} finally {await rm(root,{recursive:true,force:true});}
await writeFile(process.env.HOOK_ACTION_REVIEW_OUTPUT+'/observations-first-pass.json',JSON.stringify(results,null,2));
process.stdout.write(JSON.stringify(results,null,2));
