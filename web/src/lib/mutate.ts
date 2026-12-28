import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { ApiProblem } from '../api/problem';
import { useToast } from '../ui/Misc';

/**
 * Every change goes through here: on success it refreshes the named queries and confirms with a toast
 * named after the action ("Role saved"); on failure it keeps the problem for the form to show.
 */
export function useApiMutation<I, O = unknown>(opts: {
  fn: (input: I) => Promise<O>;
  invalidate?: QueryKey[];
  success?: string | ((out: O) => string);
  onDone?: (out: O, input: I) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation<O, unknown, I>({
    mutationFn: opts.fn,
    onSuccess: async (out, input) => {
      await Promise.all((opts.invalidate ?? []).map((k) => qc.invalidateQueries({ queryKey: k })));
      const msg = typeof opts.success === 'function' ? opts.success(out) : opts.success;
      if (msg) toast(msg);
      opts.onDone?.(out, input);
    },
  });
  const problem = m.error instanceof ApiProblem ? m.error : null;
  return {
    ...m,
    problem,
    /** Messages keyed by field name, for the fields that caused them. */
    fieldErrors: problem?.fieldErrors() ?? {},
    /** The API's own explanation, always shown at the top of the form so no error goes unseen. */
    formError: m.error ? (problem?.detail ?? (m.error as Error).message) : undefined,
  };
}
