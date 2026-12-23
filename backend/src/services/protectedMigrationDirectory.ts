import path from 'node:path';

// Both builds ship the same /app/prisma tree. Only dist-cutover retains src/.
const root = path.resolve(__dirname, '../..');
export const protectedMigrationDirectory = path.resolve(
  path.basename(root) === 'dist-cutover' && path.basename(path.dirname(__dirname)) === 'src'
    ? path.dirname(root) : root, 'prisma/migrations',
);
