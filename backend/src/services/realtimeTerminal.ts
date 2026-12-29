import { RealtimeReceiptStore } from './realtimeReceiptStore';
import { createHash, createHmac } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express } from 'express';
import type { Server } from 'socket.io';

type Receipt = { waiting?: ServerResponse; timer?: NodeJS.Timeout };
type Owner = { closed: boolean; work: Set<Promise<unknown>>; finish: Set<() => void> };
const header = 'x-sabalan-terminal';

export class RealtimeTerminal {
  private readonly store?: RealtimeReceiptStore;

  constructor(private readonly build = process.env.ERP_API_BUILD_ID, root?: string, capacity?: number) {
    if (build) this.store = new RealtimeReceiptStore(build, root, capacity);
  }

  durableReady(): boolean {
    return this.store?.ready() === true;
  }

  private owners = new WeakMap<object, Owner>();

  async run<T>(connection: object | undefined, work: () => Promise<T>): Promise<T> {
    const owner = connection && this.owners.get(connection);
    if (!owner) return work();
    if (owner.closed) throw Error('REALTIME_CONNECTION_CLOSED');
    const task = work();
    owner.work.add(task);
    try { return await task; } finally { owner.work.delete(task); }
  }

  install(app: Express, io: Server, allowed: (request: IncomingMessage) => boolean) {
    const pending = new Map<string, Receipt>();
    const initial = new WeakMap<IncomingMessage, { owner: Owner; key: string; challenge: string; id: string; build: string }>();
    const polling = new Map<string, (build: string, nonce: string) => string | undefined>();
    const sessions = new Map<string, Owner>();
    const store = this.store;
    if (!store) throw Error('REALTIME_STORE_REQUIRED');
    // Reserve before Engine.IO can open a session or send a WebSocket 101.
    // Existing polling reads and writes share the initial session's custody.
    const admitted = new WeakMap<IncomingMessage, () => string | undefined>();
    io.engine.use((request: IncomingMessage, _response: unknown, next: (error?: Error) => void) => {
      // Engine.IO parses the query before middleware. Use its exact session identity.
      const sid = (request as IncomingMessage & { _query: { sid?: string } })._query.sid;
      if (sid && !request.headers.upgrade) return next();
      const challenge = request.headers[header], id = request.headers['x-sabalan-proxy-operation-id'];
      const build = request.headers['x-deployment-id'];
      const owner: Owner | undefined = sid ? sessions.get(sid) : { closed: false, work: new Set(), finish: new Set() };
      const reject = () => next(Error('REALTIME_RECEIPT_UNAVAILABLE'));
      if (!owner || owner.closed || !allowed(request) || !build || build !== this.build
        || typeof challenge !== 'string' || typeof id !== 'string') return reject();
      let reserved = false;
      try { reserved = store.reserve(challenge, id); } catch { return reject(); }
      if (!reserved) return reject();
      const cancel = () => {
        if (admitted.delete(request)) store.cancelUnaccepted(challenge);
      };
      request.socket.once('close', cancel);
      admitted.set(request, () => {
        request.socket.off('close', cancel);
        if (owner.closed || (sid && sessions.get(sid) !== owner)) {
          cancel();
          return undefined;
        }
        admitted.delete(request);
        const key = createHash('sha256').update(challenge).digest('hex');
        const receipt: Receipt = {};
        pending.set(key, receipt);
        if (!sid) initial.set(request, { owner, key, challenge, id, build });
        owner.finish.add(() => {
          pending.delete(key);
          clearTimeout(receipt.timer);
          let proof;
          try { proof = store.complete(challenge); }
          catch { receipt.waiting?.writeHead(503).end(); return; }
          receipt.waiting?.writeHead(200, { 'cache-control': 'no-store' }).end(proof);
        });
        return createHmac('sha256', challenge).update('accepted:' + id + ':' + build).digest('hex');
      });
      next();
    });
    io.engine.on('headers', (headers, request: IncomingMessage) => {
      if (request.headers[header] === undefined) return;
      const accept = admitted.get(request)?.();
      headers['x-sabalan-realtime-receipts'] = 'durable-v1';
      headers[header] = accept ?? 'unavailable';
      if (accept) headers['x-sabalan-terminal-ack'] = 'v1';
    });
    io.engine.on('connection', connection => {
      const registration = initial.get(connection.request);
      if (!registration) return;
      const { owner, key, challenge, id, build } = registration;
      const original = connection.transport;
      if (original.name === 'polling') polling.set(key, (selected, nonce) => {
        if (selected !== build || owner.closed || sessions.get(connection.id) !== owner
          || connection.readyState !== 'open' || connection.upgrading !== false || connection.upgraded !== false
          || connection.transport !== original || original.name !== 'polling' || original.readyState !== 'open') return;
        return createHmac('sha256', challenge).update(['polling', id, build, connection.id, nonce].join(':')).digest('hex');
      });
      this.owners.set(connection, owner);
      sessions.set(connection.id, owner);
      connection.once('close', () => {
        polling.delete(key);
        sessions.delete(connection.id);
        owner.closed = true;
        // Engine.IO may still be buffering a polling close after its logical
        // close event. Require the actual transport event as well.
        const transport = connection.transport;
        const closed = new Promise<void>(resolve => {
          if (transport.readyState === 'closed') resolve();
          else transport.once('close', resolve);
        });
        void Promise.allSettled([closed, ...owner.work]).then(() => {
          for (const finish of owner.finish) finish();
          owner.finish.clear();
        });
      });
    });
    // Outside public API paths. Source address and build must pass the same
    // private ingress gate as the handshake. No forwarded addresses or cookies.
    app.get('/_sabalan/realtime-terminal/polling', (request, response) => {
      const key = request.headers[header], nonce = request.headers['x-sabalan-proxy-operation-id'];
      const build = request.headers['x-deployment-id'];
      if (request.method !== 'GET' || !allowed(request) || typeof key !== 'string' || typeof build !== 'string'
        || typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)) return response.sendStatus(404);
      const proof = polling.get(key)?.(build, nonce);
      if (!proof) return response.sendStatus(404);
      response.writeHead(200, { 'cache-control': 'no-store' }).end(proof);
    });
    app.post('/_sabalan/realtime-terminal/ack', (request, response) => {
      const key = request.headers[header], token = request.headers['x-sabalan-terminal-ack'];
      if (!allowed(request) || typeof key !== 'string' || typeof token !== 'string'
        || this.build !== request.headers['x-deployment-id']) return response.sendStatus(404);
      try {
        if (!store.acknowledge(key, token)) return response.sendStatus(404);
        response.writeHead(204, { 'cache-control': 'no-store' }).end();
      } catch { response.sendStatus(503); }
    });
    app.get('/_sabalan/realtime-terminal', (request, response) => {
      const key = request.headers[header];
      if (request.method !== 'GET' || !allowed(request) || typeof key !== 'string'
        || this.build !== request.headers['x-deployment-id']) return response.sendStatus(404);
      const receipt = pending.get(key);
      if (!receipt) {
        try {
          const proof = store.lookup(key);
          if (!proof) return response.sendStatus(404);
          return response.writeHead(200, { 'cache-control': 'no-store' }).end(proof);
        } catch { return response.sendStatus(503); }
      }
      if (receipt.waiting) return response.sendStatus(409);
      receipt.waiting = response;
      const timer = receipt.timer = setTimeout(() => {
        receipt.waiting = undefined;
        response.writeHead(202, { 'cache-control': 'no-store' }).end();
      }, 20000);
      response.once('close', () => {
        clearTimeout(timer);
        if (receipt.waiting === response) receipt.waiting = undefined;
      });
    });
  }
}
