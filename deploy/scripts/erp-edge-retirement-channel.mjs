import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readOriginalBuildQuiescence} from './common-release-edge.mjs';

const name = 'retirement.sock';
const timeout = 60_000;
const frameLimit = 96 * 1024;
const channels = new WeakMap();
const hash = /^[a-f0-9]{64}$/;
const fail = code => {throw Object.assign(Error(code),{code});};
const same = (left,right) => left?.dev === right?.dev && left?.ino === right?.ino;

export function assertTerminalAcksIdle(journalDirectory) {
  const outbox = path.join(journalDirectory,'terminal-acks');
  const checked = directory => {
    const stat = fs.lstatSync(directory,{throwIfNoEntry:false});
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory)!==directory
      || (process.platform!=='win32' && (stat.uid!==process.getuid() || (stat.mode & 0o7777)!==0o700)))) {
      fail('ERP_EDGE_TERMINAL_ACK_DIRECTORY_UNSAFE');
    }
    return stat;
  };
  const root = checked(journalDirectory);
  if (!root) fail('ERP_EDGE_TERMINAL_ACK_DIRECTORY_UNSAFE');
  // Older journals have no outbox. Even a torn temporary entry pins the owner.
  const before = checked(outbox);
  if (before && fs.readdirSync(outbox).length) fail('ERP_EDGE_PENDING_TERMINAL_ACK');
  if (!same(root,checked(journalDirectory)) || !same(before,checked(outbox))) fail('ERP_EDGE_TERMINAL_ACK_DIRECTORY_UNSAFE');
}

function ownedJournal(journalDirectory) {
  if (process.platform !== 'linux' || !path.isAbsolute(journalDirectory) || fs.realpathSync(journalDirectory) !== journalDirectory) {
    fail('ERP_EDGE_RETIREMENT_DIRECTORY_UNPROVEN');
  }
  const stat = fs.lstatSync(journalDirectory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) {
    fail('ERP_EDGE_RETIREMENT_DIRECTORY_UNPROVEN');
  }
  return stat;
}

// docker-init repeats the complete service argv. Only its direct Node child
// (or a directly launched Node edge) can be presented for listener proof.
export function selectErpRetirementProcess(initPid,proc=fs,expected) {
  const changed = 'ERP_ROUTING_RETIREMENT_EDGE_PROCESS_CHANGED';
  const command = 'node\0/opt/sabalan-edge/erp-blue-green-edge-service.mjs\0';
  const observe = pid => {
    assert.ok(Number.isSafeInteger(pid) && pid>0,changed);
    const root = '/proc/'+pid;
    const stat = proc.readFileSync(root+'/stat','utf8');
    const fields = stat.slice(stat.lastIndexOf(') ')+2).split(' ');
    assert.ok(stat.startsWith(pid+' (') && fields[0]!=='Z' && /^\d+$/.test(fields[19]),changed);
    return {exe:proc.readlinkSync(root+'/exe'),cmd:proc.readFileSync(root+'/cmdline','utf8'),
      children:proc.readFileSync(root+'/task/'+pid+'/children','utf8').trim(),
      parent:Number(fields[1]),start:fields[19]};
  };
  const init = observe(initPid);
  let pid = initPid;
  let node = init;
  if (init.exe==='/sbin/docker-init') {
    assert.ok(init.cmd==='/sbin/docker-init\0--\0'+command && /^[1-9]\d*$/.test(init.children),changed);
    pid = Number(init.children);
    node = observe(pid);
    assert.ok(node.parent===initPid,changed);
  }
  assert.ok(node.exe==='/usr/local/bin/node' && node.cmd===command && !node.children,changed);
  const peer = {pid,initPid,initStart:init.start,nodeStart:node.start};
  if (expected) assert.deepEqual(peer,expected,changed);
  return peer;
}

function nativeListener(pid, socketPath) {
  const fields = fs.readFileSync(`/proc/${pid}/stat`,'utf8').split(') ').at(-1).split(' ');
  if (fields[0] === 'Z' || !/^[0-9]+$/.test(fields[19])) fail('ERP_EDGE_RETIREMENT_PEER_UNPROVEN');
  const entries = fs.readFileSync(`/proc/${pid}/net/unix`,'utf8').split('\n').map(line=>line.trim().split(/\s+/));
  const listeners = entries.filter(row=>row[3]==='00010000' && row[4]==='0001' && row[5]==='01' && row[7]===socketPath);
  const fds = fs.readdirSync(`/proc/${pid}/fd`).map(fd=>{
    try {return fs.readlinkSync(`/proc/${pid}/fd/${fd}`);}
    catch(error) {if (error.code !== 'ENOENT') throw error;}
  });
  if (listeners.length !== 1 || !fds.includes(`socket:[${listeners[0][6]}]`)) fail('ERP_EDGE_RETIREMENT_PEER_UNPROVEN');
  return `${fields[19]}:${listeners[0][6]}`;
}

/** Enroll the socket owned by the controller's already pinned Linux edge PID. */
export function openNativeErpRetirementChannel({journalDirectory,edgePid,edgeSocketPath}) {
  const directory = ownedJournal(journalDirectory);
  if (!Number.isSafeInteger(edgePid) || edgePid < 1 || !path.isAbsolute(edgeSocketPath) || path.basename(edgeSocketPath) !== name) {
    fail('ERP_EDGE_RETIREMENT_PEER_UNPROVEN');
  }
  const processOwner = selectErpRetirementProcess(edgePid);
  edgePid = processOwner.pid;
  const socketPath = path.join(journalDirectory,name);
  const initial = fs.lstatSync(socketPath);
  const assertPeer = () => {
    const stat = fs.lstatSync(socketPath);
    if (!same(directory,ownedJournal(journalDirectory)) || !same(initial,stat) || !stat.isSocket()
      || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600
      || !same(stat,fs.lstatSync(`/proc/${edgePid}/root${edgeSocketPath}`))) fail('ERP_EDGE_RETIREMENT_PEER_UNPROVEN');
    const listener = nativeListener(edgePid,edgeSocketPath);
    selectErpRetirementProcess(processOwner.initPid,fs,processOwner);
    return listener;
  };
  const peer = assertPeer();
  const token = Object.freeze({});
  channels.set(token,{socketPath,assertPeer:()=>{
    if (peer !== assertPeer()) fail('ERP_EDGE_RETIREMENT_PEER_CHANGED');
  }});
  return token;
}

async function* frames(socket) {
  let buffer = '';
  for await (const chunk of socket) {
    buffer += chunk.toString('utf8');
    if (Buffer.byteLength(buffer) > frameLimit) fail('ERP_EDGE_RETIREMENT_FRAME_INVALID');
    for (let split; (split = buffer.indexOf('\n')) !== -1;) {
      const line = buffer.slice(0,split);
      buffer = buffer.slice(split+1);
      yield JSON.parse(line);
    }
  }
}

const write = (socket,value) => socket.write(JSON.stringify(value)+'\n');
const end = (socket,value) => new Promise(resolve=>socket.end(JSON.stringify(value)+'\n',resolve));
async function receive(reader) {
  const frame = await reader.next();
  if (frame.done || !frame.value || typeof frame.value !== 'object') fail('ERP_EDGE_RETIREMENT_CHANNEL_CLOSED');
  return frame.value;
}

export async function withErpRetirementProof(authority, input, publish) {
  const channel = channels.get(authority);
  if (!channel) {
    const fence = await authority.fenceBuilds(input);
    await authority.closeFencedWebSockets(fence);
    await authority.closeFencedPollingSessions(fence);
    const proof = await authority.readBuildQuiescence(fence);
    return publish(() => readOriginalBuildQuiescence(proof));
  }
  channel.assertPeer();
  // Keep the host-side pathname below the Unix socket limit even when the
  // canonical repository is installed under a longer path.
  const directory = fs.openSync(path.dirname(channel.socketPath),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  let socket;
  try {
    channel.assertPeer();
    socket = net.createConnection(`/proc/self/fd/${directory}/${name}`);
    socket.on('error',()=>{});
    socket.setTimeout(timeout,()=>socket.destroy());
    await once(socket,'connect');
    const reader = frames(socket);
    const nonce = randomBytes(32).toString('hex');
    const read = async () => {
      const frame = await receive(reader);
      channel.assertPeer();
      if (frame.nonce !== nonce) fail('ERP_EDGE_RETIREMENT_FRAME_INVALID');
      if (frame.code==='COMMON_EDGE_BUILD_PENDING') throw Object.assign(Error(frame.code),{code:frame.code,counts:frame.counts});
      if (!frame.proof) fail('ERP_EDGE_RETIREMENT_PROOF_MISSING');
      assertTerminalAcksIdle(path.dirname(channel.socketPath));
      return frame.proof;
    };
    write(socket,{operation:'fence',nonce,...input});
    const proof = await read();
    let first = true;
    return await publish(async()=>{
      channel.assertPeer();
      if (first) {first = false; return proof;}
      write(socket,{operation:'recheck',nonce});
      return read();
    });
  } finally {socket?.destroy(); fs.closeSync(directory);}
}

/** Private transport between the actual edge and the protected release owner.
 * It fences expired work and observes journals without publishing or deleting. */
export async function listenForErpRetirementProof({edge,journalDirectory}) {
  ownedJournal(journalDirectory);
  const file = path.join(journalDirectory,name);
  const server = net.createServer({pauseOnConnect:true},socket=>{
    socket.on('error',()=>{});
    socket.setTimeout(timeout,()=>socket.destroy());
    void serve(socket).finally(()=>socket.destroy());
  });
  async function serve(socket) {
    let nonce;
    try {
      const reader = frames(socket);
      const initial = await receive(reader);
      nonce = initial.nonce;
      if (initial.operation!=='fence' || !hash.test(nonce)) fail('ERP_EDGE_RETIREMENT_FRAME_INVALID');
      const fence = await edge.fenceBuilds({buildIds:initial.buildIds,publicationSha256:initial.publicationSha256});
      await edge.closeFencedWebSockets(fence);
      await edge.closeFencedPollingSessions(fence);
      const proof = await edge.readBuildQuiescence(fence);
      write(socket,{nonce,proof:await readOriginalBuildQuiescence(proof)});
      const next = await receive(reader);
      if (next.operation!=='recheck' || next.nonce!==nonce) fail('ERP_EDGE_RETIREMENT_FRAME_INVALID');
      await end(socket,{nonce,proof:await readOriginalBuildQuiescence(proof)});
    } catch (error) {
      if (error.code==='COMMON_EDGE_BUILD_PENDING') await end(socket,{nonce,code:error.code,counts:error.counts});
      else socket.destroy();
    }
  }
  async function listen() {server.listen(file);await once(server,'listening');}
  try {await listen();}
  catch(error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const stale = fs.lstatSync(file);
    const probe = net.createConnection(file);
    try {await once(probe,'connect');fail('ERP_EDGE_RETIREMENT_LISTENER_BUSY');}
    catch(failure) {
      if (failure.code !== 'ECONNREFUSED' || !stale.isSocket() || stale.nlink !== 1 || stale.uid !== process.getuid()
        || !same(stale,fs.lstatSync(file))) throw failure;
    } finally {probe.destroy();}
    fs.unlinkSync(file);
    await listen();
  }
  fs.chmodSync(file,0o600);
  return Object.freeze({close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))});
}
