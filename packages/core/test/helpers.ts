import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { validateConfig } from '../src/config';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const fixture = (...p: string[]) => readFileSync(join(root, 'fixtures', ...p));
export const config = () =>
  validateConfig(JSON.parse(readFileSync(join(root, 'config', 'tenants', 'demo.json'), 'utf8')));
export const scenarios = () => JSON.parse(fixture('scenarios.json').toString('utf8'));
