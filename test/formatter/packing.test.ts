import { describe, it, expect } from 'vitest';
import { formatSQL } from '../helpers';

// Fill-to-width ("packed") layouts: list items and AND/OR conditions share a
// line until it reaches whitespace.wrapLinesLongerThan, then wrap.

const WIDTH = 60;

const PACKED = {
  whitespace: { wrapLongLines: true, wrapLinesLongerThan: WIDTH },
  lists: { placeFirstItemOnNewLine: 'never', placeSubsequentItemsOnNewLines: 'ifLongerThanWrapColumn' },
  dml: {
    collapseShortStatements: false,
    listItems: {
      placeFromTableOnNewLine: 'never',
      placeWhereConditionOnNewLine: 'never',
      placeGroupByAndOrderByOnNewLine: 'never',
    },
  },
  joinStatements: { on: { placeOnNewLine: false } },
  operators: { andOr: { placeOnNewLine: 'ifLongerThanWrapColumn' } },
};

function maxLen(s: string): number {
  return Math.max(...s.split('\n').map(l => l.length));
}

describe('packed select columns', () => {
  const sql = 'SELECT col_one, col_two, col_three, col_four, col_five, col_six, col_seven, col_eight FROM t';

  it('fills lines up to the wrap column', () => {
    const out = formatSQL(sql, PACKED).trimEnd();
    expect(out).toBe(
      'SELECT col_one, col_two, col_three, col_four, col_five,\n' +
      '    col_six, col_seven, col_eight\n' +
      'FROM t'
    );
    expect(maxLen(out)).toBeLessThanOrEqual(WIDTH);
  });

  it('places everything on one line with "never"', () => {
    const out = formatSQL(sql, { ...PACKED, lists: { ...PACKED.lists, placeSubsequentItemsOnNewLines: 'never' } });
    expect(out.split('\n')[0]).toBe(
      'SELECT col_one, col_two, col_three, col_four, col_five, col_six, col_seven, col_eight'
    );
  });

  it('starts the packed list on its own line when placeFirstItemOnNewLine is always', () => {
    const out = formatSQL(sql, { ...PACKED, lists: { ...PACKED.lists, placeFirstItemOnNewLine: 'always' } }).trimEnd();
    expect(out).toBe(
      'SELECT\n' +
      '    col_one, col_two, col_three, col_four, col_five,\n' +
      '    col_six, col_seven, col_eight\n' +
      'FROM t'
    );
  });

  it('aligns continuation lines with the first item when configured', () => {
    const out = formatSQL(sql, { ...PACKED, lists: { ...PACKED.lists, alignSubsequentItemsWithFirstItem: true } });
    expect(out.split('\n')[1]).toMatch(/^ {7}col_/);
  });

  it('keeps one column per line when a column has a comment', () => {
    const out = formatSQL('SELECT a, -- note\n b, c FROM t', PACKED);
    expect(out).toContain('-- note');
    expect(out.split('\n').length).toBeGreaterThan(2);
  });

  it('leaves the default one-per-line layout unchanged', () => {
    const out = formatSQL(sql, { dml: { collapseShortStatements: false } });
    expect(out.split('\n')[1]).toBe('    col_two,');
  });
});

describe('packed conditions', () => {
  it('packs WHERE conditions after the keyword', () => {
    const out = formatSQL(
      "SELECT a FROM t WHERE alpha = 1 AND beta = 2 AND gamma = 3 AND delta = 4 AND epsilon = 5 AND zeta = 6",
      PACKED,
    ).trimEnd();
    expect(out).toBe(
      'SELECT a\n' +
      'FROM t\n' +
      'WHERE alpha = 1 AND beta = 2 AND gamma = 3 AND delta = 4\n' +
      '    AND epsilon = 5 AND zeta = 6'
    );
  });

  it('keeps parenthesized groups intact', () => {
    const out = formatSQL('SELECT a FROM t WHERE (x = 1 OR y = 2) AND z = 3', PACKED);
    expect(out).toContain('WHERE (x = 1 OR y = 2) AND z = 3');
  });

  it('keeps ON on the join line when it fits', () => {
    const out = formatSQL('SELECT a FROM t1 INNER JOIN t2 ON t1.id = t2.id AND t1.k = t2.k', PACKED);
    expect(out).toContain('    INNER JOIN t2 ON t1.id = t2.id AND t1.k = t2.k');
  });

  it('moves a long ON to its own line and packs it', () => {
    const out = formatSQL(
      'SELECT a FROM t1 INNER JOIN t2 ON t1.a = t2.a AND t1.b = t2.b AND t1.c = t2.c AND t1.d = t2.d AND t1.e = t2.e',
      PACKED,
    ).trimEnd();
    expect(out).toBe(
      'SELECT a\n' +
      'FROM t1\n' +
      '    INNER JOIN t2\n' +
      '        ON t1.a = t2.a AND t1.b = t2.b AND t1.c = t2.c\n' +
      '        AND t1.d = t2.d AND t1.e = t2.e'
    );
    expect(maxLen(out)).toBeLessThanOrEqual(WIDTH);
  });

  it('packs HAVING conditions', () => {
    const out = formatSQL(
      "SELECT a FROM t GROUP BY a HAVING COUNT(*) > 1 AND SUM(b) > 500 AND MAX(c) > 10 AND MIN(d) < 20",
      PACKED,
    );
    expect(out).toContain('HAVING COUNT(*) > 1 AND SUM(b) > 500 AND MAX(c) > 10\n    AND MIN(d) < 20');
  });

  it('keeps conditions with comments on separate lines', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1\n-- first\nAND y = 2', PACKED);
    expect(out).toContain('WHERE x = 1\n    -- first\n    AND y = 2');
  });
});

describe('packed GROUP BY / ORDER BY / SET', () => {
  it('packs GROUP BY and ORDER BY items', () => {
    const out = formatSQL(
      'SELECT a FROM t GROUP BY first_col, second_col, third_col, fourth_col, fifth_col, sixth_col ORDER BY a DESC, b',
      PACKED,
    );
    expect(out).toContain('GROUP BY first_col, second_col, third_col, fourth_col,\n    fifth_col, sixth_col');
    expect(out).toContain('ORDER BY a DESC, b');
  });

  it('packs UPDATE SET assignments', () => {
    const out = formatSQL(
      "UPDATE t SET first_name = 'Bob', last_name = 'Smith', modified = GETDATE(), active = 1 WHERE id = 5",
      PACKED,
    ).trimEnd();
    expect(out).toBe(
      'UPDATE t\n' +
      "SET first_name = 'Bob', last_name = 'Smith',\n" +
      '    modified = GETDATE(), active = 1\n' +
      'WHERE id = 5'
    );
  });
});
