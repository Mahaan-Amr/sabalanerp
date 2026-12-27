// Console-only diagnostic in an authorized Green ERP tab. Observe a normal
// Axios acknowledgement without intercepting, initiating or replaying writes.
const observeErpRollback = (() => {
  const valid = ok => { if (!ok) throw Error('ERP_ROLLBACK_INCONCLUSIVE'); };
  const id = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
  const build = s => typeof s === 'string' && /^erp_[a-z0-9_-]{8,90}$/.test(s);
  const salt = crypto.randomUUID();
  let state = 'start', scope, green, greenHead, started, contract, previousStatus, acknowledged, before;

  async function digest(value) {
    const bytes = new TextEncoder().encode(JSON.stringify([salt,value]));
    return sha(bytes);
  }

  async function sha(bytes) {
    const hash = await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),n => n.toString(16).padStart(2,'0')).join('');
  }

  async function read(slot,path) {
    const response = await fetch(path,{headers:{'x-deployment-id':slot,...scope},
      mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(10000)});
    valid(response.status === 200);
    return response;
  }

  async function api(slot,path) {
    const response = await read(slot,'/api/'+path);
    const body = await response.json();
    valid(body.success === true && body.data);
    return {body,time:Date.parse(response.headers.get('date'))};
  }

  async function session(slot) {
    const {body,time} = await api(slot,'auth/me');
    const user = body.data.id, sessionId = body.session.id;
    valid(id(user) && id(sessionId) && Number.isSafeInteger(time));
    scope ??= {'x-sabalan-expected-user':user,'x-sabalan-expected-session':sessionId};
    valid(scope['x-sabalan-expected-user'] === user && scope['x-sabalan-expected-session'] === sessionId);
    return time;
  }

  function accept(response) {
    const {config,request,data,status} = response;
    const key = data.data.contractId;
    valid(status === 200 && data.success === true && data.data.status === 'CANCELLED' && key === contract);
    valid(config.method === 'post' && config.url === '/sales/contracts/'+key+'/cancel' &&
      request.responseURL === location.origin+'/api'+config.url);
    for (const [name,value] of Object.entries({'x-deployment-id':green,...scope})) {
      valid(config.headers.get(name) === value);
    }
    const time = Date.parse(request.getResponseHeader('date'));
    valid(time > started);
    acknowledged = time;
  }

  async function measure(slot) {
    const from = await session(slot);
    const path = 'sales/contracts/'+contract;
    const {body:{data:sale}} = await api(slot,path);
    const {contractNumber:number,customerId,signatures,contractData,totalAmount,commercialRevision} = sale;
    const cancellation = signatures.cancellation;
    const changed = Date.parse(cancellation.at);
    // Already-cancelled contracts also yield HTTP 200. Require a fresh event.
    valid(sale.id === contract && sale.status === 'CANCELLED' && !sale.partnerCaseId &&
      cancellation.by === scope['x-sabalan-expected-user'] && cancellation.previousStatus === previousStatus &&
      changed > started+1000 && changed < acknowledged+1000);
    valid(id(customerId) && typeof number === 'string' && /^[1-9][0-9]{5,15}$/.test(number) &&
      contractData && totalAmount != null && Number.isSafeInteger(commercialRevision));
    const file = signatures.print.pdfPath.split('/').pop();
    valid(file.startsWith('sales_contract_'+number+'_') && /^sales_contract_\d+_\d{13}\.pdf$/.test(file));
    // Never call the PDF generation endpoint, including on a cache miss.
    const response = await read(slot,'/files/contracts/'+file);
    const length = Number(response.headers.get('content-length'));
    valid(Number.isSafeInteger(length) && length > 0 && length <= 32*1024*1024);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const decode = new TextDecoder();
    valid(bytes.length === length && decode.decode(bytes.slice(0,5)) === '%PDF-' &&
      decode.decode(bytes.slice(-128)).trimEnd().endsWith('%%EOF'));
    const fileHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))];
    const {body:{data:notice}} = await api(slot,path+'/cancellation-notice');
    valid(id(notice.id) && notice.contractId === contract && notice.sourceContractId === contract &&
      notice.customerId === customerId && notice.contractNumber === number && notice.createdAt === cancellation.at &&
      /^ordinary-cancel:[a-f0-9-]{36}$/.test(notice.eventKey) && notice.status === 'SENT' &&
      notice.attemptCount === 1 && notice.attempts.length === 1);
    const [attempt] = notice.attempts;
    valid(id(attempt.id) && attempt.noticeId === notice.id && attempt.sequence === 1 && attempt.status === 'SENT' &&
      typeof attempt.providerMessageId === 'string' && /^[1-9]\d*$/.test(attempt.providerMessageId) &&
      Date.parse(attempt.createdAt) >= changed && Date.parse(attempt.completedAt) >= Date.parse(attempt.createdAt));
    const until = await session(slot);
    valid(until >= from && Date.parse(attempt.completedAt) < until+1000);
    const link = await sha(new TextEncoder().encode(['erp-cancellation-v1',greenHead,contract,
      notice.id,attempt.id,attempt.providerMessageId].join('|')));
    return {from,until,link,write:await digest({contract,number,customerId,signatures,contractData,totalAmount,commercialRevision}),
      file:await digest([file,fileHash]),effect:await digest([notice.id,notice.eventKey,notice.createdAt,attempt])};
  }

  return async (phase,input) => {
    valid(location.origin === 'https://sabalanerp.com' && state === phase);
    state = 'busy';
    try {
      if (phase === 'start') {
        valid(build(input.green) && id(input.contract) && /^[a-f0-9]{64}$/.test(input.head));
        green = input.green;
        greenHead = input.head;
        contract = input.contract;
        await session(green);
        const {body:{data:sale}} = await api(green,'sales/contracts/'+contract);
        valid(sale.id === contract && !sale.partnerCaseId && id(sale.status) && sale.status !== 'CANCELLED');
        previousStatus = sale.status;
        started = await session(green);
        state = 'accept';
      } else if (phase === 'accept') {
        accept(input);
        state = 'green';
      } else if (phase === 'green') {
        before = await measure(green);
        valid(before.from >= acknowledged);
        state = 'return';
        return {phase,link:before.link,since:started+1001,until:acknowledged+1000,productionAdmission:false};
      } else {
        const {blue,head} = input;
        valid(phase === 'return' && build(blue) && blue !== green && /^[a-f0-9]{64}$/.test(head));
        const after = await measure(blue);
        valid(after.from > before.until && after.until-started <= 3600000);
        for (const key of ['write','file','effect','link']) valid(before[key] === after[key]);
        state = 'done';
        return {format:'sabalan-passive-cancellation/v1',productionAdmission:false,
          green,greenHead,blue,returnHead:head,started,acknowledged,before,after};
      }
      return {phase,productionAdmission:false};
    } catch {
      state = 'failed';
      throw Error('ERP_ROLLBACK_INCONCLUSIVE');
    } finally {
      if (state === 'failed' || state === 'done') scope = contract = before = undefined;
    }
  };
})();
