import type { ReactNode } from 'react';

export interface OpsTableProps {
  captionId: string;
  caption: string;
  columns: readonly string[];
  children: ReactNode;
}

/** Scrollable, keyboard-reachable table shell shared by the ops page sections. */
export function OpsTable({ captionId, caption, columns, children }: OpsTableProps) {
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG scrollable-region keyboard access per responsive-table guidance
      tabIndex={0}
      aria-labelledby={captionId}
      className="ops-table-wrapper rounded-2xl border-2 border-stone-300 bg-white"
    >
      <table className="ops-table text-left text-base text-stone-950">
        <caption
          id={captionId}
          className="border-b-2 border-stone-200 bg-stone-50 px-4 py-3 text-left text-lg font-bold text-stone-950"
        >
          {caption}
        </caption>
        <thead className="bg-stone-100 text-stone-950">
          <tr>
            {columns.map((column) => (
              <th
                key={column}
                scope="col"
                className="border-b-2 border-stone-300 px-4 py-3 font-bold"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </section>
  );
}
