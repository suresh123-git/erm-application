import { AsyncLocalStorage } from 'node:async_hooks';

/** Per-request facts every layer may need. Set by the auth guard; read by the database layer. */
export interface RequestContext {
  requestId: string;
  tenantId?: string;
  userId?: string;
  ip?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const Context = {
  run<T>(ctx: RequestContext, fn: () => T): T {
    return storage.run(ctx, fn);
  },
  get(): RequestContext | undefined {
    return storage.getStore();
  },
  /** The current context, throwing if a tenant-scoped call happens outside an authenticated request. */
  require(): Required<Pick<RequestContext, 'tenantId' | 'userId'>> & RequestContext {
    const ctx = storage.getStore();
    if (!ctx?.tenantId || !ctx.userId) throw new Error('No authenticated tenant context');
    return ctx as Required<Pick<RequestContext, 'tenantId' | 'userId'>> & RequestContext;
  },
};
