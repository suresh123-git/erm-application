import { v7, validate } from 'uuid';

/** Time-ordered UUID v7: sorts by creation time, which keeps indexes and cursor paging simple. */
export const newId = (): string => v7();
export const isUuid = (s: unknown): s is string => typeof s === 'string' && validate(s);
