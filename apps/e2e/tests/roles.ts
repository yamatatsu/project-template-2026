import { fileURLToPath } from 'node:url';

export const roles = ['admin', 'member'] as const;
export type Role = (typeof roles)[number];

export function storageStatePath(role: Role): string {
  return fileURLToPath(new URL(`../.auth/${role}.json`, import.meta.url));
}
