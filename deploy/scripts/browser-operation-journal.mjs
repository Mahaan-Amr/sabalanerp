import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import fs from 'node:fs/promises';
import sync, {constants} from 'node:fs';
import path from 'node:path';
import {erpApiSlot} from './browser-release-routing.mjs';
import {createHash,randomBytes} from 'node:crypto';

const absent=error=>{if(error.code!=='ENOENT')throw error;};
const encode=value=>JSON.stringify(value)+'\n';
const sha256=value=>createHash('sha256').update(value).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{code});};
const idPattern=/^[a-f0-9]{32}$/;
const digest=/^[a-f0-9]{64}$/;
const name=/^[a-z][a-z0-9_-]{7,95}$/;
const exact=(value,keys)=>value && Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
const timestamp=value=>typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;

/** Durable transport ownership only: HTTP completion is not a declaration of
 * business success. Incomplete/unknown intent cannot expire or be cleared by
 * restarting the proxy. The controller must separately fence every instance
 * and prove actual application/control-task completion. */
export class BrowserOperationJournal {
  #directory;
  #instanceId;
  #rootIdentity;
  #socketHolds;
  #receiptRoot;
  constructor({directory,instanceId}) {
    if(typeof directory!=='string' || !path.isAbsolute(directory) || !digest.test(instanceId)) fail('BROWSER_JOURNAL_CONFIGURATION_INVALID');
    this.#directory=path.resolve(directory);this.#instanceId=instanceId;
  }

  async initialize() {
    // Provisioning is a separate owned controller operation. Never recreate a
    // missing journal: it could contain unresolved work from an earlier instance.
    await this.#assertRoot();
    if(process.platform!=='win32') {
      // Publish every existing directory entry, including a newly provisioned
      // root and its ancestors, before any operation may be acknowledged.
      let directory=this.#directory;
      for(;;) {
        const handle=await fs.open(directory,'r');
        try{await handle.sync();}finally{await handle.close();}
        const parent=path.dirname(directory);if(parent===directory)break;directory=parent;
      }
    }
    const stat=await fs.lstat(this.#directory);
    this.#rootIdentity={dev:stat.dev,ino:stat.ino};
    await this.#assertRoot();
  }

  async #assertRoot() {
    const stat=await fs.lstat(this.#directory);
    if(this.#rootIdentity && (stat.dev!==this.#rootIdentity.dev || stat.ino!==this.#rootIdentity.ino))fail('BROWSER_JOURNAL_DIRECTORY_REPLACED');
    if(!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(this.#directory)!==this.#directory
      || (process.platform!=='win32' && ((stat.mode&0o077)!==0 || stat.uid!==process.getuid()))) fail('BROWSER_JOURNAL_DIRECTORY_UNSAFE');
  }

  async #writeExclusive(file,value,onPersisted) {
    if(!this.#rootIdentity)fail('BROWSER_JOURNAL_NOT_INITIALIZED');
    await this.#assertRoot();
    const handle=await fs.open(file,'wx',0o600);
    const bytes=encode(value);
    try {await handle.writeFile(bytes);await handle.sync();}
    finally {await handle.close();}
    await this.#syncDirectory(path.dirname(file));
    onPersisted?.(sha256(bytes));
  }

  async #readStrict(file) {
    await this.#assertRoot();
    const stat=await fs.lstat(file);
    if(!stat.isFile() || stat.isSymbolicLink() || stat.nlink!==1 || stat.size>4096
      || (process.platform!=='win32' && ((stat.mode&0o077)!==0 || stat.uid!==process.getuid()))) fail('BROWSER_JOURNAL_RECORD_UNSAFE');
    const bytes=await fs.readFile(file,'utf8');
    let value;try{value=JSON.parse(bytes);}catch{fail('BROWSER_JOURNAL_RECORD_INVALID');}
    return {value,hash:sha256(bytes)};
  }

  #validateIntent(record,id) {
    if(!exact(record,['format','id','instanceId','registryIdentity','generation','buildId','slotId','image','manifestSha256','method','startedAt'])
      || record.format!=='sabalan-browser-operation/v1' || record.id!==id || !idPattern.test(id)
      || !digest.test(record.instanceId) || !digest.test(record.registryIdentity) || !digest.test(record.manifestSha256)
      || !Number.isSafeInteger(record.generation) || record.generation<1
      || !name.test(record.buildId) || !name.test(record.slotId) || !/^sha256:[a-f0-9]{64}$/.test(record.image)
      || !['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(record.method) || !timestamp(record.startedAt)) fail('BROWSER_JOURNAL_INTENT_INVALID');
  }

  async begin({registryIdentity,generation,buildId,slotId,image,manifestSha256,method},onPersisted) {
    const id=randomBytes(16).toString('hex');
    const record={format:'sabalan-browser-operation/v1',id,instanceId:this.#instanceId,registryIdentity,generation,
      buildId,slotId,image,manifestSha256,method,startedAt:new Date().toISOString()};
    this.#validateIntent(record,id);
    await this.#writeExclusive(path.join(this.#directory,`${id}.intent.json`),record,onPersisted);
    return id;
  }

  // Startup can repersist existing evidence, never create a completion for
  // another instance. Visibility alone is insufficient after a crash.
  async persistEndedEvidence(id,expectedIntentHash) {
    if(!this.#rootIdentity || !idPattern.test(id))fail('BROWSER_JOURNAL_COMPLETION_INVALID');
    const intent=await this.#readStrict(path.join(this.#directory,`${id}.intent.json`));
    this.#validateIntent(intent.value,id);
    if(intent.hash!==expectedIntentHash)fail('BROWSER_JOURNAL_INTENT_CHANGED');
    const file=path.join(this.#directory,`${id}.complete.json`);
    const record=await this.#readStrict(file);
    this.#validateCompletion(record.value,intent,id);
    if(record.value.outcome!=='UPSTREAM_ENDED')fail('BROWSER_JOURNAL_COMPLETION_CONFLICT');
    await this.#persistExistingCompletion(file,record.hash);
    return intent.value;
  }

  async complete(id,outcome,expectedIntentHash,receiptCapability) {
    if(!idPattern.test(id) || !['UPSTREAM_ENDED','NOT_FORWARDED'].includes(outcome)) fail('BROWSER_JOURNAL_COMPLETION_INVALID');
    const intent=await this.#readStrict(path.join(this.#directory,`${id}.intent.json`));
    this.#validateIntent(intent.value,id);
    if(expectedIntentHash!==undefined && intent.hash!==expectedIntentHash)fail('BROWSER_JOURNAL_INTENT_CHANGED');
    if(intent.value.instanceId!==this.#instanceId) fail('BROWSER_JOURNAL_NOT_OWNED');
    const record={format:'sabalan-browser-operation-completion/v1',id,instanceId:this.#instanceId,
      intentSha256:intent.hash,outcome,completedAt:new Date().toISOString()};
    const file=path.join(this.#directory,`${id}.complete.json`);
    if(receiptCapability!==undefined){
      if(receiptCapability!=='durable-v1' || expectedIntentHash!==intent.hash)fail('SOCKET_RECEIPT_UNPROVEN');
      this.#validateCompletion(record,intent,id);
      this.#validateSocketReceipt(intent.value,record);
      // A torn link or an intent without completion blocks admission. Never
      // retrofit a capability to a previous completion, even on EEXIST.
      if(!await fs.lstat(file).catch(absent)){
        const directory=await this.#receiptDirectory(true);
        await this.#writeExclusive(path.join(directory,id),sha256(encode(record)));
        await this.#receiptDirectory();
      }
    }
    try {await this.#writeExclusive(file,record);}
    catch(failure) {
      if(failure.code!=='EEXIST')throw failure;
      const existing=await this.#readStrict(file);
      this.#validateCompletion(existing.value,intent,id);
      if(existing.value.outcome!==outcome)fail('BROWSER_JOURNAL_COMPLETION_CONFLICT');
      if(path.basename(this.#directory)==='socket'){
        const directory=await this.#receiptDirectory();
        const link=directory && await this.#readStrict(path.join(directory,id)).catch(absent);
        if(receiptCapability!==undefined ? link?.hash!==sha256(encode(existing.hash)) : !!link)
          fail('BROWSER_JOURNAL_COMPLETION_CONFLICT');
      }
      // A prior attempt can have created this exact file but failed before its
      // directory fsync. EEXIST proves visibility, not durable completion.
      await this.#persistExistingCompletion(file,existing.hash);
    }
  }

  async #persistExistingCompletion(file,expectedHash) {
    await this.#assertRoot();
    const handle=await fs.open(file,(process.platform==='win32'?constants.O_RDWR:constants.O_RDONLY)
      | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const identity=value=>[value.dev,value.ino,value.size,value.mtimeNs,value.ctimeNs,value.mode,value.uid,value.nlink].map(String).join(':');
    try {
      const before=await handle.stat({bigint:true});
      if(!before.isFile() || before.nlink!==1n || before.size>4096n
        || (process.platform!=='win32' && ((before.mode&0o077n)!==0n || before.uid!==BigInt(process.getuid()))))fail('BROWSER_JOURNAL_RECORD_UNSAFE');
      if(sha256(await handle.readFile())!==expectedHash)fail('BROWSER_JOURNAL_COMPLETION_CONFLICT');
      await handle.sync();
      if(identity(before)!==identity(await handle.stat({bigint:true}))
        || identity(before)!==identity(await fs.lstat(file,{bigint:true})))fail('BROWSER_JOURNAL_COMPLETION_CONFLICT');
      await this.#syncDirectory();await this.#assertRoot();
      if(identity(before)!==identity(await fs.lstat(file,{bigint:true})))fail('BROWSER_JOURNAL_COMPLETION_CONFLICT');
    } finally {await handle.close();}
  }

  #validateCompletion(record,intent,id) {
    if(!exact(record,['format','id','instanceId','intentSha256','outcome','completedAt'])
      || record.format!=='sabalan-browser-operation-completion/v1' || record.id!==id
      || record.instanceId!==intent.value.instanceId || record.intentSha256!==intent.hash
      || !['UPSTREAM_ENDED','NOT_FORWARDED'].includes(record.outcome)
      || !timestamp(record.completedAt) || Date.parse(record.completedAt)<Date.parse(intent.value.startedAt)) fail('BROWSER_JOURNAL_COMPLETION_INVALID');
  }

  #validateSocketReceipt(row,completion) {
    if(path.basename(this.#directory)!=='socket' || completion.outcome!=='UPSTREAM_ENDED'
      || row.method!=='GET' || row.slotId!==erpApiSlot(row.buildId)
      || typeof row.image!=='string' || typeof row.manifestSha256!=='string')fail('SOCKET_RECEIPT_UNPROVEN');
  }

  // Keep the original journal and ACK inventories byte-compatible with rollback.
  // Only the ID and hash of the unmodified completion survive here, never a token.
  async #receiptDirectory(create=false) {
    await this.#assertRoot();
    const parent=path.dirname(this.#directory),directory=path.join(parent,'socket-durable-v1');
    const check=async (dir,stat)=>{
      if(!stat.isDirectory() || await fs.realpath(dir)!==dir
        || (process.platform!=='win32' && (stat.uid!==process.getuid() || (stat.mode&0o7777)!==0o700)))
        fail('SOCKET_RECEIPT_DIRECTORY_UNSAFE');
    };
    if(create && !this.#receiptRoot){
      await check(parent,await fs.lstat(parent));
      await fs.mkdir(directory,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    }
    const stat=await fs.lstat(directory).catch(absent);
    if(!stat && !create && !this.#receiptRoot)return;
    if(!stat)fail('SOCKET_RECEIPT_DIRECTORY_UNSAFE');
    await check(parent,await fs.lstat(parent));
    await check(directory,stat);
    if(this.#receiptRoot && (this.#receiptRoot.dev!==stat.dev || this.#receiptRoot.ino!==stat.ino))
      fail('SOCKET_RECEIPT_DIRECTORY_UNSAFE');
    this.#receiptRoot=stat;
    if(create)await this.#syncDirectory(parent);
    return directory;
  }

  async pending() {
    return (await this.#inventory()).pending;
  }

  // Only for a dedicated controller process. Pin the directory once per
  // census and read adjacent pairs without retaining the whole HTTP history.
  // Never use synchronous I/O on the serving proxy's event loop.
  async offlinePending() {
    return this.#httpCensus(false);
  }

  // Check the existing history before requesting maintenance. Appends may
  // continue while serving, so this result can never stand in for a drain.
  async reviewHttpHistory() {
    if(process.platform!=='linux')fail('BROWSER_JOURNAL_PLATFORM_REQUIRED');
    return this.#httpCensus(true);
  }

  static {
    if(!isMainThread && workerData?.kind==='sabalan-journal-read/v1'){
      const {directory,root,names,review}=workerData;
      const journal=new BrowserOperationJournal({directory,instanceId:'0'.repeat(64)});
      parentPort.postMessage(journal.#readGroup(root,names,review));
    }
  }

  async #readInventory(root,entries,review) {
    const names=entries.map(entry=>{
      if(!entry.isFile() || !/^[a-f0-9]{32}\.(intent|complete)\.json$/.test(entry.name))
        fail('BROWSER_JOURNAL_INVENTORY_INVALID');
      return entry.name;
    }).sort();
    // Keep each intent adjacent to its completion. Only the private controller
    // calls this method. The directory fd remains pinned until all readers exit.
    if(names.length<8192)return this.#readGroup(root,names,review);
    const groups=[];
    for(let i=0;i<names.length;){
      let end=Math.min(names.length,i+Math.ceil(names.length/6));
      if(end<names.length && names[end-1].slice(0,32)===names[end].slice(0,32))end++;
      groups.push(names.slice(i,end));
      i=end;
    }
    const results=await Promise.allSettled(groups.map(group=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{
        kind:'sabalan-journal-read/v1',root,directory:this.#directory,names:group,review}});
      let response,failed;
      worker.on('message',value=>{if(response)failed=true;response=value;});
      worker.on('error',error=>{failed=error;});
      worker.once('exit',code=>{
        if(failed || code!==0 || response?.records!==group.length || !Array.isArray(response.pending) ||
           (review && response.hashes?.length!==group.length*32))
          reject(failed instanceof Error?failed:new Error('BROWSER_JOURNAL_READER_FAILED'));
        else resolve(response);
      });
    })));
    const parts=results.map(r=>{if(r.status==='rejected')throw r.reason;return r.value;});
    return {records:names.length,pending:parts.flatMap(p=>p.pending),
      hashes:review?Buffer.concat(parts.map(p=>p.hashes)):null};
  }

  #readGroup(root,names,review) {
    const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
    const pinned='/proc/self/fd/'+root;
    const buffer=Buffer.alloc(4097);
    const read=file=>{
      const fd=sync.openSync(pinned+'/'+file,flags);
      try {
        const stat=sync.fstatSync(fd);
        if(!stat.isFile() || stat.nlink!==1 || stat.size>4096 || (stat.mode&0o077)!==0
          || stat.uid!==process.getuid())fail('BROWSER_JOURNAL_RECORD_UNSAFE');
        const length=sync.readSync(fd,buffer,0,buffer.length,0);
        const after=sync.fstatSync(fd);
        if(length!==stat.size || after.size!==length || stat.ctimeMs!==after.ctimeMs
          || after.nlink!==1 || stat.mode!==after.mode || stat.uid!==after.uid)fail('BROWSER_JOURNAL_RECORD_UNSAFE');
        let value;
        try{value=JSON.parse(buffer.toString('utf8',0,length));}catch{fail('BROWSER_JOURNAL_RECORD_INVALID');}
        return {value,hash:sha256(buffer.subarray(0,length))};
      } finally {sync.closeSync(fd);}
    };
    const pending=[];
    const hashes=review?Buffer.alloc(names.length*32):null;
    let completion,records=0;
    for(const file of names){
      const match=/^([a-f0-9]{32})\.(intent|complete)\.json$/.exec(file);
      if(!match)fail('BROWSER_JOURNAL_INVENTORY_INVALID');
      const [,id,kind]=match;
      if(completion && completion.id!==id)fail('BROWSER_JOURNAL_ORPHAN_COMPLETION');
      const record=read(file);
      if(review)hashes.write(record.hash,records*32,32,'hex');
      records++;
      if(kind==='complete'){completion={id,value:record.value};continue;}
      this.#validateIntent(record.value,id);
      if(completion)this.#validateCompletion(completion.value,record,id);
      else pending.push(record.value);
      completion=undefined;
    }
    if(completion)fail('BROWSER_JOURNAL_ORPHAN_COMPLETION');
    return {pending,records,hashes};
  }

  async #httpCensus(review) {
    if(!this.#rootIdentity)fail('BROWSER_JOURNAL_NOT_INITIALIZED');
    if(process.platform!=='linux')return this.pending();
    await this.#assertRoot();
    const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
    const root=sync.openSync(this.#directory,flags|constants.O_DIRECTORY);
    try {
      const pinned='/proc/self/fd/'+root;
      const before=sync.fstatSync(root,{bigint:true});
      if(before.dev!==BigInt(this.#rootIdentity.dev) || before.ino!==BigInt(this.#rootIdentity.ino)
        || before.uid!==BigInt(process.getuid()) || (before.mode&0o077n)!==0n)fail('BROWSER_JOURNAL_DIRECTORY_REPLACED');
      const entries=sync.readdirSync(pinned,{withFileTypes:true});
      const {pending,records,hashes}=await this.#readInventory(root,entries,review);
      await this.#assertRoot();
      const after=sync.fstatSync(root,{bigint:true});
      if(review){
        if(pending.length)fail('BROWSER_JOURNAL_HISTORY_PENDING');
        return {records,sha256:sha256(hashes),drained:false};
      }
      if(before.ctimeNs!==after.ctimeNs || before.mtimeNs!==after.mtimeNs)fail('BROWSER_JOURNAL_DIRECTORY_CHANGED');
      return pending;
    } finally {sync.closeSync(root);}
  }

  async #inventory() {
    if(!this.#rootIdentity)fail('BROWSER_JOURNAL_NOT_INITIALIZED');
    await this.#assertRoot();
    const files=await fs.readdir(this.#directory,{withFileTypes:true});
    const intents=new Map(),completions=new Map();
    for(const entry of files) {
      const match=/^([a-f0-9]{32})\.(intent|complete)\.json$/.exec(entry.name);
      if(!entry.isFile() || !match)fail('BROWSER_JOURNAL_INVENTORY_INVALID');
      const record=await this.#readStrict(path.join(this.#directory,entry.name));
      if(match[2]==='intent'){this.#validateIntent(record.value,match[1]);intents.set(match[1],record);}
      else completions.set(match[1],record);
    }
    for(const [id,record] of completions) {
      const intent=intents.get(id);if(!intent)fail('BROWSER_JOURNAL_ORPHAN_COMPLETION');
      this.#validateCompletion(record.value,intent,id);
    }
    const pending=[...intents].filter(([id])=>!completions.has(id)).map(([,record])=>({...record.value}));
    return {pending,intents,completions};
  }

  // A sealed incident is never adopted as this instance's work. Only the
  // five original GETs can be reserved against capacity for unrelated slots.
  // pending(), originalPendingEvidence() and complete() retain full custody.
  async bindRetainedSockets(routingDirectory) {
    if(this.#socketHolds || path.basename(this.#directory)!=='socket')fail('ERP_EDGE_INVALID_HOLD');
    const file=path.join(path.dirname(this.#directory),'transport-hold-deploy-20261228T164831Z-259d24e4a028c1e3-release.json');
    const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    const head=await fs.readFile(path.join(routingDirectory,'published-00000001.json'))
      .catch(error=>{if(error.code!=='ENOENT')throw error;});
    // This immutable first generation already has an incident. Losing both
    // its receipt and its intents must not masquerade as an empty journal.
    const affected=head && sha256(head)==='c0cf1150c712884753be9349c416fbdd181f218a28ff90e022a54ae826dcf211';
    if(!stat && !affected)return;
    if(!stat || !affected)fail('ERP_EDGE_INVALID_HOLD');
    this.#socketHolds={file,routingDirectory};
    await this.retainedSocketIntents();
  }

  async retainedSocketIntents() {
    if(!this.#socketHolds)return [];
    const {file,routingDirectory}=this.#socketHolds;
    const stat=await fs.lstat(file);
    if(!stat.isFile() || stat.uid!==0 || stat.nlink!==1 || (stat.mode&0o777)!==0o400
      || stat.size!==1107 || await fs.realpath(file)!==file)fail('ERP_EDGE_INVALID_HOLD');
    const raw=await fs.readFile(file);
    if(sha256(raw)!=='852a733038102e737b5890f18d3f2df9337de3a550454e3fd0796cca14e3f063')fail('ERP_EDGE_INVALID_HOLD');
    const receipt=JSON.parse(raw);
    if(sha256(await fs.readFile(path.join(routingDirectory,'published-00000001.json')))!==receipt.head
      || receipt.transport.quiet!==true || receipt.retirementAllowed!==false || receipt.businessOutcome!=='UNKNOWN'
      || receipt.holds.length!==5)fail('ERP_EDGE_INVALID_HOLD');
    return Promise.all(receipt.holds.map(async entry=>{
      const record=await this.#readStrict(path.join(this.#directory,entry.id+'.intent.json'));
      const row=record.value;
      this.#validateIntent(row,entry.id);
      if(record.hash!==entry.sha256 || row.method!=='GET' || row.generation!==1 || row.slotId!=='backend_single'
        || row.instanceId===this.#instanceId)fail('ERP_EDGE_INVALID_HOLD');
      const completion=await fs.lstat(path.join(this.#directory,entry.id+'.complete.json'))
        .catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(completion)fail('ERP_EDGE_INVALID_HOLD');
      return Object.freeze(row);
    }));
  }

  async socketAdmissionHolds(onDurable) {
    const {pending:rows,intents,completions}=await this.#inventory();
    if(!this.#socketHolds && (await this.#originalPendingEvidence(rows)).length)
      fail('SOCKET_JOURNAL_ORIGINAL_ADMISSION_UNPROVEN');
    const holds=await this.retainedSocketIntents();
    if(rows.length!==holds.length || holds.some(hold=>!rows.some(row=>JSON.stringify(row)===JSON.stringify(hold))))
      fail('ERP_EDGE_PENDING_WORK');
    const directory=path.basename(this.#directory)==='socket' && await this.#receiptDirectory();
    if(directory){
      const carriers=[];
      for(const id of await fs.readdir(directory)){
        const completion=completions.get(id);
        if(!idPattern.test(id) || !completion)fail('SOCKET_RECEIPT_UNPROVEN');
        const link=await this.#readStrict(path.join(directory,id));
        if(link.value!==completion.hash || link.hash!==sha256(encode(completion.hash)))fail('SOCKET_RECEIPT_UNPROVEN');
        const row=intents.get(id).value;
        this.#validateSocketReceipt(row,completion.value);
        carriers.push(row);
      }
      await this.#receiptDirectory();
      for(const row of carriers)onDurable?.(row);
    }
    return holds;
  }

  /** Original-instance read-only custody for controller reconciliation. These
   * are the exact durable intent bytes, not a reserialized semantic hash.
   * An old instance's UNKNOWN cannot be adopted by constructing a new journal. */
  async originalPendingEvidence() {
    return this.#originalPendingEvidence(await this.pending());
  }

  async #originalPendingEvidence(values) {
    const result=[];
    for(const value of values) {
      if(value.instanceId!==this.#instanceId)fail('BROWSER_JOURNAL_NOT_OWNED');
      const record=await this.#readStrict(path.join(this.#directory,`${value.id}.intent.json`));
      this.#validateIntent(record.value,value.id);
      if(record.value.instanceId!==this.#instanceId || JSON.stringify(record.value)!==JSON.stringify(value))fail('BROWSER_JOURNAL_INTENT_CHANGED');
      result.push(Object.freeze({intent:Object.freeze({...record.value}),intentSha256:record.hash}));
    }
    return Object.freeze(result);
  }

  async #syncDirectory(directory=this.#directory) {
    if(process.platform==='win32')return;
    const handle=await fs.open(directory,'r');
    try{await handle.sync();}finally{await handle.close();}
  }
}
