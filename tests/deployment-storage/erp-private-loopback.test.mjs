import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Writable} from 'node:stream';
import {createPrivateRequest} from '../../deploy/scripts/erp-private-transport.mjs';

const slot={runtimeId:'a'.repeat(64),commit:'b'.repeat(40),
  address:{family:'IPv4',address:'127.0.0.1',port:40231}};
const actor='erp_road_native_fixture_admin';
const password='private-fixture-password';
const cookie='sabalan_session='+'x'.repeat(43);
const read={method:'GET',path:'/api/sales/contracts/c123/pdf'};
function fixture({check=async()=> 'c'.repeat(64),respond}={}) {
  const calls=[];
  const request=createPrivateRequest({credentials:{password},ready:new Map([[slot.runtimeId,slot]]),check,
    execute(program,args,options,done) {
      return {stdin:new Writable({write(bytes,_,next) {
        const input=JSON.parse(bytes);
        calls.push({program,args,options,input});
        const result=respond?.(input,calls.length);
        if (result instanceof Error) done(result);
        else done(null,JSON.stringify(result??(input.path==='/api/auth/login' ?
          {status:200,cookies:[cookie+'; Path=/; HttpOnly'],body:Buffer.from(JSON.stringify({
            success:true,data:{user:{id:actor},mustChangePassword:false},session:{id:'session1'}})).toString('base64')} :
          {status:200,body:'AP8='})));
        next();
      }})};
    }});
  return {calls,request};
}

test('one QA login pins the cookie, user and session for binary reads without argv secrets',async()=>{
  let checks=0;
  const {calls,request}=fixture({check:async()=>{checks++;return 'c'.repeat(64);}});
  for (let i=0;i<2;i++) assert.deepEqual(await request(slot,read),{status:200,body:Buffer.from([0,255])});
  assert.equal(checks,6);
  assert.deepEqual(calls.map(c=>c.input.path),['/api/auth/login',read.path,read.path]);
  assert.deepEqual(JSON.parse(Buffer.from(calls[0].input.body,'base64')),{
    identifier:'road-native',expectedUserId:actor,password});
  for (const {args,input} of calls) {
    assert.equal(input.port,slot.address.port);
    assert.ok(args.includes('c'.repeat(64)));
    assert.ok(!args.join().includes(password) && !args.join().includes(cookie));
  }
  assert.deepEqual(calls[2].input.headers,{cookie,'x-sabalan-expected-user':actor,'x-sabalan-expected-session':'session1'});
});

test('unbound slots, path confusion, oversized writes and header overrides fail before login',async()=>{
  for (const [target,message] of [
    [{...slot,address:{...slot.address,port:8080}},read],
    [slot,{...read,path:'//other/api/sales/contracts/c123'}],
    [slot,{...read,path:'/api/sales/contracts/../admin'}],
    [slot,{...read,headers:{Host:'outside'}}],
    [slot,{method:'POST',path:'/api/sales/contracts',headers:{'content-type':'application/json'},body:Buffer.alloc(1048577)}],
  ]) {
    const {calls,request}=fixture();
    await assert.rejects(request(target,message),/ERP_PRIVATE_REQUEST_FAILED/);
    assert.equal(calls.length,0);
  }
});

test('redirects, engine failures, wrong login and changed container withhold the write outcome without replay',async()=>{
  for (const result of [{status:307,body:''},new Error(password+cookie),{status:200,body:'invalid!'}]) {
    const {calls,request}=fixture({respond:(_,n)=>n===2?result:null});
    await assert.rejects(request(slot,{method:'POST',path:'/api/sales/contracts/c123/cancel',
      headers:{'content-type':'application/json'},body:Buffer.from('{}')}),{message:'ERP_PRIVATE_REQUEST_FAILED'});
    assert.equal(calls.length,2);
  }
  const bad=fixture({respond:()=>({status:401,body:''})});
  await assert.rejects(bad.request(slot,read),{message:'ERP_PRIVATE_REQUEST_FAILED'});
  assert.equal(bad.calls.length,1);
  let count=0;
  const changed=fixture({check:async()=> (++count===4?'d':'c').repeat(64)});
  await assert.rejects(changed.request(slot,read),{message:'ERP_PRIVATE_REQUEST_FAILED'});
  assert.equal(changed.calls.length,2);
});

test('native flow refuses a host-supplied acknowledgement in place of the QA business scenario',async()=>{
  const {runNativePrivateExpansion}=await import('../../deploy/scripts/erp-private-transport.mjs');
  const containers=Object.fromEntries(['blue','jobs','green','greenJobs','returnJobs'].map((key,i)=>[key,String(i).repeat(64)]));
  await assert.rejects(runNativePrivateExpansion({containers,network:'f'.repeat(64),custody:new Map(),
    host:{acknowledge(){},observeWrite(){}}}),/ERP_PRIVATE_BUSINESS_REQUIRED/);
});

test('even a matching registry cannot authorize a non-loopback READY record',async()=>{
  for (const address of [{...slot.address,address:'0.0.0.0'},{...slot.address,port:0}]) {
    const target={...slot,address};
    let checked=false;
    const request=createPrivateRequest({credentials:{password},ready:new Map([[target.runtimeId,target]]),
      check(){checked=true;throw Error('unexpected contact');},execute(){throw Error('unexpected execution');}});
    await assert.rejects(request(target,read),/ERP_PRIVATE_REQUEST_FAILED/);
    assert.equal(checked,false);
  }
});

test('both HTTP slots require the same QA-only contract bind without nested shadows',async()=>{
  const {verifyPrivateContainer}=await import('../../deploy/scripts/erp-private-transport.mjs');
  const name='qa_application_native_'+'a'.repeat(32);
  const directory='/srv/sabalanerp-qa/private-contracts/'+name;
  const scope={image:'image',purpose:'http',coordinationDirectory:'/shared',database:{name}};
  const pin={id:'id',network:'network',coordination:'/qa/shared',scope,contractStorage:{directory,device:'1',inode:'2'}};
  const link={Id:'network',Internal:true};
  const bind={Destination:'/app/storage/contracts',Source:directory,Type:'bind',RW:true};
  const verify=(...mounts)=>verifyPrivateContainer(pin,{Id:'id',Image:'image',State:{Running:true},
    Config:{Labels:{'sabalan.private-handoff':'test'},Env:['NODE_ENV=test',
      'DATABASE_URL=postgres://db/'+name+'?connection_limit=2&pool_timeout=10']},
    HostConfig:{Privileged:false,PidMode:'',NetworkMode:'private'},
    NetworkSettings:{Networks:{private:{NetworkID:'network'}}},
    Mounts:[{Destination:'/shared',Source:'/qa/shared',RW:true},...mounts]},link);
  verify(bind);
  for (const mounts of [[],[{...bind,RW:false}],[{...bind,Source:'/live'}],[{...bind,Type:'volume'}],
    [bind,{...bind,Destination:bind.Destination+'/nested'}]]) assert.throws(()=>verify(...mounts));
  pin.contractStorage.directory='/live';
  assert.throws(()=>verify({...bind,Source:'/live'}));
});

test('authority is required again between successful login and the first business request',async()=>{
  let checks=0;
  const {calls,request}=fixture({async check(_,revalidate) {
    await revalidate();
    return 'c'.repeat(64);
  }});
  await assert.rejects(request(slot,read,async()=>{
    if (++checks===3) throw Error('ERP_PRIVATE_LEASE_LOST');
  }),/ERP_PRIVATE_REQUEST_FAILED/);
  assert.deepEqual(calls.map(c=>c.input.path),['/api/auth/login']);
});
