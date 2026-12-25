import { Children, Fragment, isValidElement, type ReactNode } from 'react';

/**
 * Rows as a flat list: fragments opened, empty conditionals dropped, so `Group` can draw a line between any two rows.
 * Keys carry the fragment they came from: React numbers each fragment's children from .0 again.
 */
export function rowsOf(children: ReactNode, prefix = ''): { key: string; row: ReactNode }[] {
  return Children.toArray(children).flatMap((row, i) => {
    const key = `${prefix}${isValidElement(row) ? row.key : i}`;
    return isValidElement<{ children?: ReactNode }>(row) && row.type === Fragment ? rowsOf(row.props.children, key) : [{ key, row }];
  });
}
