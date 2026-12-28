// Adds a platform operator with the shared platform key, for the first admin and for test setup. Usage:
//   npm run operator:add -- <subject> <email> <name> <viewer|operator|admin>
// Reads PLATFORM_API_KEY from the environment (npm scripts load .env) and ERM_API_URL (default http://localhost:3000).
const [subject, email, name, role] = process.argv.slice(2);
const key = process.env.PLATFORM_API_KEY;
if (!subject || !email || !name || !['viewer', 'operator', 'admin'].includes(role ?? '') || !key) {
  console.error('usage: npm run operator:add -- <subject> <email> <name> <viewer|operator|admin>   (needs PLATFORM_API_KEY)');
  process.exit(1);
}
const api = process.env.ERM_API_URL ?? 'http://localhost:3000';
const res = await fetch(`${api}/v1/platform/operators`, {
  method: 'POST',
  headers: { 'x-platform-key': key, 'content-type': 'application/json' },
  body: JSON.stringify({ subject, email, name, role }),
});
if (res.status !== 201) {
  console.error(`could not add the operator: ${res.status} ${await res.text()}`);
  process.exit(1);
}
console.log(((await res.json()) as { id: string }).id);
