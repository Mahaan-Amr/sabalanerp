import {createHash} from 'node:crypto';

const serviceByColor = Object.freeze({blue:'frontend', green:'frontend-green', staging:'frontend-staging'});
export const erpFrontendServices = Object.freeze(Object.values(serviceByColor));

export function erpFrontendSlotId(service, buildId) {
  const color = Object.keys(serviceByColor).find(name=>serviceByColor[name]===service);
  if (!color || typeof buildId !== 'string' || !/^[a-z][a-z0-9_-]{7,95}$/.test(buildId)) throw Error('ERP_FRONTEND_SLOT_INVALID');
  return `frontend_${color}_${createHash('sha256').update(buildId).digest('hex')}`;
}

export function erpFrontendService(slotId, buildId) {
  const color = /^frontend_(blue|green|staging)(?:_[a-f0-9]{64})?$/.exec(slotId)?.[1];
  const service = serviceByColor[color];
  if (!service || (slotId !== 'frontend_blue' && slotId !== 'frontend_green' && slotId !== erpFrontendSlotId(service,buildId))) {
    throw Error('ERP_FRONTEND_SLOT_INVALID');
  }
  return service;
}

/** Preserve the current and prior rollback runtime through candidate startup. */
export function erpFrontendRotationPlan(publication, now = Date.now()) {
  if (!publication) return {service:'frontend-green', retire:null};
  const {registry,rollbackBuildId} = publication;
  const holders = new Map(registry.builds.map(build=>[erpFrontendService(build.slotId,build.id),build]));
  if (holders.size !== registry.builds.length) throw Error('ERP_FRONTEND_SLOT_REUSED');
  const priority = ['frontend-green','frontend-staging','frontend'];
  const free = priority.find(service=>!holders.has(service));
  if (free) return {service:free,retire:null};
  for (const service of priority) {
    const build = holders.get(service);
    if (build.id !== registry.current.erp && build.id !== rollbackBuildId && build.retiredAt!==null
      && build.supportUntil!==null && Date.parse(build.supportUntil)<=now) return {service,retire:build};
  }
  return null;
}
