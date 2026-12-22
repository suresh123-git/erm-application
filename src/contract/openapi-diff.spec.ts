import { describe, expect, it } from 'vitest';
import { additions, breakingChanges, type OpenApi } from './openapi-diff.js';

const body = (schema: object, required = true) => ({ requestBody: { required, content: { 'application/json': { schema } } } });
const base: OpenApi = {
  paths: {
    '/v1/risks': {
      get: { parameters: [{ name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['draft', 'active'] } }] },
      post: body({ type: 'object', required: ['title'], properties: { title: { type: 'string', maxLength: 300 }, tags: { type: 'array', items: { type: 'string' } } } }),
    },
  },
};
const clone = () => JSON.parse(JSON.stringify(base)) as OpenApi & { paths: any };

describe('breakingChanges', () => {
  it('finds nothing between identical documents and allows additions', () => {
    const b = clone();
    b.paths['/v1/risks'].post.requestBody.content['application/json'].schema.properties.note = { type: 'string' };
    b.paths['/v1/risks'].get.parameters[0].schema.enum.push('retired');
    b.paths['/v1/risks'].post.requestBody.content['application/json'].schema.properties.title.maxLength = 500;
    b.paths['/v1/controls'] = { get: {} };
    expect(breakingChanges(base, b)).toEqual([]);
    expect(additions(base, b)).toEqual(['GET /v1/controls']);
  });

  it('flags removals, new requirements, type changes and tightened limits', () => {
    const b = clone();
    delete b.paths['/v1/risks'].get;
    const s = b.paths['/v1/risks'].post.requestBody.content['application/json'].schema;
    s.required.push('ownerId');
    s.properties.ownerId = { type: 'string' };
    s.properties.title.maxLength = 100;
    s.properties.tags.items = { type: 'number' };
    expect(breakingChanges(base, b)).toEqual([
      'GET /v1/risks: removed',
      'POST /v1/risks body.title: maxLength lowered to 100',
      'POST /v1/risks body.tags[]: type changed from string to number',
      'POST /v1/risks body.ownerId: now required',
    ]);
  });

  it('flags removed enum values and parameters that became required', () => {
    const b = clone();
    b.paths['/v1/risks'].get.parameters[0].required = true;
    b.paths['/v1/risks'].get.parameters[0].schema.enum = ['active'];
    expect(breakingChanges(base, b)).toEqual(['GET /v1/risks: parameter status now required', 'GET /v1/risks parameter status: enum values removed: draft']);
  });
});
