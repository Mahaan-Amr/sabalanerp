export type MaintenanceImageBinding = {format:'sabalan-maintenance-image-binding/v1'|'sabalan-maintenance-image-binding/v2';planSha256:string;contentSha256:string;content:{applicationCommit:string;images:Record<'backend'|'frontend',{image:string}>&{inquiry?:{image:string}};[key:string]:unknown}};
export function maintenanceImageRoles(plan:unknown):Array<'backend'|'frontend'|'inquiry'>;
export function validateMaintenanceBinding(value:unknown):MaintenanceImageBinding;
export function maintenanceImageBinding(plan:unknown,planSha256:string):MaintenanceImageBinding;
export function validateMaintenanceRecord(record:unknown,binding:unknown):unknown;
export function readMaintenanceRecord(file:string,binding:unknown):unknown;
export function validateMaintenanceResume(session:unknown,first:unknown,record:unknown,inherited:unknown):MaintenanceImageBinding|null;
