import { PipeTransform } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { badRequest } from './errors.js';

/** Validates and parses a request body or query with a zod schema. */
export class ZodPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.infer<T> {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      throw badRequest('validation_failed', 'The request is not valid', {
        errors: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return r.data;
  }
}

/** Documents a zod body schema in OpenAPI. */
/**
 * Request bodies are documented in input mode: a field with a default is optional for the client,
 * and a body that may be omitted entirely is marked not required.
 */
export const ApiZodBody = (schema: z.ZodType) =>
  ApiBody({ schema: z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input' }) as object, required: !schema.safeParse(undefined).success });

export const uuidParam = z.string().uuid();
export const ApiCursorQuery = () => (target: object, key: string | symbol, desc: PropertyDescriptor) => {
  ApiQuery({ name: 'cursor', required: false, description: 'Opaque cursor from the previous page' })(target, key, desc);
  ApiQuery({ name: 'limit', required: false, description: '1–200, default 50' })(target, key, desc);
};
