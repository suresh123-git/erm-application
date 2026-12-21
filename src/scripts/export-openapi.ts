import { writeFile } from 'node:fs/promises';
import { currentSpec } from './spec.js';

// Writes openapi.json, the build artifact handed to the frontend team.
await writeFile('openapi.json', JSON.stringify(await currentSpec(), null, 2));
console.log('wrote openapi.json');
