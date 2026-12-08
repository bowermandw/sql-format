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

  it('moves a comment on its own line before AND to the end of the packed line', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1\n-- first\nAND y = 2', PACKED);
    expect(out).toContain('WHERE x = 1 AND y = 2 -- first');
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

describe('comments in conditions', () => {
  it('keeps a line comment after a literal (default layout)', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1 -- first\n AND y = 2', { dml: { collapseShortStatements: false } });
    expect(out).toContain('    x = 1 -- first\n    AND y = 2');
  });

  it('keeps a line comment after a literal with aligned comparisons', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1 -- first\n AND yy = 2', {
      dml: { collapseShortStatements: false },
      operators: { comparison: { align: true } },
    });
    expect(out).toContain('    x      = 1 -- first\n    AND yy = 2');
  });

  it('places the semicolon before a trailing line comment', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = y -- c1\n AND z = w -- c2\n;', { dml: { collapseShortStatements: false } });
    expect(out).toContain('    AND z = w; -- c2');
  });

  it('places an inserted semicolon before a trailing line comment', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1 -- c', {
      dml: { collapseShortStatements: false },
      whitespace: { insertSemicolons: 'insert' },
    });
    expect(out).toContain('    x = 1; -- c');
  });

  it('places a closing parenthesis before a trailing line comment', () => {
    const out = formatSQL('SELECT a FROM t WHERE (x = y -- c5\n OR z = w -- c6\n) AND q = r', { dml: { collapseShortStatements: false } });
    expect(out).toContain('    OR z = w) -- c6\n    AND q = r');
  });

  it('does not mistake -- inside a string for a comment', () => {
    const out = formatSQL("SELECT a FROM t WHERE x = 'a--b'", {
      dml: { collapseShortStatements: false },
      whitespace: { insertSemicolons: 'insert' },
    });
    expect(out).toContain("    x = 'a--b';");
  });

  it('wraps packed conditions by content, then appends their comments', () => {
    const out = formatSQL(
      'SELECT a FROM t WHERE alpha = 1 -- first\n AND beta = 2 AND gamma = 3 AND delta = 4 -- fourth\n AND epsilon = 5 AND zeta = 6',
      PACKED,
    ).trimEnd();
    expect(out).toBe(
      'SELECT a\n' +
      'FROM t\n' +
      'WHERE alpha = 1 AND beta = 2 AND gamma = 3 AND delta = 4 -- first -- fourth\n' +
      '    AND epsilon = 5 AND zeta = 6'
    );
  });

  it('keeps single-line block comments inline in packed conditions', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1 /* one */ AND y = 2', PACKED);
    expect(out).toContain('WHERE x = 1 /* one */ AND y = 2');
  });

  it('appends comments to a fully collapsed condition list', () => {
    const out = formatSQL('SELECT a FROM t WHERE x = 1 -- first\n AND y = 2;', {
      ...PACKED,
      operators: { andOr: { placeOnNewLine: 'never' } },
    });
    expect(out).toContain('WHERE x = 1 AND y = 2; -- first');
  });

  it('moves comments in packed ON conditions to the end of the line', () => {
    const out = formatSQL('SELECT a FROM t1 INNER JOIN t2 ON t1.a = t2.a -- join\n AND t1.b = 5 WHERE x = 1', PACKED);
    expect(out).toContain('    INNER JOIN t2\n        ON t1.a = t2.a AND t1.b = 5 -- join\nWHERE x = 1');
  });
});

describe('comments on SELECT columns', () => {
  const EXPANDED = { dml: { collapseShortStatements: false } };

  it('wraps packed columns by content, then appends their comments', () => {
    const out = formatSQL(
      'SELECT col_one, -- first\n col_two, col_three, col_four, col_five -- fifth\n , col_six, col_seven, col_eight FROM t',
      PACKED,
    ).trimEnd();
    expect(out).toBe(
      'SELECT col_one, col_two, col_three, col_four, col_five, -- first -- fifth\n' +
      '    col_six, col_seven, col_eight\n' +
      'FROM t'
    );
  });

  it('moves a commented-out column to the end of the previous column line', () => {
    const out = formatSQL('SELECT a,\n-- b,\nc FROM t', PACKED);
    expect(out).toContain('SELECT a, c -- b,');
  });

  it('keeps single-line block comments inline in packed columns', () => {
    const out = formatSQL('SELECT a /* one */, b FROM t', PACKED);
    expect(out).toContain('SELECT a /* one */, b');
  });

  it('places the semicolon before a comment on the last packed line', () => {
    const out = formatSQL('SELECT a, b -- last\n;', PACKED);
    expect(out).toContain('SELECT a, b; -- last');
  });

  it('keeps one column per line when a comment is inside a column expression', () => {
    const out = formatSQL('SELECT a, b /* inside */ + 1 AS c, d FROM t', PACKED);
    expect(out).toContain('    b /* inside */ + 1 AS c,');
  });

  it('starts the columns on the next line after a comment on SELECT', () => {
    expect(formatSQL('SELECT -- note\n a, b FROM t', PACKED)).toContain('SELECT -- note\n    a, b\nFROM t');
    expect(formatSQL('SELECT -- note\n a, b FROM t', EXPANDED)).toContain('SELECT -- note\n    a,\n    b\n');
  });

  it('keeps a comment after a function call', () => {
    expect(formatSQL('SELECT COUNT(*) -- cnt\n, MAX(z) FROM t', EXPANDED)).toContain('SELECT COUNT(*), -- cnt\n    MAX(z)');
    expect(formatSQL('SELECT COUNT(*) -- cnt\n, MAX(z) FROM t', PACKED)).toContain('SELECT COUNT(*), MAX(z) -- cnt');
  });

  it('keeps a comment after a literal column', () => {
    expect(formatSQL('SELECT 1 -- one\n, b FROM t', EXPANDED)).toContain('SELECT 1, -- one\n    b');
  });

  it('keeps comments before and after a comma (one per line)', () => {
    const out = formatSQL('SELECT a -- ca\n, b, -- cb\n c FROM t', EXPANDED);
    expect(out).toContain('SELECT a, -- ca\n    b, -- cb\n    c\n');
  });

  it('keeps column comments with leading commas', () => {
    const out = formatSQL('SELECT a -- ca\n, b, -- cb\n c FROM t', {
      ...EXPANDED,
      lists: { commas: { placeCommasBeforeItems: true } },
    });
    expect(out).toContain('SELECT a -- ca\n   ,b -- cb\n   ,c\n');
  });
});

describe('comments in GROUP BY, ORDER BY and SET', () => {
  const EXPANDED = { dml: { collapseShortStatements: false } };
  const GROUP_ORDER =
    'SELECT a FROM t GROUP BY a -- ga\n, b, -- gb\n-- old_col,\nc, COUNT(x) -- gfn\n, 1 -- glit\n' +
    'ORDER BY a DESC -- oa\n, b, -- ob\n-- old_order,\nc -- oc\n;';
  const SET =
    'UPDATE t SET a = 1 -- sa\n, b = c, -- sb\n-- old = 2,\nd = GETDATE() -- sd\n, e = f -- se\nWHERE id = 1;';

  it('keeps every comment one per line, after the comma', () => {
    const out = formatSQL(GROUP_ORDER, EXPANDED);
    expect(out).toContain(
      'GROUP BY\n    a, -- ga\n    b, -- gb\n    -- old_col,\n    c,\n    COUNT(x), -- gfn\n    1 -- glit\n'
    );
    expect(out).toContain('ORDER BY\n    a DESC, -- oa\n    b, -- ob\n    -- old_order,\n    c; -- oc');
  });

  it('keeps every SET comment one per line, after the comma', () => {
    const out = formatSQL(SET, EXPANDED);
    expect(out).toContain(
      'SET\n    a = 1, -- sa\n    b = c, -- sb\n    -- old = 2,\n    d = GETDATE(), -- sd\n    e = f -- se\nWHERE'
    );
  });

  it('packs GROUP BY and ORDER BY by content and appends comments in source order', () => {
    const out = formatSQL(GROUP_ORDER, PACKED);
    expect(out).toContain('GROUP BY a, b, c, COUNT(x), 1 -- ga -- gb -- old_col, -- gfn -- glit\n');
    expect(out).toContain('ORDER BY a DESC, b, c; -- oa -- ob -- old_order, -- oc');
  });

  it('packs SET by content and appends comments in source order', () => {
    const out = formatSQL(SET, PACKED);
    expect(out).toContain('SET a = 1, b = c, d = GETDATE(), e = f -- sa -- sb -- old = 2, -- sd -- se\nWHERE id = 1;');
  });

  it('wraps packed GROUP BY by content, ignoring comment length', () => {
    const out = formatSQL(
      'SELECT a FROM t GROUP BY first_col, -- first\n second_col, third_col, fourth_col, fifth_col, sixth_col',
      PACKED,
    ).trimEnd();
    expect(out).toContain('GROUP BY first_col, second_col, third_col, fourth_col, -- first\n    fifth_col, sixth_col');
  });

  it('keeps single-line block comments inline', () => {
    expect(formatSQL('SELECT a FROM t ORDER BY a /* one */, b', PACKED)).toContain('ORDER BY a /* one */, b');
  });

  it('ends the keyword line after a comment on the keyword', () => {
    expect(formatSQL('SELECT a FROM t GROUP BY -- note\n a, b', PACKED)).toContain('GROUP BY -- note\n    a, b');
    expect(formatSQL('UPDATE t SET -- note\n a = 1, b = 2 WHERE id = 1', PACKED)).toContain('SET -- note\n    a = 1, b = 2\n');
  });

  it('falls back to one item per line for a comment inside an item, keeping the comma safe', () => {
    const out = formatSQL('SELECT a FROM t ORDER BY a, COALESCE(b, c /* in */ + 1) -- co\n, d', PACKED);
    expect(out).toContain('    COALESCE(b, c /* in */ + 1), -- co\n    d');
  });
});

describe('comments between function arguments', () => {
  const EXPANDED = { dml: { collapseShortStatements: false } };

  it('keeps a block comment after a comma inline', () => {
    expect(formatSQL('SELECT COALESCE(b, /* in */ c) AS x FROM t', EXPANDED)).toContain('SELECT COALESCE(b, /* in */ c) AS x');
  });

  it('keeps a block comment after a literal argument inline', () => {
    expect(formatSQL('SELECT COALESCE(1 /* lit */, 2) AS x FROM t', EXPANDED)).toContain('SELECT COALESCE(1 /* lit */, 2) AS x');
  });

  it('expands the call for a line comment after an argument, keeping the comma', () => {
    const out = formatSQL('SELECT COALESCE(b -- after b\n, c) AS x FROM t', EXPANDED);
    expect(out).toContain('COALESCE(\n        b, -- after b\n        c\n    ) AS x');
  });

  it('expands the call for a line comment after a comma', () => {
    const out = formatSQL('SELECT COALESCE(b, -- after comma\n c) AS x FROM t', EXPANDED);
    expect(out).toContain('COALESCE(\n        b, -- after comma\n        c\n    ) AS x');
  });
});
