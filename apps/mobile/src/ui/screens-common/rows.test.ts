import { createElement as h, Fragment } from 'react';
import { describe, expect, it } from 'vitest';
import { rowsOf } from './rows';

describe('rowsOf', () => {
  // The friend sheet's sharing summary: rows, then a fragment of rows ("two children with the same key, .0").
  it('gives every row its own key when rows and fragments mix', () => {
    const rows = rowsOf([h('a', { key: 'x' }), h(Fragment, { key: 'f' }, h('b'), false, h(Fragment, null, h('c'), h('d')))]);
    const mixed = rowsOf(h(Fragment, null, h('a'), null, h(Fragment, null, h('b'), h('c')), ['p', 'q'].map((k) => h('i', { key: k }))));
    for (const r of [rows, mixed]) expect(new Set(r.map((x) => x.key)).size).toBe(r.length);
    expect(rows).toHaveLength(4);
    expect(mixed).toHaveLength(5);
  });
});
