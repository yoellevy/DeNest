// Shared helpers for the local reader. Structure only: no code bodies or free text leave the machine.
import { createHash } from 'node:crypto';

export const maxCoverageGaps=3;
export const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
export const stableId=(...parts)=>hash(parts).slice(0,32);
export const safeRelativePath=path=>typeof path==='string' && path.length>0 && !/[\\\0:]/.test(path) && !path.startsWith('/') && path.split('/').every(part=>part && part!=='.' && part!=='..');
