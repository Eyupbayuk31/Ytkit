import type { ReactNode } from 'react';

/** One line of a detail sheet; leaves itself out when there is nothing to say. */
export function Fact({ name, long, children }: { name: string; long?: boolean; children: ReactNode }) {
  if (children == null || children === '' || children === '—') return null;
  return (
    <div className="fact" data-long={long || undefined}>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}
