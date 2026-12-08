# sql-format

T-SQL formatter driven by RedGate-compatible JSON style configs.

## Build & Test

```bash
npm run build        # tsc → dist/
npm run test         # vitest run (754 tests)
npm run test:watch   # vitest watch mode
```

## Run

```bash
node dist/index.js --style style1.json input.sql
node dist/index.js input.sql                       # default config
cat input.sql | node dist/index.js --style s.json  # stdin
```

CLI flags: `--style/-s`, `--enclose-identifiers/-e`, `--enclose-datatypes/-d`, `--insert-semicolons/-c`, `--line-ending/-l`, `--in-place/-i`, `--tokens/-t` (debug), `--ast/-a` (debug)

## Versioning & Release

**A version bump must land in the change commit, before the PR is merged** — never as
a follow-up commit on `main`. Always bump with the script, never by hand-editing a
`package.json`:

```bash
npm run bump 0.1.11        # or: patch | minor | major
npm run check-versions     # verifies every file agrees
```

`npm run bump` updates all four version-bearing files at once:

| File | |
|------|--|
| `package.json` | formatter / CLI |
| `package-lock.json` | |
| `vscode-extension/package.json` | drives the `.vsix` filename and the extension's auto-update check |
| `vscode-extension/package-lock.json` | |

Add any new package to `VERSION_FILES` / `PACKAGE_DIRS` in `scripts/versions.mjs` so
the bump and the check keep covering the whole repo.

Guards (both run `scripts/check-versions.mjs`):

- **`.github/workflows/ci.yml`** — on every PR to `main`: versions agree, then build + tests.
- **`.github/workflows/release.yml`** — on a `v*` tag: the committed versions must equal
  the tag, the tag must be an ancestor of `main`, then it packages the VSIX and creates
  the GitHub release. It does *not* patch versions for you, so a missed bump fails the
  release instead of shipping a mislabelled VSIX.

Releasing, once the version-bumped PR is merged:

```bash
git checkout main && git pull
git tag -a v0.1.11 -m "v0.1.11" && git push origin v0.1.11
```

## Architecture

Three-stage pipeline: `SQL Text → Tokenizer → Token[] → Parser → AST (BatchNode) → Formatter → Formatted SQL`

### Source Files

| File | LOC | Purpose |
|------|-----|---------|
| `src/index.ts` | 226 | CLI entry point |
| `src/tokens.ts` | 46 | Token types/interfaces |
| `src/tokenizer.ts` | 375 | Lexer: SQL → Token[] |
| `src/parser.ts` | 2445 | Recursive descent parser: Token[] → AST |
| `src/ast.ts` | 422 | AST node type definitions |
| `src/formatter.ts` | 3598 | AST → formatted SQL string |
| `src/config.ts` | 379 | FormatConfig types, defaults, JSON loader |
| `src/casing.ts` | 155 | Keyword/function/datatype casing logic |

### Test Files

- `test/tokenizer.test.ts` — lexer tests
- `test/parser.test.ts` — parser tests
- `test/formatter.test.ts` — structural/integration formatter tests
- `test/helpers.ts` — shared `formatSQL()` helper with deep-merge config overrides
- `test/formatter/` — per-config-section tests:
  - `casing.test.ts`, `identifiers.test.ts`, `datatypes.test.ts`
  - `whitespace.test.ts`, `lists.test.ts`, `dml.test.ts`, `ddl.test.ts`
  - `control-flow.test.ts`, `variables.test.ts`, `case-expressions.test.ts`, `operators.test.ts`
  - `packing.test.ts` — fill-to-width list and AND/OR condition packing, comments in conditions, list clauses and function arguments

## Key Public Functions

- `tokenize(input): Token[]` — lexer
- `attachComments(tokens): Token[]` — strips whitespace, attaches comments to adjacent tokens
- `parse(tokens): BatchNode` — parser
- `format(ast, config): string` — formatter
- `loadConfig(filePath): FormatConfig` — loads JSON style config with defaults

## AST Node Types (src/ast.ts)

- **Root:** `BatchNode` (contains batches separated by GO)
- **DML:** `SelectNode`, `InsertNode`, `UpdateNode`, `DeleteNode`
- **DDL:** `CreateTableNode`, `AlterTableNode`, `DropTableNode`, `CreateProcedureNode`, `CreateViewNode`, `CreateFunctionNode`, `CreateTriggerNode`, `ColumnDefNode`, `ConstraintNode`
- **Query parts:** `CteNode`, `JoinNode`, `WhereNode`, `GroupByNode`, `OrderByNode`, `HavingNode`
- **Control flow:** `BeginEndNode`, `IfElseNode`, `CaseNode`, `DeclareNode`, `SetNode`, `PrintNode`, `ReturnNode`, `TransactionNode` (BEGIN/COMMIT/ROLLBACK/SAVE TRAN)
- **Expressions:** `ExpressionNode` (binary), `FunctionCallNode`, `InExpressionNode`, `BetweenNode`, `ExistsNode`
- **Containers:** `ParenGroupNode` (subqueries/parens with optional PIVOT/alias), `IdentifierNode`, `LiteralNode`, `RawTokenNode`

## FormatConfig Sections (src/config.ts)

`whitespace`, `lists`, `parentheses`, `casing`, `identifiers`, `dataTypes`, `dml`, `ddl`, `controlFlow`, `cte`, `variables`, `joinStatements`, `insertStatements`, `caseExpressions`, `operators`

Key settings for line wrapping:
- `whitespace.wrapLongLines` / `whitespace.wrapLinesLongerThan` — general expression wrapping
- `dml.collapseShortStatements` / `collapseStatementsShorterThan` — collapse short SELECTs to one line
- `dml.collapseShortSubqueries` / `collapseSubqueriesShorterThan` — collapse short subqueries
- `caseExpressions.collapseShortCaseExpressions` / `collapseCaseExpressionsShorterThan`
- `parentheses.collapseShortParenthesisContents` / `collapseParenthesesShorterThan`

## Formatter Key Methods (src/formatter.ts)

- `formatSelect()` — SELECT formatting with collapse check, column list, clause placement
- `formatSelectItem()` — individual column with alias alignment; uses `wrapExpression` in expanded mode
- `formatParenGroup()` — subquery detection & collapse/expand logic
- `formatCase()` — CASE expression collapse/expand
- `formatAlterTable()` — ALTER TABLE with action token reconstruction
- `wrapExpression()` — splits binary expressions at operator boundaries when line exceeds max
- `collapseSelect()` / `collapseJoin()` / `collapseCase()` — generate single-line versions

## Patterns

- **Recursive descent parser** with `peek()`, `isWord()`, `matchWords()` lookahead
- **Visitor-style formatter** with `formatX()` methods per node type
- **Indent tracking** via `this.indent` level (incremented/decremented around nested structures)
- **Collapse-then-expand pattern:** try single-line version, check length threshold, fall back to expanded multi-line
- Comments attached to tokens as `leadingComments`/`trailingComment`/`trailingComments`
- T-SQL dialect focused (SQL Server)

## Implementation Status

Config options: 60 implemented / 109 total. Legend: [x] = implemented + tested, [~] = implemented but not fully functional, [ ] = not yet implemented.

### whitespace (8 implemented / 10 total)
- [x] `tabBehavior` — onlySpaces / onlyTabs / tabsWherePossible
- [x] `numberOfSpacesInTab` — indent width
- [x] `lineEnding` — lf / crlf
- [x] `wrapLongLines` — enable line wrapping
- [x] `wrapLinesLongerThan` — max line length threshold
- [x] `whitespaceBeforeSemicolon` — none / spaceBefore / newLineBefore
- [x] `insertSemicolons` — insert / remove / asis
- [ ] `newLines.emptyLinesBetweenStatements`
- [x] `newLines.preserveExistingEmptyLinesBetweenStatements`
- [x] `newLines.preserveExistingEmptyLinesBetweenComments`
- [ ] `newLines.emptyLinesAfterBatchSeparator`
- [ ] `newLines.preserveExistingEmptyLinesAfterBatchSeparator`
- [ ] `newLines.preserveExistingEmptyLinesWithinStatements`

### lists (6 implemented / 10 total)
- [x] `placeFirstItemOnNewLine` — always / never / onlyIfSubsequentItems
- [x] `placeSubsequentItemsOnNewLines` — always / never / ifLongerThanWrapColumn (fills lines to the wrap column); SELECT columns, GROUP BY, ORDER BY, UPDATE SET
- [x] `alignSubsequentItemsWithFirstItem` — packed lists only
- [ ] `alignItemsAcrossClauses`
- [ ] `indentListItems`
- [ ] `alignItemsToTabStops`
- [x] `alignAliases`
- [x] `alignComments`
- [x] `commas.placeCommasBeforeItems`
- [ ] `commas.commaAlignment`
- [ ] `commas.addSpaceBeforeComma`
- [ ] `commas.addSpaceAfterComma`

### parentheses (0 implemented / 6 total)
- [ ] `parenthesisStyle`
- [ ] `indentParenthesesContents`
- [ ] `collapseShortParenthesisContents`
- [ ] `collapseParenthesesShorterThan`
- [ ] `addSpacesAroundParentheses`
- [ ] `addSpacesAroundParenthesesContents`

### casing (5 implemented / 5 total)
- [x] `reservedKeywords` — uppercase / lowercase / asis / camelCase
- [x] `builtInFunctions`
- [x] `builtInDataTypes`
- [x] `globalVariables`
- [x] `useObjectDefinitionCase`

### identifiers (3 implemented / 3 total)
- [x] `encloseIdentifiers` — asis / withBrackets / withoutBrackets
- [x] `encloseIdentifiersScope`
- [x] `alwaysBracketReservedWordIdentifiers`

### dataTypes (1 implemented / 1 total)
- [x] `encloseDataTypes` — asis / withBrackets / withoutBrackets

### dml (7 implemented / 12 total)
- [ ] `clauseAlignment`
- [ ] `clauseIndentation`
- [ ] `placeDistinctAndTopClausesOnNewLine`
- [ ] `addNewLineAfterDistinctAndTopClauses`
- [x] `collapseShortStatements`
- [x] `collapseStatementsShorterThan`
- [x] `collapseShortSubqueries`
- [x] `collapseSubqueriesShorterThan`
- [x] `listItems.placeFromTableOnNewLine` — never / ifLongerThanWrapColumn keep the table on the FROM line
- [x] `listItems.placeWhereConditionOnNewLine` — also applies to HAVING
- [x] `listItems.placeGroupByAndOrderByOnNewLine`
- [ ] `listItems.placeInsertTableOnNewLine`

### ddl (4 implemented / 10 total)
- [ ] `parenthesisStyle`
- [ ] `indentParenthesesContents`
- [x] `alignDataTypesAndConstraints`
- [ ] `placeConstraintsOnNewLines`
- [ ] `placeConstraintColumnsOnNewLines`
- [ ] `indentClauses`
- [x] `placeFirstProcedureParameterOnNewLine`
- [x] `collapseShortStatements`
- [x] `collapseStatementsShorterThan`

### controlFlow (2 implemented / 5 total)
- [ ] `placeBeginKeywordOnNewLine`
- [ ] `indentBeginEndKeywords`
- [ ] `indentContentsOfStatements`
- [x] `collapseShortStatements`
- [x] `collapseStatementsShorterThan`

### cte (5 implemented / 8 total)
- [x] `placeNameOnNewLine`
- [x] `indentName`
- [x] `placeColumnsOnNewLine`
- [ ] `columnAlignment`
- [x] `placeAsOnNewLine`
- [ ] `asAlignment`
- [ ] `parenthesisStyle`
- [x] `indentContents`

### variables (1 implemented / 4 total)
- [x] `alignDataTypesAndValues`
- [ ] `addSpaceBetweenDataTypeAndPrecision`
- [ ] `placeAssignedValueOnNewLineIfLongerThanMaxLineLength`
- [ ] `placeEqualsSignOnNewLine`

### joinStatements (1 implemented / 9 total)
- [ ] `join.placeOnNewLine`
- [ ] `join.keywordAlignment`
- [ ] `join.insertEmptyLineBetweenJoinClauses`
- [ ] `join.placeJoinTableOnNewLine`
- [ ] `join.indentJoinTable`
- [x] `on.placeOnNewLine` — false keeps ON on the join line when it fits
- [ ] `on.keywordAlignment`
- [ ] `on.placeConditionOnNewLine`
- [ ] `on.conditionAlignment`

### insertStatements (0 implemented / 6 total)
- [ ] `columnList.parenthesisStyle`
- [ ] `columnList.indentContents`
- [ ] `columnList.placeSubsequentColumnsOnNewLines`
- [ ] `values.parenthesisStyle`
- [ ] `values.indentContents`
- [ ] `values.placeSubsequentValuesOnNewLines`

### caseExpressions (4 implemented / 11 total)
- [ ] `placeExpressionOnNewLine`
- [ ] `placeFirstWhenOnNewLine`
- [ ] `whenAlignment`
- [x] `placeThenOnNewLine`
- [x] `thenAlignment`
- [ ] `placeElseOnNewLine`
- [ ] `alignElseToWhen`
- [ ] `placeEndOnNewLine`
- [ ] `endAlignment`
- [x] `collapseShortCaseExpressions`
- [x] `collapseCaseExpressionsShorterThan`

### operators (8 implemented / 13 total)
- [x] `comparison.align`
- [~] `comparison.addSpacesAroundComparisonOperators` — true works; false falls through to default (still adds spaces)
- [~] `comparison.addSpacesAroundArithmeticOperators` — true works; false falls through to default (still adds spaces)
- [x] `andOr.placeOnNewLine` — always / never / ifLongerThanWrapColumn (packs conditions; overrides comparison.align)
- [ ] `andOr.alignment`
- [ ] `andOr.placeBeforeCondition`
- [ ] `between.placeOnNewLine`
- [ ] `between.placeAndKeywordOnNewLine`
- [ ] `between.andAlignment`
- [x] `in.placeOpeningParenthesisOnNewLine`
- [x] `in.placeFirstValueOnNewLine`
- [x] `in.placeSubsequentValuesOnNewLines`
- [x] `in.addSpaceAroundInContents`
