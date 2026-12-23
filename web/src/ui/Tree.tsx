import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export interface TreeNode {
  id: string;
  parentId: string | null;
}

/**
 * Nested list with expand and collapse, built on plain lists and buttons (aria-expanded), so it works with
 * every screen reader and keyboard without a custom tree widget.
 */
export function Tree<T extends TreeNode>({ nodes, label, render, initiallyOpen = 2 }: { nodes: T[]; label: string; render: (n: T) => ReactNode; initiallyOpen?: number }) {
  const { t } = useTranslation();
  const children = new Map<string | null, T[]>();
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) {
    const p = n.parentId && ids.has(n.parentId) ? n.parentId : null;
    children.set(p, [...(children.get(p) ?? []), n]);
  }
  const [closed, setClosed] = useState<Set<string>>(() => {
    const s = new Set<string>();
    const walk = (p: string | null, d: number) => (children.get(p) ?? []).forEach((n) => (d >= initiallyOpen - 1 && s.add(n.id), walk(n.id, d + 1)));
    walk(null, 0);
    return s;
  });
  const branch = (parent: string | null): ReactNode => (
    <ul className="tree" aria-label={parent === null ? label : undefined}>
      {(children.get(parent) ?? []).map((n) => {
        const kids = children.get(n.id)?.length ?? 0;
        const open = !closed.has(n.id);
        return (
          <li key={n.id}>
            <div className="tree__row">
              {kids ? (
                <button
                  type="button"
                  className="tree__toggle"
                  aria-expanded={open}
                  aria-label={open ? t('tree.collapse') : t('tree.expand')}
                  onClick={() =>
                    setClosed((s) => {
                      const x = new Set(s);
                      if (open) x.add(n.id);
                      else x.delete(n.id);
                      return x;
                    })
                  }
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 120ms' }}>
                    <path d="M4 2 L8 6 L4 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                </button>
              ) : (
                <span className="tree__spacer" aria-hidden="true" />
              )}
              {render(n)}
            </div>
            {kids > 0 && open && branch(n.id)}
          </li>
        );
      })}
    </ul>
  );
  return <>{branch(null)}</>;
}
