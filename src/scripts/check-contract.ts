import { readFile, writeFile } from 'node:fs/promises';
import { additions, breakingChanges, type OpenApi } from '../contract/openapi-diff.js';
import { currentSpec } from './spec.js';

// Compares the API against the released contract (contracts/openapi.v1.json).
//   node dist/scripts/check-contract.js           fails on breaking changes
//   node dist/scripts/check-contract.js --update  records additive changes as the new contract
const FILE = 'contracts/openapi.v1.json';
const released = JSON.parse(await readFile(FILE, 'utf8')) as OpenApi;
const now = (await currentSpec()) as unknown as OpenApi;
const broken = breakingChanges(released, now);
const added = additions(released, now);
if (broken.length) {
  console.error(`Breaking changes against ${FILE}:\n${broken.map((b) => `  - ${b}`).join('\n')}`);
  console.error('Keep the old behaviour, or publish /v2 for the change (see docs/api-versioning.md).');
  process.exit(1);
}
if (process.argv.includes('--update')) {
  await writeFile(FILE, `${JSON.stringify(now, null, 2)}\n`);
  console.log(`updated ${FILE} (${added.length} new operations)`);
} else if (JSON.stringify(released) !== JSON.stringify(now)) {
  console.log(`No breaking changes. ${added.length} new operation(s); run "npm run contract:update" to record them.`);
} else console.log('Contract unchanged.');
