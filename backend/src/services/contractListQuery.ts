import { ContractStatus, Prisma, type PrismaClient } from '@prisma/client';

const validStatuses = new Set<string>(Object.values(ContractStatus));

export const parseContractStatuses = (value: unknown) => Array.from(new Set(
  String(value || '')
    .split(',')
    .map((status) => status.trim())
    .filter((status) => validStatuses.has(status)),
)) as ContractStatus[];

type ListedContract = { id: string; customerId: string; contractData: Prisma.JsonValue };
type ProjectTextField = 'address' | 'projectName';
const record = (value: Prisma.JsonValue | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

export const readContractProjectText = (contractData: Prisma.JsonValue, field: ProjectTextField) => {
  const value = record(record(contractData)?.project)?.[field];
  return typeof value === 'string' ? value.trim() : '';
};

export const missingContractProjectAddress: Prisma.SalesContractWhereInput = {
  OR: [
    { contractData: { path: ['project', 'address'], equals: Prisma.AnyNull } },
    { contractData: { path: ['project', 'address'], equals: '' } },
  ],
};

export async function readLegacyContractProjectText(
  db: Pick<PrismaClient, 'projectAddress'>,
  contracts: ListedContract[],
  field: ProjectTextField,
) {
  const links = contracts.flatMap(({ id, customerId, contractData }) => {
    const projectId = record(contractData)?.projectId;
    return !readContractProjectText(contractData, field) && typeof projectId === 'string' && projectId
      ? [{ id, customerId, projectId }] : [];
  });
  const result = new Map<string, string>();
  if (!links.length) return result;
  const projects = await db.projectAddress.findMany({
    where: { id: { in: [...new Set(links.map(link => link.projectId))] } },
    select: { id: true, customerId: true, address: true, projectName: true },
  });
  const byId = new Map(projects.map(project => [project.id, project]));
  for (const { id, customerId, projectId } of links) {
    const project = byId.get(projectId);
    if (project?.customerId !== customerId) continue;
    const value = project[field]?.trim();
    if (value) result.set(id, value);
  }
  return result;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');
const contains = (text: string) => ({ contains: escapeLike(text), mode: 'insensitive' as const });

const customerNameWord = (text: string) => [
  { equals: text, mode: 'insensitive' as const },
  { startsWith: `${escapeLike(text)} `, mode: 'insensitive' as const },
  { endsWith: ` ${escapeLike(text)}`, mode: 'insensitive' as const },
  contains(` ${text} `),
];

export const buildContractSearchConditions = (
  search: string,
  legacyAddresses: ReadonlyMap<string, string> = new Map(),
): Prisma.SalesContractWhereInput[] => {
  const addressMatches = (text: string): Prisma.SalesContractWhereInput[] => {
    const legacyMatches = [...legacyAddresses].filter(([, address]) =>
      address.toLowerCase().includes(text.toLowerCase())).map(([id]) => id);
    const conditions: Prisma.SalesContractWhereInput[] = [
      { contractData: { path: ['project', 'address'], string_contains: escapeLike(text) } },
    ];
    if (legacyMatches.length) conditions.push({ AND: [missingContractProjectAddress, { id: { in: legacyMatches } }] });
    return conditions;
  };
  const creatorMatches = (text: string): Prisma.SalesContractWhereInput[] => {
    const match = contains(text);
    return [
      { createdByUser: { firstName: match } },
      { createdByUser: { lastName: match } },
      { createdByUser: { username: match } },
    ];
  };

  const match = contains(search);
  const conditions: Prisma.SalesContractWhereInput[] = [
    { contractNumber: match },
    { title: match },
    { titlePersian: match },
    { customer: { companyName: match } },
    { customer: { nationalCode: match } },
    { customer: { projectManagerName: match } },
    { customer: { firstName: match } },
    { customer: { lastName: match } },
    ...creatorMatches(search),
    ...addressMatches(search),
  ];
  const tokens = [...new Set(search.split(/[\s\u200c]+/).filter(Boolean))];
  if (tokens.length > 1) {
    conditions.push(
      { AND: tokens.map(token => ({
        OR: [
          ...customerNameWord(token).flatMap(name => [{ customer: { firstName: name } }, { customer: { lastName: name } }]),
          { customer: { companyName: contains(token) } },
          ...addressMatches(token),
        ],
      })) },
      { AND: tokens.map(token => ({ OR: creatorMatches(token) })) },
    );
  }

  const sequence = /^\d+$/.test(search) ? Number(search) : NaN;
  if (Number.isInteger(sequence) && sequence <= 2_147_483_647) {
    conditions.push({ creatorSequenceNumber: sequence });
  }
  return conditions;
};
