import { Token, TokenType } from './tokens';
import { SqlNode, BatchNode, SelectNode, CreateProcedureNode, CreateViewNode, CreateFunctionNode, CreateTriggerNode, BeginEndNode, TryCatchNode, IfElseNode, SetNode, DeclareNode, PrintNode, ReturnNode, UseNode, ThrowNode, RaiserrorNode, CaseNode, ExpressionNode, FunctionCallNode, IdentifierNode, LiteralNode, RawTokenNode, WhereNode, GroupByNode, OrderByNode, HavingNode, JoinNode, InsertNode, UpdateNode, DeleteNode, CteNode, InExpressionNode, BetweenNode, ExistsNode, ParenGroupNode, CreateTableNode, ColumnDefNode, DropTableNode, AlterTableNode, ConstraintNode, PivotNode, DeclareCursorNode, SetCursorNode, OpenCursorNode, CloseCursorNode, FetchCursorNode, DeallocateCursorNode, TransactionNode } from './ast';
import { FormatConfig } from './config';
import { caseWord, categorizeWord, applyCase } from './casing';

export function format(ast: BatchNode, config: FormatConfig): string {
  const f = new Formatter(config);
  let result = f.formatBatch(ast);
  // Normalize all line endings to \n first (block comments may retain \r\n from input),
  // then convert to \r\n if configured for CRLF output.
  result = result.replace(/\r\n/g, '\n');
  if (config.whitespace.lineEnding === 'crlf') {
    result = result.replace(/\n/g, '\r\n');
  }
  return result;
}

class Formatter {
  private config: FormatConfig;
  private indent: number = 0;
  private tabStr: string;
  private emittedComments = new Set<Token>();

  /** Save the current emittedComments state for rollback if a collapse attempt fails. */
  private saveEmittedComments(): Set<Token> {
    return new Set(this.emittedComments);
  }

  /** Restore emittedComments to a previously saved state (rollback). */
  private restoreEmittedComments(saved: Set<Token>): void {
    this.emittedComments = saved;
  }

  constructor(config: FormatConfig) {
    this.config = config;
    this.tabStr = config.whitespace.tabBehavior === 'onlyTabs'
      ? '\t'
      : ' '.repeat(config.whitespace.numberOfSpacesInTab);
  }

  private indentStr(level?: number): string {
    const lvl = level ?? this.indent;
    return this.tabStr.repeat(lvl);
  }

  private kw(word: string): string {
    return caseWord(word, this.config.casing);
  }

  private kwToken(token: Token): string {
    return this.kw(token.value.toUpperCase());
  }

  private tokenValue(token: Token): string {
    return token.type === TokenType.Word ? caseWord(token.value, this.config.casing) : token.value;
  }

  private tokenComments(token: Token): { prefix: string; suffix: string } {
    let prefix = '';
    if (token.leadingComments) {
      for (const c of token.leadingComments) {
        if (!this.emittedComments.has(c)) {
          this.emittedComments.add(c);
          prefix += c.value + '\n' + this.indentStr();
        }
      }
    }
    let suffix = '';
    if (token.trailingComment && !this.emittedComments.has(token.trailingComment)) {
      this.emittedComments.add(token.trailingComment);
      suffix = ' ' + token.trailingComment.value;
    }
    return { prefix, suffix };
  }

  private tokenValueWithComments(token: Token): string {
    const { prefix, suffix } = this.tokenComments(token);
    return prefix + this.tokenValue(token) + suffix;
  }

  private kwTokenWithComments(token: Token): string {
    const { prefix, suffix } = this.tokenComments(token);
    return prefix + this.kwToken(token) + suffix;
  }

  private formatIdentifierPartWithComments(token: Token): string {
    const { prefix, suffix } = this.tokenComments(token);
    return prefix + this.formatIdentifierPart(token) + suffix;
  }

  /** Build the semicolon suffix string based on whitespaceBeforeSemicolon config. */
  private semicolonStr(): string {
    switch (this.config.whitespace.whitespaceBeforeSemicolon) {
      case 'spaceBefore': return ' ;';
      case 'newLineBefore': return '\n' + this.indentStr() + ';';
      default: return ';';
    }
  }

  /**
   * Append a semicolon to the end of a formatted statement string
   * if insertSemicolons === 'insert'. Handles multi-line strings by
   * appending to the last line.
   */
  private withSemicolon(formatted: string, node?: SqlNode): string {
    // If the semicolon was already emitted (e.g. for comment alignment), skip
    if (node && (node as any)._semicolonHandled) return formatted;
    const mode = this.config.whitespace.insertSemicolons;
    if (mode === 'insert') {
      return this.appendBeforeLineComment(formatted, this.semicolonStr());
    }
    if (mode === 'asis' && node && (node as any)._hasSemicolon) {
      return this.appendBeforeLineComment(formatted, this.semicolonStr());
    }
    return formatted;
  }

  /**
   * Find where a trailing `--` line comment starts on a single line of
   * formatted SQL, skipping string literals, quoted/bracketed identifiers and
   * block comments. Returns -1 when the line has no trailing line comment.
   */
  private lineCommentStart(line: string): number {
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === "'" || ch === '"' || ch === '[') {
        const close = ch === '[' ? ']' : ch;
        i++;
        while (i < line.length) {
          if (line[i] === close) {
            if (line[i + 1] === close) { i += 2; continue; } // doubled = escaped
            break;
          }
          i++;
        }
      } else if (ch === '/' && line[i + 1] === '*') {
        const end = line.indexOf('*/', i + 2);
        if (end === -1) return -1;
        i = end + 1;
      } else if (ch === '-' && line[i + 1] === '-') {
        return i;
      }
    }
    return -1;
  }

  /**
   * Append text (a semicolon, a closing parenthesis) to the end of formatted
   * SQL. If the last line ends in a `--` comment, the text goes before the
   * comment so it is not commented out.
   */
  private appendBeforeLineComment(formatted: string, suffix: string): string {
    if (suffix.startsWith('\n')) return formatted + suffix;
    const nl = formatted.lastIndexOf('\n');
    const lastLine = formatted.slice(nl + 1);
    const at = this.lineCommentStart(lastLine);
    if (at === -1) return formatted + suffix;
    const code = lastLine.slice(0, at).trimEnd();
    return formatted.slice(0, nl + 1) + code + suffix + ' ' + lastLine.slice(at);
  }

  private padToWidth(s: string, width: number): string {
    const padding = width - s.length;
    return padding > 0 ? s + ' '.repeat(padding) : s;
  }

  /**
   * Returns true if a node type is a "leaf statement" that should receive
   * a trailing semicolon (as opposed to compound/container statements).
   */
  private isLeafStatement(node: SqlNode): boolean {
    switch (node.type) {
      case 'select':
      case 'insert':
      case 'update':
      case 'delete':
      case 'set':
      case 'declare':
      case 'print':
      case 'return':
      case 'use':
      case 'throw':
      case 'raiserror':
      case 'rawToken':
      case 'dropTable':
      case 'createTable':
      case 'alterTable':
      case 'createView':
      case 'declareCursor':
      case 'setCursor':
      case 'openCursor':
      case 'closeCursor':
      case 'fetchCursor':
      case 'deallocateCursor':
      case 'transaction':
      case 'cte':
        return true;
      default:
        return false;
    }
  }

  /** Get the first token from an AST node (for extracting leading comments). */
  private getFirstToken(node: SqlNode): Token | undefined {
    switch (node.type) {
      case 'select': return node.selectToken;
      case 'insert': return node.insertToken;
      case 'update': return node.updateToken;
      case 'delete': return node.deleteToken;
      case 'set': return node.token;
      case 'declare': return node.token;
      case 'print': return node.token;
      case 'return': return node.token;
      case 'use': return node.token;
      case 'throw': return node.token;
      case 'raiserror': return node.token;
      case 'declareCursor': return node.token;
      case 'setCursor': return node.token;
      case 'openCursor': return node.token;
      case 'closeCursor': return node.token;
      case 'fetchCursor': return node.token;
      case 'deallocateCursor': return node.token;
      case 'transaction': return node.keywords[0];
      case 'beginEnd': return node.beginToken;
      case 'tryCatch': return node.tryBlock.beginToken;
      case 'ifElse': return node.ifToken;
      case 'cte': return node.withToken;
      case 'createProcedure': return node.keywords[0];
      case 'createView': return node.keywords[0];
      case 'createFunction': return node.keywords[0];
      case 'createTrigger': return node.keywords[0];
      case 'createTable': return node.keywords[0];
      case 'dropTable': return node.keywords[0];
      case 'alterTable': return node.keywords[0];
      case 'case': return node.caseToken;
      case 'identifier': {
        if (node.parts.length === 0 && (node as any)._expression) {
          return this.getFirstToken((node as any)._expression);
        }
        return node.parts[0];
      }
      case 'literal': return node.token;
      case 'rawToken': return node.token;
      case 'pivot': return node.pivotToken;
      case 'expression': return this.getFirstToken(node.left);
      case 'functionCall': return this.getFirstToken(node.name);
      default: return undefined;
    }
  }

  /** Get the last token from an AST node (for extracting trailing comments). */
  private getLastToken(node: SqlNode): Token | undefined {
    switch (node.type) {
      case 'select': {
        if (node.union) return this.getLastToken(node.union.select);
        if (node.orderBy) return this.getLastToken(node.orderBy.items[node.orderBy.items.length - 1].direction ? { type: 'rawToken', token: node.orderBy.items[node.orderBy.items.length - 1].direction! } as RawTokenNode : node.orderBy.items[node.orderBy.items.length - 1].expr);
        if (node.having) return this.getLastToken(node.having.condition);
        if (node.groupBy) return this.getLastToken(node.groupBy.items[node.groupBy.items.length - 1]);
        if (node.where) return this.getLastToken(node.where.condition);
        if (node.from) {
          const joins = node.from.joins;
          if (joins.length > 0) return this.getLastToken(joins[joins.length - 1]);
          return this.getLastToken(node.from.source);
        }
        if (node.columns.length > 0) return this.getLastToken(node.columns[node.columns.length - 1]);
        return node.selectToken;
      }
      case 'insert': {
        if (node.select) return this.getLastToken(node.select);
        return undefined; // VALUES rows are complex
      }
      case 'update': {
        if (node.where) return this.getLastToken(node.where.condition);
        const lastAssign = node.assignments[node.assignments.length - 1];
        if (lastAssign) return this.getLastToken(lastAssign.value);
        return undefined;
      }
      case 'delete': {
        if (node.where) return this.getLastToken(node.where.condition);
        return this.getLastToken(node.target);
      }
      case 'set': return this.getLastToken(node.value);
      case 'declare': {
        const lastVar = node.variables[node.variables.length - 1];
        if (lastVar.default) return this.getLastToken(lastVar.default);
        return this.getLastToken(lastVar.dataType);
      }
      case 'print': return this.getLastToken(node.expression);
      case 'return': return node.expression ? this.getLastToken(node.expression) : node.token;
      case 'use': return this.getLastToken(node.database);
      case 'createView': {
        if (node.checkOption?.length) return node.checkOption[node.checkOption.length - 1];
        return this.getLastToken(node.body);
      }
      case 'createTable': {
        if (node.onFilegroup?.length) return node.onFilegroup[node.onFilegroup.length - 1];
        return undefined;
      }
      case 'dropTable': return this.getLastToken(node.names[node.names.length - 1]);
      case 'transaction': {
        if (node.withTokens?.length) return node.withTokens[node.withTokens.length - 1];
        return node.name ?? node.keywords[node.keywords.length - 1];
      }
      case 'alterTable': {
        if (node.action.length > 0) return node.action[node.action.length - 1];
        return this.getLastToken(node.name);
      }
      case 'rawToken': {
        if (node.extraTokens?.length) return node.extraTokens[node.extraTokens.length - 1];
        return node.token;
      }
      case 'identifier': {
        if (node.alias) return node.alias.name;
        if (node.parts.length > 0) return node.parts[node.parts.length - 1];
        if ((node as any)._expression) return this.getLastToken((node as any)._expression);
        return undefined;
      }
      case 'literal': return node.token;
      case 'expression': return node.escape ? this.getLastToken(node.escape.value) : this.getLastToken(node.right);
      case 'functionCall': {
        if (node.alias) return node.alias.name;
        // An OVER / WITHIN GROUP clause follows the closing paren.
        if (node.overClause || node.withinGroup) return undefined;
        return node.closeParen; // kept only when it carries a trailing comment
      }
      case 'inExpression': return undefined; // closing paren
      case 'between': return this.getLastToken(node.high);
      case 'case': return node.endToken;
      case 'join': {
        if (node.on) return this.getLastToken(node.on.condition);
        return this.getLastToken(node.table);
      }
      case 'parenGroup': {
        if (node.alias) return node.alias.name;
        return undefined;
      }
      default: return undefined;
    }
  }

  /** Check if a node had a blank line before it in the original source. */
  private hasPrecedingBlankLine(node: SqlNode): boolean {
    const token = this.getFirstToken(node);
    return !!token?.precedingBlankLine;
  }

  /** Format leading comments for a node, using the current indentation. */
  private formatLeadingComments(node: SqlNode): string {
    // Comments from a parenthesized expression's open paren are stored
    // on the node itself since the paren token is not preserved in the AST.
    // For IdentifierNodes with _expression, check the expression too.
    const exprNode = (node as any)._expression || node;
    const parenComments: Token[] | undefined = (exprNode as any)._parenLeadingComments
      || (exprNode.type === 'parenGroup' ? (exprNode as ParenGroupNode).openParenComments : undefined);
    const token = this.getFirstToken(node);
    const allComments = [
      ...(parenComments || []),
      ...(token?.leadingComments || []),
    ];
    if (!allComments.length) return '';
    const indent = this.indentStr();
    const preserve = this.config.whitespace.newLines.preserveExistingEmptyLinesBetweenComments;
    const lines: string[] = [];
    for (const c of allComments) {
      if (this.emittedComments.has(c)) continue;
      this.emittedComments.add(c);
      if (preserve && c.precedingBlankLine && lines.length > 0) {
        lines.push('');
      }
      lines.push(indent + c.value);
    }
    if (!lines.length) return '';
    if (preserve && token?.blankLineAfterLeadingComments) {
      lines.push('');
    }
    return lines.join('\n') + '\n';
  }

  /** Format leading comments from a token directly, at a given indent level. */
  private formatTokenLeadingComments(token: Token, indentLevel?: number): string {
    if (!token?.leadingComments?.length) return '';
    const indent = this.indentStr(indentLevel);
    const preserve = this.config.whitespace.newLines.preserveExistingEmptyLinesBetweenComments;
    const lines: string[] = [];
    for (const c of token.leadingComments) {
      if (this.emittedComments.has(c)) continue;
      this.emittedComments.add(c);
      if (preserve && c.precedingBlankLine && lines.length > 0) {
        lines.push('');
      }
      lines.push(indent + c.value);
    }
    if (!lines.length) return '';
    if (preserve && token.blankLineAfterLeadingComments) {
      lines.push('');
    }
    return lines.join('\n') + '\n';
  }

  /** Format comments that appeared before a closing parenthesis. */
  private formatCloseComments(comments: Token[] | undefined, indentLevel: number): string {
    if (!comments?.length) return '';
    const indent = this.indentStr(indentLevel + 1);
    return '\n' + comments.map(c => { this.emittedComments.add(c); return indent + c.value; }).join('\n');
  }

  /** Get the trailing inline comment from the last token of a node (if any). */
  private getTrailingComment(node: SqlNode): string {
    const token = this.getLastToken(node);
    if (token?.trailingComment && !this.emittedComments.has(token.trailingComment)) {
      this.emittedComments.add(token.trailingComment);
      return ' ' + token.trailingComment.value;
    }
    return '';
  }

  /** Get the trailing comment from the comma that preceded this list item's first token. */
  private getCommaComment(node: SqlNode): string {
    const token = this.getFirstToken(node);
    if (token?._commaComment && !this.emittedComments.has(token._commaComment)) {
      this.emittedComments.add(token._commaComment);
      return ' ' + token._commaComment.value;
    }
    return '';
  }

  /** Get the trailing comment from the comma that preceded this token. */
  private getTokenCommaComment(token: Token): string {
    if (token?._commaComment && !this.emittedComments.has(token._commaComment)) {
      this.emittedComments.add(token._commaComment);
      return ' ' + token._commaComment.value;
    }
    return '';
  }

  /**
   * Format a statement and append a semicolon if it's a leaf statement
   * and insertSemicolons is 'insert'.
   */
  private formatStatement(node: SqlNode): string {
    const comments = this.formatLeadingComments(node);
    const formatted = this.formatNode(node);
    const trailing = this.getTrailingComment(node);
    // Emit trailing comment from the semicolon (same line as last token)
    let semiComment = '';
    const semiTrailing = (node as any)._semicolonTrailingComment as Token | undefined;
    if (semiTrailing && !this.emittedComments.has(semiTrailing)) {
      this.emittedComments.add(semiTrailing);
      semiComment = ' ' + semiTrailing.value;
    }
    if (this.isLeafStatement(node)) {
      return comments + this.withSemicolon(formatted, node) + trailing + semiComment;
    }
    return comments + formatted + trailing + semiComment;
  }

  // --- Batch ---

  formatBatch(node: BatchNode): string {
    const preserve = this.config.whitespace.newLines.preserveExistingEmptyLinesBetweenStatements;
    const parts: string[] = [];
    for (const batch of node.batches) {
      const stmtLines: string[] = [];
      for (let i = 0; i < batch.statements.length; i++) {
        const s = batch.statements[i];
        const formatted = this.formatStatement(s);
        if (formatted.length === 0) continue;
        if (preserve && stmtLines.length > 0 && this.hasPrecedingBlankLine(s)) {
          stmtLines.push('');
        }
        stmtLines.push(formatted);
      }
      parts.push(stmtLines.join('\n'));
      if (batch.separator) {
        parts.push(this.kw('GO'));
      }
    }
    // Output any trailing comments at the end of the file
    if (node.trailingComments?.length) {
      for (const c of node.trailingComments) {
        this.emittedComments.add(c);
        parts.push(c.value);
      }
    }
    return parts.join('\n') + '\n';
  }

  // --- Node dispatch ---

  formatNode(node: SqlNode, indent?: number): string {
    if (indent !== undefined) {
      const prev = this.indent;
      this.indent = indent;
      const result = this.formatNodeInner(node);
      this.indent = prev;
      return result;
    }
    return this.formatNodeInner(node);
  }

  private formatNodeInner(node: SqlNode): string {
    switch (node.type) {
      case 'batch': return this.formatBatch(node);
      case 'createProcedure': return this.formatCreateProcedure(node);
      case 'createView': return this.formatCreateView(node);
      case 'createFunction': return this.formatCreateFunction(node);
      case 'createTrigger': return this.formatCreateTrigger(node);
      case 'createTable': return this.formatCreateTable(node);
      case 'dropTable': return this.formatDropTable(node);
      case 'alterTable': return this.formatAlterTable(node);
      case 'select': return this.formatSelect(node);
      case 'insert': return this.formatInsert(node);
      case 'update': return this.formatUpdate(node);
      case 'delete': return this.formatDelete(node);
      case 'cte': return this.formatCTE(node);
      case 'beginEnd': return this.formatBeginEnd(node);
      case 'tryCatch': return this.formatTryCatch(node);
      case 'ifElse': return this.formatIfElse(node);
      case 'declare': return this.formatDeclare(node);
      case 'set': return this.formatSet(node);
      case 'print': return this.formatPrint(node);
      case 'return': return this.formatReturn(node);
      case 'use': return this.formatUse(node);
      case 'throw': return this.formatThrow(node);
      case 'raiserror': return this.formatRaiserror(node);
      case 'declareCursor': return this.formatDeclareCursor(node);
      case 'setCursor': return this.formatSetCursor(node);
      case 'openCursor': return this.formatOpenCursor(node);
      case 'closeCursor': return this.formatCloseCursor(node);
      case 'fetchCursor': return this.formatFetchCursor(node);
      case 'deallocateCursor': return this.formatDeallocateCursor(node);
      case 'transaction': return this.formatTransaction(node);
      case 'case': return this.formatCase(node);
      case 'expression': return this.formatExpression(node);
      case 'functionCall': return this.formatFunctionCall(node);
      case 'identifier': return this.formatIdentifier(node);
      case 'literal': return this.formatLiteral(node);
      case 'inExpression': return this.formatInExpression(node);
      case 'between': return this.formatBetween(node);
      case 'exists': return this.formatExists(node);
      case 'pivot': return this.formatPivot(node);
      case 'parenGroup': return this.formatParenGroup(node);
      case 'where': return this.formatWhere(node);
      case 'groupBy': return this.formatGroupBy(node);
      case 'orderBy': return this.formatOrderBy(node);
      case 'having': return this.formatHaving(node);
      case 'join': return this.formatJoin(node);
      case 'rawToken': return this.formatRawToken(node);
      case 'columnDef': return this.formatColumnDef(node);
      case 'constraint': return this.formatConstraint(node);
      default: return '';
    }
  }

  // --- CREATE PROCEDURE ---

  private formatCreateProcedure(node: CreateProcedureNode): string {
    const parts: string[] = [];
    const kwStr = node.keywords.map(t => this.kw(t.value)).join(' ');
    const nameStr = this.formatNode(node.name);

    // Parameters
    if (node.parameters.length === 0) {
      parts.push(`${kwStr} ${nameStr}`);
    } else {
      let nameWidth = 0;
      if (this.config.ddl.alignDataTypesAndConstraints && node.parameters.length > 1) {
        nameWidth = Math.max(...node.parameters.map(p => p.name.value.length));
      }
      const paramLines = node.parameters.map(p => this.formatProcParam(p, nameWidth));

      // Check if first param should go on new line
      const placeFirst = this.config.ddl.placeFirstProcedureParameterOnNewLine;
      if (placeFirst === 'always' || (placeFirst === 'ifSeveralItems' && node.parameters.length > 1)) {
        parts.push(`${kwStr} ${nameStr}`);
        parts.push('(');
        const indent = this.indentStr(1);
        parts.push(paramLines.map(p => indent + p).join(',\n'));
        parts.push(')');
      } else {
        // All on one line
        parts.push(`${kwStr} ${nameStr} (${paramLines.join(', ')})`);
      }
    }

    parts.push(this.kw('AS'));

    // Body
    parts.push(this.formatNode(node.body));

    return parts.join('\n');
  }

  /** Space-joined token list (keywords cased, commas attached). */
  private formatTokenList(tokens: Token[]): string {
    let s = '';
    tokens.forEach((t, i) => {
      const isKeyword = t.type === TokenType.Word && !t.value.startsWith('@');
      const value = isKeyword ? this.kwToken(t) : this.tokenValue(t);
      if (t.type === TokenType.Comma) s += ',';
      else s += (i === 0 ? '' : ' ') + value;
      // Only the last token's trailing comment can sit on this line safely
      if (i === tokens.length - 1) s += this.tokenComments(t).suffix;
    });
    return s;
  }

  /** Header keywords (CREATE OR ALTER VIEW ...), cased. */
  private headerKeywords(tokens: Token[]): string {
    return tokens.map(t => this.kwToken(t)).join(' ');
  }

  // --- CREATE VIEW ---

  private formatCreateView(node: CreateViewNode): string {
    const kwStr = this.headerKeywords(node.keywords);
    let header = `${kwStr} ${this.formatNode(node.name)}`;
    if (node.columns?.length) {
      header += ` (${node.columns.map(t => this.formatIdentifierPartWithComments(t)).join(', ')})`;
    }
    const parts = [header];
    if (node.options?.length) parts.push(this.formatTokenList(node.options));
    parts.push(this.kwTokenWithComments(node.asToken));
    parts.push(this.formatNode(node.body));
    if (node.checkOption?.length) parts.push(this.formatTokenList(node.checkOption));
    return parts.join('\n');
  }

  // --- CREATE FUNCTION ---

  private formatCreateFunction(node: CreateFunctionNode): string {
    const kwStr = this.headerKeywords(node.keywords);
    const nameStr = this.formatNode(node.name);
    const parts: string[] = [];

    if (node.parameters.length === 0) {
      parts.push(`${kwStr} ${nameStr}()`);
    } else {
      let nameWidth = 0;
      if (this.config.ddl.alignDataTypesAndConstraints && node.parameters.length > 1) {
        nameWidth = Math.max(...node.parameters.map(p => p.name.value.length));
      }
      const paramLines = node.parameters.map(p => this.formatProcParam(p, nameWidth));
      const placeFirst = this.config.ddl.placeFirstProcedureParameterOnNewLine;
      if (placeFirst === 'always' || (placeFirst === 'ifSeveralItems' && node.parameters.length > 1)) {
        parts.push(`${kwStr} ${nameStr}`);
        parts.push('(');
        const indent = this.indentStr(1);
        parts.push(paramLines.map(p => indent + p).join(',\n'));
        parts.push(')');
      } else {
        parts.push(`${kwStr} ${nameStr} (${paramLines.join(', ')})`);
      }
    }

    // RETURNS clause
    const returns = this.kw('RETURNS');
    if (node.returnVariable) {
      parts.push(`${returns} ${node.returnVariable.value} ${this.kw('TABLE')}`);
      parts.push('(');
      parts.push(...this.formatTableColumnLines(node.returnTable?.columns ?? [], node.returnTable?.closeParen));
      parts.push(')');
    } else if (node.returnType.type === 'rawToken') {
      parts.push(`${returns} ${this.kw(node.returnType.token.value.toUpperCase())}`);
    } else {
      parts.push(`${returns} ${this.formatDataType(node.returnType)}`);
    }

    if (node.options?.length) parts.push(this.formatTokenList(node.options));
    if (node.asToken) parts.push(this.kwTokenWithComments(node.asToken));

    if (node.body.type === 'return' && node.body.expression &&
        (node.body.expression.type === 'select' || node.body.expression.type === 'cte')) {
      // Inline TVF written as RETURN SELECT ... — put the query under RETURN
      parts.push(this.kwTokenWithComments(node.body.token));
      parts.push(this.formatNode(node.body.expression));
    } else {
      parts.push(this.formatNode(node.body));
    }
    return parts.join('\n');
  }

  // --- CREATE TRIGGER ---

  private formatCreateTrigger(node: CreateTriggerNode): string {
    const kwStr = this.headerKeywords(node.keywords);
    const parts = [`${kwStr} ${this.formatNode(node.name)}`];
    parts.push(`${this.kw('ON')} ${this.formatNode(node.target)}`);
    for (const clause of node.clauses) parts.push(this.formatTokenList(clause));
    parts.push(this.kwTokenWithComments(node.asToken));
    parts.push(this.formatNode(node.body));
    return parts.join('\n');
  }

  private formatProcParam(param: { name: Token; dataType: SqlNode; default?: SqlNode; output?: Token }, nameWidth: number = 0): string {
    const name = nameWidth > 0 ? this.padToWidth(param.name.value, nameWidth) : param.name.value;
    let s = `${name} ${this.formatDataType(param.dataType)}`;
    if (param.default) {
      s += ` = ${this.formatNode(param.default)}`;
    }
    if (param.output) {
      s += ` ${this.kw(param.output.value)}`;
    }
    return s;
  }

  // --- CREATE TABLE ---

  private formatCreateTable(node: CreateTableNode): string {
    const baseIndent = this.indentStr();
    const kw = node.keywords.map(t => this.kw(t.value)).join(' ');
    const name = this.formatNode(node.name);

    // Try collapse (skip if any node has comments that would be lost)
    if (this.config.ddl.collapseShortStatements && !this.nodeHasComments(node)) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseCreateTable(node, kw, name);
      if (collapsed.length <= this.config.ddl.collapseStatementsShorterThan) {
        return baseIndent + collapsed;
      }
      this.restoreEmittedComments(saved);
    }

    const parts: string[] = [`${baseIndent}${kw} ${name}`];
    parts.push(baseIndent + '(');
    parts.push(...this.formatTableColumnLines(node.columns, node.closeParen));
    parts.push(baseIndent + ')');
    if (node.onFilegroup && node.onFilegroup.length > 0) {
      parts.push(baseIndent + node.onFilegroup.map(t => this.kw(t.value)).join(' '));
    }
    return parts.join('\n');
  }

  /** Column/constraint lines of a table definition, indented one level (no parens). */
  private formatTableColumnLines(columns: (ColumnDefNode | ConstraintNode)[], closeParen?: Token): string[] {
    const parts: string[] = [];
    const colIndent = this.indentStr(this.indent + 1);
    let nameWidth = 0;
    if (this.config.ddl.alignDataTypesAndConstraints && columns.length > 1) {
      const saved = this.saveEmittedComments();
      nameWidth = Math.max(...columns.map(c => {
        if (c.type === 'columnDef') {
          return this.formatIdentifierPart((c as ColumnDefNode).name).length;
        }
        return 0;
      }));
      this.restoreEmittedComments(saved);
    }
    const colStrs = columns.map(c => {
      const token = c.type === 'columnDef' ? (c as ColumnDefNode).name : (c as ConstraintNode).tokens[0];
      const comments = this.formatTokenLeadingComments(token, this.indent + 1);
      const commaComment = this.getTokenCommaComment(token);
      const line = c.type === 'constraint'
        ? colIndent + this.formatConstraint(c as ConstraintNode)
        : colIndent + this.formatColumnDef(c as ColumnDefNode, nameWidth);
      return { str: comments ? comments.trimEnd() + '\n' + line : line, commaComment };
    });
    // commaComment[i] is the trailing comment from the comma BEFORE item i,
    // so it should appear after the comma on the previous line
    const colLines: string[] = [];
    for (let i = 0; i < colStrs.length; i++) {
      const suffix = i < colStrs.length - 1
        ? ',' + (colStrs[i + 1].commaComment || '')
        : '';
      colLines.push(colStrs[i].str + suffix);
    }
    parts.push(colLines.join('\n'));
    // Emit any comments on the close paren (e.g., commented-out columns at end)
    if (closeParen) {
      const closeComments = this.formatTokenLeadingComments(closeParen, this.indent + 1);
      if (closeComments) {
        parts.push(closeComments.trimEnd());
      }
    }
    return parts;
  }

  private collapseCreateTable(node: CreateTableNode, kw: string, name: string): string {
    const cols = node.columns.map(c => {
      if (c.type === 'constraint') return this.formatConstraint(c as ConstraintNode);
      return this.formatColumnDef(c as ColumnDefNode);
    });
    let s = `${kw} ${name} (${cols.join(', ')})`;
    if (node.onFilegroup && node.onFilegroup.length > 0) {
      s += ' ' + node.onFilegroup.map(t => this.kw(t.value)).join(' ');
    }
    return s;
  }

  private formatColumnDef(node: ColumnDefNode, nameWidth: number = 0): string {
    const colName = this.formatIdentifierPartWithComments(node.name);
    const name = nameWidth > 0 ? this.padToWidth(colName, nameWidth) : colName;
    let s = `${name} ${this.formatDataType(node.dataType)}`;
    for (const c of node.constraints) {
      s += ' ' + this.formatNode(c);
    }
    return s;
  }

  // --- DROP TABLE ---

  private formatDropTable(node: DropTableNode): string {
    const indent = this.indentStr();
    const kw = node.keywords.map(t => this.kw(t.value)).join(' ');
    const names = node.names.map(n => this.formatNode(n)).join(', ');
    return `${indent}${kw} ${names}`;
  }

  // --- ALTER TABLE ---

  private formatAlterTable(node: AlterTableNode): string {
    const indent = this.indentStr();
    const kw = node.keywords.map(t => this.kw(t.value)).join(' ');
    const name = this.formatNode(node.name);

    // Format action tokens with proper spacing
    const parts: string[] = [];
    for (let i = 0; i < node.action.length; i++) {
      const t = node.action[i];
      if (t.type === TokenType.LeftParen) {
        // Remove trailing space before '(' if preceded by a keyword
        if (parts.length > 0 && parts[parts.length - 1] === ' ') {
          parts.pop();
        }
        parts.push('(');
      } else if (t.type === TokenType.RightParen) {
        parts.push(')');
      } else if (t.type === TokenType.Comma) {
        parts.push(', ');
      } else if (t.type === TokenType.Dot) {
        parts.push('.');
      } else if (t.type === TokenType.Equals) {
        parts.push(' = ');
      } else {
        if (parts.length > 0 && !parts[parts.length - 1].endsWith('(') && !parts[parts.length - 1].endsWith('.')) {
          parts.push(' ');
        }
        parts.push(this.tokenValueWithComments(t));
      }
    }
    const actionStr = parts.join('');
    return `${indent}${kw} ${name} ${actionStr}`.trimEnd();
  }

  // --- CONSTRAINT ---

  private formatConstraint(node: ConstraintNode): string {
    const parts: string[] = [];
    for (let i = 0; i < node.tokens.length; i++) {
      const t = node.tokens[i];
      if (t.type === TokenType.LeftParen) {
        // Remove trailing space before '(' and attach directly
        parts.push('(');
      } else if (t.type === TokenType.RightParen) {
        parts.push(')');
      } else if (t.type === TokenType.Comma) {
        parts.push(',');
      } else if (t.type === TokenType.Dot) {
        parts.push('.');
      } else if (t.type === TokenType.Word || t.type === TokenType.QuotedIdentifier) {
        // Collation names after COLLATE should never be bracketed
        const prevToken = i > 0 ? node.tokens[i - 1] : undefined;
        const afterCollate = prevToken?.type === TokenType.Word && prevToken.value.toUpperCase() === 'COLLATE';
        if (afterCollate) {
          parts.push(this.tokenValueWithComments(t));
        } else {
          const category = t.type === TokenType.QuotedIdentifier ? 'identifier' : categorizeWord(t.value);
          if (category === 'identifier') {
            parts.push(this.formatIdentifierPartWithComments(t));
          } else {
            parts.push(this.kwTokenWithComments(t));
          }
        }
      } else {
        parts.push(this.tokenValueWithComments(t));
      }
    }
    // Join with spaces but collapse around commas, dots and closing parens
    let result = '';
    let afterDot = false;
    for (const part of parts) {
      if (part === ')') {
        result = result.trimEnd();
        result += ')';
      } else if (part === ',') {
        result = result.trimEnd();
        result += ', ';
      } else if (part === '.') {
        // Qualified name (schema.table): no space on either side of the dot
        result = result.trimEnd();
        result += '.';
        afterDot = true;
        continue;
      } else {
        if (result.length > 0 && !afterDot && !result.endsWith(' ') && !result.endsWith('(')) {
          result += ' ';
        }
        result += part;
      }
      afterDot = false;
    }
    return result.trimEnd();
  }

  // --- Raw Token (EXEC, fallback statements) ---

  private formatRawToken(node: RawTokenNode): string {
    let s = this.tokenValueWithComments(node.token);
    if (node.extraTokens) {
      for (let i = 0; i < node.extraTokens.length; i++) {
        const t = node.extraTokens[i];
        // Preserve dots without spaces (qualified names)
        if (t.type === TokenType.Dot) {
          s += '.';
        } else if (s.endsWith('.')) {
          // Token after a dot is an identifier part
          s += this.formatIdentifierPartWithComments(t);
        } else if (t.type === TokenType.Comma) {
          s += ',';
        } else if (t.type === TokenType.Equals) {
          s += ' =';
        } else if (t.type === TokenType.LeftParen) {
          s += ' (';
        } else if (t.type === TokenType.RightParen) {
          s += ')';
        } else if ((t.type === TokenType.Word && !t.value.startsWith('@') || t.type === TokenType.QuotedIdentifier) &&
                   i + 1 < node.extraTokens.length && node.extraTokens[i + 1].type === TokenType.Dot) {
          // Token before a dot is an identifier part (e.g. schema name)
          s += ' ' + this.formatIdentifierPartWithComments(t);
        } else {
          s += ' ' + this.tokenValueWithComments(t);
        }
      }
      return this.indentStr() + s;
    }
    return s;
  }

  // --- SELECT ---

  private formatSelect(node: SelectNode): string {
    const lines: string[] = [];
    const baseIndent = this.indent;
    const indent = this.indentStr(baseIndent);
    const clauseIndent = this.indentStr(baseIndent + 1);

    // Try collapse (skip if any clause tokens have leading comments)
    if (this.config.dml.collapseShortStatements && !this.nodeHasComments(node)) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseSelect(node);
      if (collapsed.length <= this.config.dml.collapseStatementsShorterThan) {
        return indent + collapsed;
      }
      this.restoreEmittedComments(saved);
    }

    // SELECT keyword
    let selectLine = indent + this.kw('SELECT');
    if (node.distinct) selectLine += ' ' + this.kw('DISTINCT');
    if (node.top) {
      selectLine += ' ' + this.kw('TOP') + ' (' + this.formatNode(node.top.value) + ')';
    }
    // A comment after SELECT ends the SELECT line, so the first column
    // must start on the next line.
    const selectComment = node.selectToken.trailingComment;
    const selectHasComment = !!selectComment && !this.emittedComments.has(selectComment);
    if (selectHasComment) {
      this.emittedComments.add(selectComment!);
      selectLine += ' ' + selectComment!.value;
    }

    // Column list
    const firstOnNewLine = this.config.lists.placeFirstItemOnNewLine;

    // Compute alias alignment width if configured.
    // For multi-line expressions (e.g. wrapped CONCAT), only the last line
    // matters, but its width already includes baked-in indentation.  We
    // normalise every width to "characters after the clause indent" so
    // single-line and multi-line items are compared on equal footing.
    // Packed column lists fill each line up to the wrap column instead of
    // placing one column per line. Comments and leading commas need the
    // one-per-line layout, so they fall back to it.
    const listPackMode = this.packMode(this.config.lists.placeSubsequentItemsOnNewLines);
    // Comments around a column move to the end of its line; a comment
    // inside a column's expression can't be moved, so that list falls back.
    const packColumns = listPackMode !== 'always' &&
      !this.config.lists.commas.placeCommasBeforeItems &&
      !node.columns.some(c => this.hasInnerComments(c, true) || (c as any)._expression?._parenLeadingComments?.length);
    const packedComments = packColumns ? this.takeListItemComments(node.columns) : undefined;

    let aliasAlignWidth: number | undefined;
    if (this.config.lists.alignAliases && !packColumns) {
      // Width measurement formats expressions purely to size them; it must not
      // consume comments (e.g. leading comments on a column), or the real
      // render below would skip them as already-emitted and drop them.
      const savedComments = this.saveEmittedComments();
      let maxExprWidth = 0;
      const clauseIndentLen = this.indentStr(baseIndent + 1).length;
      const indentLevel = baseIndent + 1;
      const savedIndent = this.indent;
      this.indent = indentLevel;
      for (const c of node.columns) {
        const aliased = c as any;
        if (aliased.alias) {
          let exprStr = aliased._expression
            ? this.wrapExpression(aliased._expression, indentLevel)
            : aliased.parts ? aliased.parts.map((p: Token) => this.formatIdentifierPart(p)).join('.') : '';
          if (aliased._expression?._parenthesized) {
            exprStr = '(' + exprStr + ')';
          }
          // If the expression + alias would overflow, re-format with CASE
          // collapsing disabled so the width reflects the expanded form.
          if (aliased._expression && !exprStr.includes('\n') && this.config.whitespace.wrapLongLines) {
            const aliasExtra = aliased.alias.asToken
              ? 1 + 2 + 1 + aliased.alias.name.value.length  // ' AS [name]'
              : 1 + aliased.alias.name.value.length;          // ' [name]'
            const lineLen = exprStr.length + aliasExtra + indentLevel * this.tabStr.length;
            if (lineLen > this.config.whitespace.wrapLinesLongerThan) {
              const savedCaseCollapse = this.config.caseExpressions.collapseShortCaseExpressions;
              (this.config.caseExpressions as any).collapseShortCaseExpressions = false;
              exprStr = this.wrapExpression(aliased._expression, indentLevel);
              if (aliased._expression._parenthesized) {
                exprStr = '(' + exprStr + ')';
              }
              (this.config.caseExpressions as any).collapseShortCaseExpressions = savedCaseCollapse;
            }
          }
          let effectiveWidth: number;
          if (exprStr.includes('\n')) {
            // Last line already contains indentation — subtract it
            const lastLine = exprStr.slice(exprStr.lastIndexOf('\n') + 1);
            effectiveWidth = lastLine.length - clauseIndentLen;
          } else {
            effectiveWidth = exprStr.length;
          }
          if (effectiveWidth > maxExprWidth) maxExprWidth = effectiveWidth;
        }
      }
      this.indent = savedIndent;
      this.restoreEmittedComments(savedComments);
      if (maxExprWidth > 0) aliasAlignWidth = maxExprWidth;
    }

    this.indent = baseIndent + 1;
    const cols = node.columns.map(c => this.formatSelectItem(c, aliasAlignWidth, true));
    // Trailing comment on each column's last token. Identifiers print theirs
    // (stripped below so the alignment system can place it); literals and
    // function calls don't, so claim those here rather than lose them.
    const trailingCommentTokens: (Token | undefined)[] = node.columns.map(c => {
      const token = this.getLastToken(c);
      if (!token?.trailingComment) return undefined;
      this.emittedComments.add(token.trailingComment);
      return token.trailingComment;
    });
    // Strip trailing comments emitted by *WithComments helpers so alignment system can place them
    const colsClean = cols.map((s, i) => {
      const tc = trailingCommentTokens[i];
      if (tc && s.endsWith(' ' + tc.value)) {
        return s.slice(0, -(tc.value.length + 1));
      }
      return s;
    });
    // Collect leading comments for each column (e.g. commented-out columns)
    const colComments = node.columns.map(c => this.formatLeadingComments(c));
    // Collect raw comma comment tokens (trailing comment on the comma before each item)
    const commaCommentTokens: (Token | undefined)[] = node.columns.map(c => {
      const token = this.getFirstToken(c);
      if (token?._commaComment && !this.emittedComments.has(token._commaComment)) {
        return token._commaComment;
      }
      return undefined;
    });

    this.indent = baseIndent;

    const leadingCommas = this.config.lists.commas.placeCommasBeforeItems;

    // The semicolon (and its trailing comment) only attach to the column list
    // when the column list is the last thing in the statement. If any
    // subsequent clause follows (FROM/INTO/WHERE/GROUP BY/HAVING/ORDER BY/UNION),
    // the semicolon belongs at the end of the statement and formatStatement
    // handles its trailing comment instead.
    const columnsAreLastClause = !(
      node.into || node.from || node.where || node.groupBy ||
      node.having || node.orderBy || node.union
    );

    // Build per-column inline comment: for item i, the comment to show after
    // its comma comes from commaCommentTokens[i+1]; for the last item, use trailingCommentTokens
    // or the semicolon trailing comment (propagated from INSERT/parent statement)
    const semiTrailingComment = columnsAreLastClause
      ? ((node as any)._semicolonTrailingComment as Token | undefined)
      : undefined;
    // A non-last column can carry two: one before its comma (a -- x NEWLINE , b)
    // and one after it (a, -- x).
    const inlineComments: Token[][] = node.columns.map((_, i) => {
      const found = i < node.columns.length - 1
        ? [trailingCommentTokens[i], commaCommentTokens[i + 1]]
        : [trailingCommentTokens[i] || semiTrailingComment];
      return found.filter((t): t is Token => !!t);
    });
    const commentText = (tokens: Token[]) => tokens.map(t => t.value).join(' ');

    // Check if a semicolon will be appended to the last line
    const lastHasSemicolon = semiTrailingComment ? true : (columnsAreLastClause && (node as any)._hasSemicolon) ? true : false;
    // Whether we need to handle the semicolon ourselves (so it appears before any trailing comment)
    const lastComment = semiTrailingComment || trailingCommentTokens[node.columns.length - 1];
    const handleSemicolonInSelect = lastHasSemicolon && !!lastComment;

    // Compute comment alignment width
    let commentAlignWidth = 0;
    if (this.config.lists.alignComments) {
      for (let i = 0; i < colsClean.length; i++) {
        if (!inlineComments[i].length) continue;
        const comma = (!leadingCommas && i < colsClean.length - 1) ? ',' : '';
        // For the last item, include semicolon in content width if applicable
        const semi = (i === colsClean.length - 1 && lastHasSemicolon) ? ';' : '';
        const contentLen = colsClean[i].length + comma.length + semi.length;
        if (contentLen > commentAlignWidth) commentAlignWidth = contentLen;
      }
    }

    // Helper: format a column line with aligned comment
    const colWithComment = (colStr: string, suffix: string, commentTokens: Token[]): string => {
      let line = colStr + suffix;
      if (commentTokens.length) {
        for (const t of commentTokens) this.emittedComments.add(t);
        if (this.config.lists.alignComments && commentAlignWidth > 0) {
          const contentLen = colStr.length + suffix.length;
          const pad = commentAlignWidth - contentLen;
          if (pad > 0) line += ' '.repeat(pad);
        }
        line += ' ' + commentText(commentTokens);
      }
      return line;
    };

    // Helper: compute suffix for column i (comma and/or semicolon)
    const colSuffix = (i: number): string => {
      let s = '';
      if (!leadingCommas && i < colsClean.length - 1) s += ',';
      if (i === colsClean.length - 1 && handleSemicolonInSelect) s += this.semicolonStr();
      return s;
    };

    const firstOnOwnLine = selectHasComment || firstOnNewLine === 'always' ||
      (firstOnNewLine === 'onlyIfSubsequentItems' && colsClean.length > 1);
    if (packColumns) {
      const items = colsClean.map((c, i) => {
        const inline = packedComments!.inline[i];
        return (inline.length ? c + ' ' + inline.join(' ') : c) + colSuffix(i);
      });
      let head: string;
      let contIndent = clauseIndent;
      if (firstOnOwnLine) {
        lines.push(selectLine);
        head = clauseIndent;
      } else {
        head = selectLine;
        if (this.config.lists.alignSubsequentItemsWithFirstItem) contIndent = ' '.repeat(selectLine.length + 1);
      }
      lines.push(...this.packItems(head, items, contIndent, listPackMode, packedComments!.endOfLine));
    } else if (firstOnOwnLine) {
      lines.push(selectLine);
      for (let i = 0; i < colsClean.length; i++) {
        if (colComments[i]) lines.push(colComments[i].replace(/\n$/, ''));
        if (leadingCommas && i > 0) {
          lines.push(clauseIndent.slice(0, -1) + ',' + colWithComment(colsClean[i], colSuffix(i), inlineComments[i]));
        } else {
          lines.push(clauseIndent + colWithComment(colsClean[i], colSuffix(i), inlineComments[i]));
        }
      }
    } else {
      // First item on same line as SELECT
      if (colsClean.length === 1) {
        if (colComments[0]) {
          // Comment between SELECT and single column — expand to separate lines
          lines.push(selectLine);
          lines.push(colComments[0].replace(/\n$/, ''));
          lines.push(clauseIndent + colWithComment(colsClean[0], colSuffix(0), inlineComments[0]));
        } else {
          lines.push(selectLine + ' ' + colWithComment(colsClean[0], colSuffix(0), inlineComments[0]));
        }
      } else {
        if (leadingCommas) {
          if (colComments[0]) {
            lines.push(selectLine);
            lines.push(colComments[0].replace(/\n$/, ''));
            lines.push(clauseIndent + ' ' + colWithComment(colsClean[0], '', inlineComments[0]));
          } else {
            lines.push(selectLine + ' ' + colWithComment(colsClean[0], '', inlineComments[0]));
          }
          for (let i = 1; i < colsClean.length; i++) {
            if (colComments[i]) lines.push(colComments[i].replace(/\n$/, ''));
            lines.push(clauseIndent.slice(0, -1) + ',' + colWithComment(colsClean[i], colSuffix(i), inlineComments[i]));
          }
        } else {
          if (colComments[0]) {
            lines.push(selectLine);
            lines.push(colComments[0].replace(/\n$/, ''));
            lines.push(clauseIndent + colWithComment(colsClean[0], ',', inlineComments[0]));
          } else {
            lines.push(selectLine + ' ' + colWithComment(colsClean[0], ',', inlineComments[0]));
          }
          for (let i = 1; i < colsClean.length; i++) {
            if (colComments[i]) lines.push(colComments[i].replace(/\n$/, ''));
            lines.push(clauseIndent + colWithComment(colsClean[i], colSuffix(i), inlineComments[i]));
          }
        }
      }
    }

    // INTO (SELECT ... INTO #temp)
    if (node.into) {
      lines.push(indent + this.kw('INTO') + ' ' + this.formatNode(node.into.target));
    }

    // FROM
    if (node.from) {
      const fromComments = this.formatTokenLeadingComments(node.from.token, baseIndent);
      if (fromComments) lines.push(fromComments.trimEnd());
      const source = node.from.source;
      const fromInline = this.inlineClause(this.config.dml.listItems.placeFromTableOnNewLine) &&
        !this.tokenHasComments(node.from.token) &&
        !(source.type === 'parenGroup' && source.inner.length === 1 && source.inner[0].type === 'select');
      if (!fromInline) lines.push(indent + this.kw('FROM'));

      // Compute table alias alignment width across FROM source and JOINs
      let tableAlignWidth: number | undefined;
      if (this.config.lists.alignAliases && node.from.joins.length > 0) {
        let maxWidth = 0;
        // FROM source (no prefix)
        if (source.type === 'identifier' && (source as IdentifierNode).alias) {
          maxWidth = this.getTableNameLength(source);
        }
        // JOINs
        for (const join of node.from.joins) {
          if (join.table.type === 'identifier' && (join.table as IdentifierNode).alias) {
            const joinKw = join.joinKeywords.map(t => this.kw(t.value)).join(' ');
            const prefixLen = joinKw.length + 1; // +1 for space before table name
            const w = prefixLen + this.getTableNameLength(join.table);
            maxWidth = Math.max(maxWidth, w);
          }
        }
        if (maxWidth > 0) tableAlignWidth = maxWidth;
      }

      if (fromInline) {
        const savedIndent = this.indent;
        this.indent = baseIndent + 1;
        lines.push(indent + this.kw('FROM') + ' ' + this.formatNode(source));
        this.indent = savedIndent;
      } else if (source.type === 'parenGroup' && source.inner.length === 1 && source.inner[0].type === 'select') {
        lines.push(clauseIndent + this.formatParenGroup(source, baseIndent + 1));
      } else if (tableAlignWidth !== undefined && source.type === 'identifier') {
        lines.push(clauseIndent + this.formatIdentifier(source as IdentifierNode, tableAlignWidth));
      } else {
        lines.push(clauseIndent + this.formatNode(source));
      }
      for (const join of node.from.joins) {
        lines.push(this.formatJoin(join, baseIndent, tableAlignWidth));
      }
    }

    // WHERE
    if (node.where) {
      const whereComments = this.formatTokenLeadingComments(node.where.token, baseIndent);
      if (whereComments) lines.push(whereComments.trimEnd());
      lines.push(this.formatWhere(node.where, baseIndent));
    }

    // GROUP BY
    if (node.groupBy) {
      const gbComments = this.formatTokenLeadingComments(node.groupBy.tokens[0], baseIndent);
      if (gbComments) lines.push(gbComments.trimEnd());
      lines.push(this.formatGroupBy(node.groupBy, baseIndent));
    }

    // HAVING
    if (node.having) {
      const havingComments = this.formatTokenLeadingComments(node.having.token, baseIndent);
      if (havingComments) lines.push(havingComments.trimEnd());
      lines.push(this.formatHaving(node.having, baseIndent));
    }

    // ORDER BY
    if (node.orderBy) {
      const obComments = this.formatTokenLeadingComments(node.orderBy.tokens[0], baseIndent);
      if (obComments) lines.push(obComments.trimEnd());
      lines.push(this.formatOrderBy(node.orderBy, baseIndent));
    }

    // UNION [ALL] / EXCEPT / INTERSECT
    if (node.union) {
      const unionComments = this.formatTokenLeadingComments(node.union.token, baseIndent);
      if (unionComments) lines.push(unionComments.trimEnd());
      const kw = node.union.all
        ? this.kw(node.union.token.value) + ' ' + this.kw('ALL')
        : this.kw(node.union.token.value);
      lines.push(indent + kw);
      const selectComments = this.formatTokenLeadingComments(node.union.select.selectToken, baseIndent);
      if (selectComments) lines.push(selectComments.trimEnd());
      lines.push(this.formatSelect(node.union.select));
    }

    // If we handled the semicolon ourselves (for comment alignment), mark it so
    // formatStatement/withSemicolon doesn't duplicate it
    if (handleSemicolonInSelect) {
      (node as any)._semicolonHandled = true;
    }

    return lines.join('\n');
  }

  /**
   * Map a RedGate "place items on new lines" setting to a packing mode:
   * 'always' = one item per line (legacy), 'never' = all items on one line,
   * 'wrap' = fill each line up to wrapLinesLongerThan, then wrap.
   */
  private packMode(setting: string | undefined): 'always' | 'never' | 'wrap' {
    if (setting === 'never') return 'never';
    if (setting === 'ifLongerThanWrapColumn' || setting === 'ifLongerThanMaxLineLength') {
      return this.config.whitespace.wrapLongLines ? 'wrap' : 'never';
    }
    return 'always';
  }

  /** Whether a "place X on new line" clause setting keeps X on the keyword's line. */
  private inlineClause(setting: string | undefined): boolean {
    return setting === 'never' || setting === 'ifLongerThanWrapColumn' || setting === 'ifLongerThanMaxLineLength';
  }

  /**
   * Pack pre-formatted items onto lines. `head` is the start of the first line
   * (a keyword line such as "    SELECT", or pure indentation when the first
   * item goes on its own line). Items are joined with a single space, so list
   * items carry their own trailing comma and condition items their leading
   * AND/OR. Continuation lines start with `contIndent`. Multi-line items
   * always start a fresh line, and packing resumes after their last line.
   */
  private packItems(
    head: string,
    items: string[],
    contIndent: string,
    mode: 'always' | 'never' | 'wrap',
    itemComments?: string[][],
  ): string[] {
    const max = this.config.whitespace.wrapLinesLongerThan;
    const lines: string[] = [];
    let cur = head;
    let placed = false;
    // Comments for the current line, appended once the line is complete.
    // Wrapping is decided on content alone.
    let curComments: string[] = [];
    const flush = () => {
      lines.push(curComments.length ? cur + ' ' + curComments.join(' ') : cur);
      curComments = [];
    };
    let idx = -1;
    const join = (line: string, item: string) => /\S/.test(line) ? line + ' ' + item : line + item;
    for (const item of items) {
      idx++;
      const multi = item.includes('\n');
      const firstPart = multi ? item.slice(0, item.indexOf('\n')) : item;
      const mustBreak = placed && (
        mode === 'always' ||
        multi ||
        (mode === 'wrap' && join(cur, firstPart).length > max)
      );
      if (mustBreak) {
        flush();
        cur = contIndent;
      }
      const combined = join(cur, item);
      if (multi) {
        const parts = combined.split('\n');
        // Comments gathered so far belong to the first part's line.
        cur = parts[0];
        flush();
        lines.push(...parts.slice(1, -1));
        cur = parts[parts.length - 1];
      } else {
        cur = combined;
      }
      placed = true;
      curComments.push(...(itemComments?.[idx] ?? []));
      // A multi-line item ends its own line so the next item starts fresh.
      if (multi && mode !== 'never') {
        flush();
        cur = contIndent;
        placed = false;
      }
    }
    if (/\S/.test(cur) || lines.length === 0) flush();
    return lines;
  }

  /** Check if a token has any comments (leading or trailing). */
  private tokenHasComments(token: Token | undefined): boolean {
    if (!token) return false;
    return !!(token.leadingComments?.length || token.trailingComment || token.trailingComments?.length || token._commaComment);
  }

  /**
   * Recursively check if any token in an AST node subtree has comments.
   * Used to prevent collapsing nodes that contain comments, which would
   * either lose them or misplace them (especially line comments).
   */
  private nodeHasComments(node: SqlNode): boolean {
    switch (node.type) {
      case 'select': {
        // Leading comments on selectToken are handled by formatStatement/formatLeadingComments,
        // so only check trailing comment here (leading comments don't prevent collapsing)
        if (node.selectToken.trailingComment) return true;
        if (node.distinct && this.tokenHasComments(node.distinct)) return true;
        if (node.top && (this.tokenHasComments(node.top.token) || this.nodeHasComments(node.top.value))) return true;
        for (const col of node.columns) {
          if (this.nodeHasComments(col)) return true;
          const exprNode = (col as any)._expression;
          if (exprNode?._parenLeadingComments?.length) return true;
        }
        if (node.into && (this.tokenHasComments(node.into.token) || this.nodeHasComments(node.into.target))) return true;
        if (node.from) {
          if (this.tokenHasComments(node.from.token)) return true;
          if (this.nodeHasComments(node.from.source)) return true;
          for (const j of node.from.joins) {
            if (this.nodeHasComments(j)) return true;
          }
        }
        if (node.where && (this.tokenHasComments(node.where.token) || this.nodeHasComments(node.where.condition))) return true;
        if (node.groupBy) {
          for (const t of node.groupBy.tokens) if (this.tokenHasComments(t)) return true;
          for (const item of node.groupBy.items) if (this.nodeHasComments(item)) return true;
        }
        if (node.having && (this.tokenHasComments(node.having.token) || this.nodeHasComments(node.having.condition))) return true;
        if (node.orderBy) {
          for (const t of node.orderBy.tokens) if (this.tokenHasComments(t)) return true;
          for (const item of node.orderBy.items) {
            if (this.nodeHasComments(item.expr)) return true;
            if (item.direction && this.tokenHasComments(item.direction)) return true;
          }
          if (node.orderBy.offset) {
            if (this.tokenHasComments(node.orderBy.offset.keyword)) return true;
            if (this.nodeHasComments(node.orderBy.offset.value)) return true;
            if (this.tokenHasComments(node.orderBy.offset.rowsToken)) return true;
          }
          if (node.orderBy.fetch) {
            if (this.tokenHasComments(node.orderBy.fetch.fetchToken)) return true;
            if (this.tokenHasComments(node.orderBy.fetch.nextToken)) return true;
            if (this.nodeHasComments(node.orderBy.fetch.value)) return true;
            if (this.tokenHasComments(node.orderBy.fetch.rowsToken)) return true;
          }
        }
        if (node.union) {
          if (this.tokenHasComments(node.union.token)) return true;
          if (node.union.all && this.tokenHasComments(node.union.all)) return true;
          if (this.nodeHasComments(node.union.select)) return true;
        }
        return false;
      }
      case 'insert': {
        if (node.insertToken.trailingComment) return true;
        if (node.intoToken && this.tokenHasComments(node.intoToken)) return true;
        if (this.nodeHasComments(node.target)) return true;
        if (node.columns) {
          for (const col of node.columns) if (this.nodeHasComments(col)) return true;
        }
        if (node.values) {
          if (this.tokenHasComments(node.values.token)) return true;
          for (const row of node.values.rows) {
            if (this.tokenHasComments(row.openParen)) return true;
            for (const v of row.values) if (this.nodeHasComments(v)) return true;
          }
        }
        if (node.select && this.nodeHasComments(node.select)) return true;
        if (node.exec && this.nodeHasComments(node.exec)) return true;
        return false;
      }
      case 'update': {
        if (node.updateToken.trailingComment) return true;
        if (this.nodeHasComments(node.target)) return true;
        if (this.tokenHasComments(node.setToken)) return true;
        for (const a of node.assignments) {
          if (this.nodeHasComments(a.column)) return true;
          if (this.nodeHasComments(a.value)) return true;
        }
        if (node.from) {
          if (this.tokenHasComments(node.from.token)) return true;
          if (this.nodeHasComments(node.from.source)) return true;
          for (const j of node.from.joins) if (this.nodeHasComments(j)) return true;
        }
        if (node.where && (this.tokenHasComments(node.where.token) || this.nodeHasComments(node.where.condition))) return true;
        return false;
      }
      case 'delete': {
        if (node.deleteToken.trailingComment) return true;
        if (node.fromToken && this.tokenHasComments(node.fromToken)) return true;
        if (this.nodeHasComments(node.target)) return true;
        if (node.where && (this.tokenHasComments(node.where.token) || this.nodeHasComments(node.where.condition))) return true;
        return false;
      }
      case 'join': {
        for (const t of node.joinKeywords) if (this.tokenHasComments(t)) return true;
        if (this.nodeHasComments(node.table)) return true;
        if (node.on) {
          if (this.tokenHasComments(node.on.token)) return true;
          if (this.nodeHasComments(node.on.condition)) return true;
        }
        return false;
      }
      case 'case': {
        if (this.tokenHasComments(node.caseToken)) return true;
        if (node.inputExpr && this.nodeHasComments(node.inputExpr)) return true;
        for (const w of node.whenClauses) {
          if (this.tokenHasComments(w.whenToken)) return true;
          if (this.nodeHasComments(w.condition)) return true;
          if (this.tokenHasComments(w.thenToken)) return true;
          if (this.nodeHasComments(w.result)) return true;
        }
        if (node.elseClause) {
          if (this.tokenHasComments(node.elseClause.elseToken)) return true;
          if (this.nodeHasComments(node.elseClause.result)) return true;
        }
        if (this.tokenHasComments(node.endToken)) return true;
        return false;
      }
      case 'ifElse': {
        if (node.ifToken.trailingComment) return true;
        if (this.nodeHasComments(node.condition)) return true;
        if (this.nodeHasComments(node.thenStatement)) return true;
        if (node.elseClause) {
          if (this.tokenHasComments(node.elseClause.elseToken)) return true;
          if (this.nodeHasComments(node.elseClause.statement)) return true;
        }
        return false;
      }
      case 'expression': {
        if (this.nodeHasComments(node.left)) return true;
        if (this.tokenHasComments(node.operator)) return true;
        if (this.nodeHasComments(node.right)) return true;
        return false;
      }
      case 'functionCall': {
        if (this.nodeHasComments(node.name)) return true;
        for (const arg of node.args) if (this.nodeHasComments(arg)) return true;
        if (node.closeComments?.length) return true;
        if (this.tokenHasComments(node.closeParen)) return true;
        if (node.alias && (this.tokenHasComments(node.alias.asToken) || this.tokenHasComments(node.alias.name))) return true;
        return false;
      }
      case 'identifier': {
        for (const p of node.parts) if (this.tokenHasComments(p)) return true;
        if ((node as any)._expression && this.nodeHasComments((node as any)._expression)) return true;
        if ((node as any)._parenLeadingComments?.length) return true;
        if (node.alias) {
          if (node.alias.asToken && this.tokenHasComments(node.alias.asToken)) return true;
          if (this.tokenHasComments(node.alias.name)) return true;
        }
        return false;
      }
      case 'literal': return this.tokenHasComments(node.token);
      case 'rawToken': {
        if (this.tokenHasComments(node.token)) return true;
        if (node.extraTokens) {
          for (const t of node.extraTokens) if (this.tokenHasComments(t)) return true;
        }
        return false;
      }
      case 'inExpression': {
        if (this.nodeHasComments(node.expression)) return true;
        if (node.notToken && this.tokenHasComments(node.notToken)) return true;
        if (this.tokenHasComments(node.inToken)) return true;
        for (const v of node.values) if (this.nodeHasComments(v)) return true;
        return false;
      }
      case 'between': {
        if (this.nodeHasComments(node.expression)) return true;
        if (node.notToken && this.tokenHasComments(node.notToken)) return true;
        if (this.tokenHasComments(node.betweenToken)) return true;
        if (this.nodeHasComments(node.low)) return true;
        if (this.tokenHasComments(node.andToken)) return true;
        if (this.nodeHasComments(node.high)) return true;
        return false;
      }
      case 'exists': {
        if (node.notToken && this.tokenHasComments(node.notToken)) return true;
        if (this.tokenHasComments(node.existsToken)) return true;
        if (this.nodeHasComments(node.subquery)) return true;
        return false;
      }
      case 'parenGroup': {
        if (node.openParenComments?.length) return true;
        for (const inner of node.inner) if (this.nodeHasComments(inner)) return true;
        if (node.closeComments?.length) return true;
        if (node.alias) {
          if (node.alias.asToken && this.tokenHasComments(node.alias.asToken)) return true;
          if (this.tokenHasComments(node.alias.name)) return true;
        }
        return false;
      }
      case 'createTable': {
        for (const t of node.keywords) if (this.tokenHasComments(t)) return true;
        if (this.nodeHasComments(node.name)) return true;
        for (const col of node.columns) if (this.nodeHasComments(col)) return true;
        if (this.tokenHasComments(node.closeParen)) return true;
        if (node.onFilegroup) {
          for (const t of node.onFilegroup) if (this.tokenHasComments(t)) return true;
        }
        return false;
      }
      case 'columnDef': {
        if (this.tokenHasComments(node.name)) return true;
        if (this.nodeHasComments(node.dataType)) return true;
        for (const c of node.constraints) if (this.nodeHasComments(c)) return true;
        return false;
      }
      case 'constraint': {
        for (const t of node.tokens) if (this.tokenHasComments(t)) return true;
        if (node.columns) {
          for (const col of node.columns) if (this.nodeHasComments(col)) return true;
        }
        return false;
      }
      case 'set': {
        if (this.tokenHasComments(node.token)) return true;
        if (this.nodeHasComments(node.target)) return true;
        if (this.nodeHasComments(node.value)) return true;
        return false;
      }
      case 'declare': {
        if (this.tokenHasComments(node.token)) return true;
        for (const v of node.variables) {
          if (this.tokenHasComments(v.name)) return true;
          if (v.asToken && this.tokenHasComments(v.asToken)) return true;
          if (this.nodeHasComments(v.dataType)) return true;
          if (v.default && this.nodeHasComments(v.default)) return true;
        }
        return false;
      }
      case 'beginEnd': {
        if (this.tokenHasComments(node.beginToken)) return true;
        for (const s of node.statements) if (this.nodeHasComments(s)) return true;
        if (this.tokenHasComments(node.endToken)) return true;
        return false;
      }
      case 'print':
        return this.tokenHasComments(node.token) || this.nodeHasComments(node.expression);
      case 'return':
        return this.tokenHasComments(node.token) || !!(node.expression && this.nodeHasComments(node.expression));
      default:
        return false;
    }
  }

  private collapseSelect(node: SelectNode): string {
    let s = this.kw('SELECT');
    if (node.distinct) s += ' ' + this.kw('DISTINCT');
    if (node.top) s += ' ' + this.kw('TOP') + ' (' + this.formatNode(node.top.value) + ')';
    s += ' ' + node.columns.map(c => this.formatSelectItem(c)).join(', ');
    if (node.into) {
      s += ' ' + this.kw('INTO') + ' ' + this.formatNode(node.into.target);
    }
    if (node.from) {
      s += ' ' + this.kw('FROM') + ' ' + this.formatNode(node.from.source);
      for (const j of node.from.joins) {
        s += ' ' + this.collapseJoin(j);
      }
    }
    if (node.where) s += ' ' + this.kwToken(node.where.token) + ' ' + this.formatNode(node.where.condition);
    if (node.groupBy) s += ' ' + this.kw('GROUP') + ' ' + this.kw('BY') + ' ' + node.groupBy.items.map(i => this.formatNode(i)).join(', ');
    if (node.having) s += ' ' + this.kw('HAVING') + ' ' + this.formatNode(node.having.condition);
    if (node.orderBy) {
      s += ' ' + this.kw('ORDER') + ' ' + this.kw('BY') + ' ' + node.orderBy.items.map(i => this.formatNode(i.expr) + (i.direction ? ' ' + this.kw(i.direction.value) : '')).join(', ');
      if (node.orderBy.offset) {
        s += ' ' + this.kw('OFFSET') + ' ' + this.formatNode(node.orderBy.offset.value) + ' ' + this.kw(node.orderBy.offset.rowsToken.value);
      }
      if (node.orderBy.fetch) {
        s += ' ' + this.kw('FETCH') + ' ' + this.kw(node.orderBy.fetch.nextToken.value) + ' ' + this.formatNode(node.orderBy.fetch.value) + ' ' + this.kw(node.orderBy.fetch.rowsToken.value) + ' ' + this.kw('ONLY');
      }
    }
    if (node.union) {
      const kw = node.union.all
        ? this.kw(node.union.token.value) + ' ' + this.kw('ALL')
        : this.kw(node.union.token.value);
      s += ' ' + kw + ' ' + this.collapseSelect(node.union.select);
    }
    return s;
  }

  /** Get the length of the last line of a possibly multi-line string. */
  private lastLineLength(s: string): number {
    const nlIdx = s.lastIndexOf('\n');
    return nlIdx === -1 ? s.length : s.length - nlIdx - 1;
  }

  /** Get the length of the longest line in a possibly multi-line string. */
  private maxLineLength(s: string): number {
    if (!s.includes('\n')) return s.length;
    return Math.max(...s.split('\n').map(l => l.length));
  }

  private appendSelectItemAlias(s: string, alias: { asToken?: Token; name: Token }, alignWidth?: number): string {
    const isMultiLine = s.includes('\n');
    const lastLen = this.lastLineLength(s);
    const effectiveLen = isMultiLine
      ? lastLen - this.indentStr().length
      : lastLen;
    if (alignWidth !== undefined && alignWidth > effectiveLen) {
      s = s + ' '.repeat(alignWidth - effectiveLen);
    }
    if (alias.asToken) {
      s += ' ' + this.kw('AS') + ' ' + this.formatIdentifierPartWithComments(alias.name);
    } else {
      s += ' ' + this.formatIdentifierPartWithComments(alias.name);
    }
    return s;
  }

  private formatSelectItem(node: SqlNode, alignWidth?: number, wrap?: boolean): string {
    const aliased = node as any;
    if (aliased._expression) {
      let s = wrap
        ? this.wrapExpression(aliased._expression, this.indent)
        : this.formatNode(aliased._expression);
      if (aliased._expression._parenthesized) {
        s = '(' + s + ')';
      }
      if (aliased.alias) {
        s = this.appendSelectItemAlias(s, aliased.alias, alignWidth);
      }
      // If the full line (expression + alias) still exceeds max width and the
      // expression stayed on one line, re-format with CASE collapsing disabled
      // so the CASE expands to multiple lines.
      if (wrap && !s.includes('\n') && this.config.whitespace.wrapLongLines) {
        const lineLen = s.length + this.indent * this.tabStr.length;
        if (lineLen > this.config.whitespace.wrapLinesLongerThan) {
          const savedCaseCollapse = this.config.caseExpressions.collapseShortCaseExpressions;
          (this.config.caseExpressions as any).collapseShortCaseExpressions = false;
          s = this.wrapExpression(aliased._expression, this.indent);
          if (aliased._expression._parenthesized) {
            s = '(' + s + ')';
          }
          (this.config.caseExpressions as any).collapseShortCaseExpressions = savedCaseCollapse;
          if (aliased.alias) {
            s = this.appendSelectItemAlias(s, aliased.alias, alignWidth);
          }
        }
      }
      return s;
    }
    // IdentifierNode with alias — handle alignment
    if (node.type === 'identifier' && (node as IdentifierNode).alias && alignWidth !== undefined) {
      const idNode = node as IdentifierNode;
      let s = idNode.parts.map(p => this.formatIdentifierPartWithComments(p)).join('.');
      if (alignWidth > s.length) {
        s = s + ' '.repeat(alignWidth - s.length);
      }
      if (idNode.alias!.asToken) {
        s += ' ' + this.kw('AS') + ' ' + this.formatIdentifierPartWithComments(idNode.alias!.name);
      } else {
        s += ' ' + this.formatIdentifierPartWithComments(idNode.alias!.name);
      }
      return s;
    }
    // Bare expression columns (e.g. @var = expr): apply wrapping
    if (wrap && node.type === 'expression') {
      return this.wrapExpression(node, this.indent);
    }
    return this.formatNode(node);
  }

  // --- FROM / JOIN ---

  private formatJoin(node: JoinNode, baseIndent?: number, tableAlignWidth?: number): string {
    const bi = baseIndent ?? this.indent;
    const clauseIndent = this.indentStr(bi + 1);
    const joinKw = node.joinKeywords.map(t => this.kw(t.value)).join(' ');
    const tableNode = node.table;
    // Emit leading comments on the first join keyword (e.g. /* comment */ before CROSS APPLY)
    const joinComments = this.formatTokenLeadingComments(node.joinKeywords[0], bi + 1);
    let line: string;
    if (joinComments) {
      line = joinComments.trimEnd() + '\n';
    } else {
      line = '';
    }
    if (tableNode.type === 'parenGroup' && tableNode.inner.length === 1 && tableNode.inner[0].type === 'select') {
      const formatted = this.formatParenGroup(tableNode, bi + 1);
      if (formatted.includes('\n')) {
        // Multi-line subquery: put on next line
        line += clauseIndent + joinKw + '\n' + clauseIndent + formatted;
      } else {
        // Collapsed subquery: keep on same line
        line += clauseIndent + joinKw + ' ' + formatted;
      }
    } else if (tableAlignWidth !== undefined && tableNode.type === 'identifier') {
      const localAlignWidth = tableAlignWidth - (joinKw.length + 1);
      line += clauseIndent + joinKw + ' ' + this.formatIdentifier(tableNode as IdentifierNode, localAlignWidth > 0 ? localAlignWidth : undefined);
    } else {
      line += clauseIndent + joinKw + ' ' + this.formatNode(tableNode);
    }
    if (node.on) {
      const onIndent = this.indentStr(bi + 2);
      const onPrefix = this.kw('ON') + ' ';
      const savedIndent = this.indent;
      this.indent = bi + 2;
      // If the condition contains comments, skip the speculative inline build:
      // formatNode would emit (and mark as emitted) those comments, so a
      // subsequent re-format on the wrap path would silently drop them.
      const hasComments = this.nodeHasComments(node.on.condition);
      const condStr = hasComments ? '' : this.formatNode(node.on.condition);
      this.indent = savedIndent;
      const onLine = onIndent + onPrefix + condStr;
      const maxLen = this.config.whitespace.wrapLinesLongerThan;

      // on.placeOnNewLine = false: keep ON with the join table when it fits.
      if (!this.config.joinStatements.on.placeOnNewLine && !hasComments && !line.includes('\n')) {
        const sameLine = line + ' ' + onPrefix + condStr;
        if (!this.config.whitespace.wrapLongLines || sameLine.length <= maxLen) {
          return sameLine;
        }
      }

      if (this.config.whitespace.wrapLongLines && (hasComments || onLine.length > maxLen)) {
        const condFormatted = this.shouldPackCondition(node.on.condition)
          ? this.formatCondition(node.on.condition, bi + 2, onIndent.length + onPrefix.length)
          : this.config.operators.comparison.align
          ? this.formatConditionAligned(node.on.condition, bi + 2, onPrefix.length)
          : this.formatCondition(node.on.condition, bi + 2);
        line += '\n' + onIndent + onPrefix + condFormatted;
      } else {
        line += '\n' + onLine;
      }
    }
    return line;
  }

  private collapseJoin(node: JoinNode): string {
    const joinKw = node.joinKeywords.map(t => this.kw(t.value)).join(' ');
    const table = this.formatNode(node.table);
    let s = joinKw + ' ' + table;
    if (node.on) s += ' ' + this.kw('ON') + ' ' + this.formatNode(node.on.condition);
    return s;
  }

  // --- WHERE ---

  formatWhere(node: WhereNode, baseIndent?: number): string {
    const bi = baseIndent ?? this.indent;
    const indent = this.indentStr(bi);
    const clauseIndent = this.indentStr(bi + 1);

    // Format condition with AND/OR handling
    const savedIndent = this.indent;
    this.indent = bi + 1;
    const comments = this.formatLeadingComments(node.condition);
    this.indent = savedIndent;
    if (this.inlineClause(this.config.dml.listItems.placeWhereConditionOnNewLine) &&
        !comments && !this.tokenHasComments(node.token)) {
      const head = indent + this.kwToken(node.token) + ' ';
      return head + this.formatCondition(node.condition, bi + 1, head.length);
    }
    const condStr = this.formatCondition(node.condition, bi + 1);
    return indent + this.kwTokenWithComments(node.token) + '\n' + (comments || '') + clauseIndent + condStr;
  }

  /**
   * Format a condition whose first line continues text already on the line.
   * `startCol` is the column the condition starts at (defaults to the indent
   * of `indentLevel`); packed AND/OR chains use it to measure the first line.
   */
  private formatCondition(node: SqlNode, indentLevel: number, startCol?: number): string {
    // If this node was parenthesized in the source, format the inner expression
    // and wrap it in parens to preserve grouping
    if ((node as any)._parenthesized) {
      const inner = this.formatConditionInner(node, indentLevel, startCol === undefined ? undefined : startCol + 1);
      return this.appendBeforeLineComment('(' + inner, ')');
    }
    return this.formatConditionInner(node, indentLevel, startCol);
  }

  /**
   * Take the not-yet-emitted trailing comments of a condition's last token
   * and mark them emitted, so the condition formats without them and the
   * caller can place them at the end of the line. Literals never print their
   * own trailing comments, so without this they would be lost.
   */
  private takeTrailingComments(node: SqlNode): string[] {
    const last = this.getLastToken(node);
    if (!last) return [];
    const out: string[] = [];
    for (const c of [last.trailingComment, ...(last.trailingComments ?? [])]) {
      if (c && !this.emittedComments.has(c)) {
        this.emittedComments.add(c);
        out.push(c.value);
      }
    }
    return out;
  }

  /** Format a leaf condition with its trailing comments appended. */
  private formatConditionLeaf(node: SqlNode, indentLevel: number): string {
    const comments = this.takeTrailingComments(node);
    const prevIndent = this.indent;
    this.indent = indentLevel;
    const result = this.formatNode(node);
    this.indent = prevIndent;
    return comments.length ? result + ' ' + comments.join(' ') : result;
  }

  /** Flatten an AND/OR chain into leaves without emitting any comments. */
  private flattenConditionChain(
    node: SqlNode,
    out: { node: SqlNode; op?: Token; parenthesized: boolean }[] = [],
    op?: Token,
  ): { node: SqlNode; op?: Token; parenthesized: boolean }[] {
    const parenthesized = !!(node as any)._parenthesized;
    if (node.type === 'expression' && !parenthesized) {
      const expr = node as ExpressionNode;
      const opUpper = expr.operator.value.toUpperCase();
      if (opUpper === 'AND' || opUpper === 'OR') {
        this.flattenConditionChain(expr.left, out, op);
        this.flattenConditionChain(expr.right, out, expr.operator);
        return out;
      }
    }
    out.push({ node, op, parenthesized });
    return out;
  }

  /**
   * Whether a node has comments other than trailing comments on its last
   * token (and, with `edges`, leading and after-comma comments on its first
   * token). Those edge comments can be moved to the end of a line; any
   * other comment would have to stay where it is.
   */
  private hasInnerComments(node: SqlNode, edges = false): boolean {
    return this.hasCommentsExcept([node], edges ? this.getFirstToken(node) : undefined, this.getLastToken(node));
  }

  /**
   * Whether any of `nodes` has comments other than the leading and
   * after-comma comments on `first` and the trailing comments on `last`.
   * Without a `last` token, trailing comments can't be found, so any
   * comment counts.
   */
  private hasCommentsExcept(nodes: SqlNode[], first: Token | undefined, last: Token | undefined): boolean {
    if (!last) return nodes.some(n => this.nodeHasComments(n));
    const tc = last.trailingComment;
    const tcs = last.trailingComments;
    const lc = first?.leadingComments;
    const cc = first?._commaComment;
    last.trailingComment = undefined;
    last.trailingComments = undefined;
    if (first) {
      first.leadingComments = undefined;
      first._commaComment = undefined;
    }
    try {
      return nodes.some(n => this.nodeHasComments(n));
    } finally {
      last.trailingComment = tc;
      last.trailingComments = tcs;
      if (first) {
        first.leadingComments = lc;
        first._commaComment = cc;
      }
    }
  }

  /**
   * Take every comment on the edges of each list item and mark it emitted,
   * so the items format without them. Returns, per item, the single-line
   * block comments that stay inline after it, and the comments that go at
   * the end of the line it lands on. A comment on its own line before an
   * item, or after the comma before it, ends the previous item's line.
   */
  private takeListItemComments(items: SqlNode[]): { inline: string[][]; endOfLine: string[][] } {
    const inline: string[][] = items.map(() => []);
    const endOfLine: string[][] = items.map(() => []);
    const take = (c: Token | undefined, into: string[]) => {
      if (c && !this.emittedComments.has(c)) {
        this.emittedComments.add(c);
        into.push(c.value);
      }
    };
    items.forEach((item, i) => {
      const first = this.getFirstToken(item);
      const prev = endOfLine[Math.max(0, i - 1)];
      // Source order: the comment after the comma comes before any comment
      // on its own line ahead of this item.
      take(first?._commaComment, prev);
      for (const c of first?.leadingComments ?? []) take(c, prev);
      for (const c of this.takeTrailingComments(item)) {
        (c.startsWith('/*') && !c.includes('\n') ? inline[i] : endOfLine[i]).push(c);
      }
    });
    return { inline, endOfLine };
  }

  /** Whether an AND/OR chain should be packed onto lines rather than split per condition. */
  private shouldPackCondition(node: SqlNode): boolean {
    if (this.packMode(this.config.operators.andOr.placeOnNewLine) === 'always') return false;
    if (node.type !== 'expression') return false;
    const opUpper = (node as ExpressionNode).operator.value.toUpperCase();
    if (opUpper !== 'AND' && opUpper !== 'OR') return false;
    // Comments at the end of a condition, or around an AND/OR, can be moved
    // to the end of the packed line. Comments anywhere else can't be, so
    // those chains keep one condition per line.
    if ((node as any)._parenthesized) return !this.nodeHasComments(node);
    return this.flattenConditionChain(node).every(leaf =>
      !this.hasInnerComments(leaf.node) && !leaf.op?.trailingComments?.length);
  }

  /**
   * Pack an AND/OR chain: conditions fill each line up to the wrap column,
   * each continuation line starting with its AND/OR keyword.
   */
  private formatConditionPacked(node: SqlNode, indentLevel: number, startCol: number): string {
    const chain = this.flattenConditionChain(node);
    const items: string[] = [];
    // Comments are wrapped separately from the content: each one goes at the
    // end of the line its condition lands on.
    const comments: string[][] = chain.map(() => []);
    const take = (c: Token | undefined, into: string[]) => {
      if (c && !this.emittedComments.has(c)) {
        this.emittedComments.add(c);
        into.push(c.value);
      }
    };
    const prevIndent = this.indent;
    this.indent = indentLevel;
    chain.forEach((item, i) => {
      if (item.op) {
        // A comment on its own line before AND/OR ends the previous condition's line.
        for (const c of item.op.leadingComments ?? []) take(c, comments[Math.max(0, i - 1)]);
        take(item.op.trailingComment, comments[i]);
      }
      // Single-line block comments stay right after their condition; line
      // comments must end a line, so they move to the end of the packed line.
      const trailing = this.takeTrailingComments(item.node);
      const inline = trailing.filter(c => c.startsWith('/*') && !c.includes('\n'));
      comments[i].push(...trailing.filter(c => !inline.includes(c)));
      let formatted = this.formatNode(item.node);
      if (item.parenthesized) formatted = '(' + formatted + ')';
      if (inline.length) formatted += ' ' + inline.join(' ');
      items.push(item.op ? this.kw(item.op.value.toUpperCase()) + ' ' + formatted : formatted);
    });
    this.indent = prevIndent;
    const mode = this.packMode(this.config.operators.andOr.placeOnNewLine);
    const lines = this.packItems(' '.repeat(startCol), items, this.indentStr(indentLevel), mode, comments);
    lines[0] = lines[0].slice(startCol);
    return lines.join('\n');
  }

  private formatConditionInner(node: SqlNode, indentLevel: number, startCol?: number): string {
    if (this.shouldPackCondition(node)) {
      return this.formatConditionPacked(node, indentLevel, startCol ?? this.indentStr(indentLevel).length);
    }
    if (node.type === 'expression') {
      const expr = node as ExpressionNode;
      const opUpper = expr.operator.value.toUpperCase();
      if (opUpper === 'AND' || opUpper === 'OR') {
        // If comparison alignment is enabled, collect all conditions in the
        // AND/OR chain and pad the left-hand sides of comparison expressions
        // so that the comparison operators (=, <, >, etc.) line up vertically.
        if (this.config.operators.comparison.align) {
          return this.formatConditionAligned(node, indentLevel, 0);
        }
        const left = this.formatCondition(expr.left, indentLevel);
        const right = this.formatCondition(expr.right, indentLevel);
        const indent = this.indentStr(indentLevel);
        const opComments = this.formatTokenLeadingComments(expr.operator, indentLevel);
        return left + '\n' + (opComments ? opComments : '') + indent + this.kw(opUpper) + ' ' + right;
      }
    }
    return this.formatConditionLeaf(node, indentLevel);
  }

  /**
   * Collect leaf conditions from an AND/OR chain, compute the max left-hand
   * width of comparison expressions, and format with padding to align
   * comparison operators vertically.
   */
  private formatConditionAligned(node: SqlNode, indentLevel: number, initialPrefixWidth: number): string {
    const items: { node: SqlNode; op: string; opComments: string; parenthesized: boolean }[] = [];
    this.collectConditionChain(node, items, indentLevel);

    // For each leaf, compute the formatted left-hand side of comparisons
    const COMPARISON_OPS = ['=', '<', '>', '<=', '>=', '<>', '!='];
    const formattedItems: { left: string; op: string; right: string; isComparison: boolean; logicalOp: string; opComments: string }[] = [];

    for (const item of items) {
      let innerNode = item.node;
      let parenthesized = item.parenthesized || (innerNode as any)._parenthesized;
      if (innerNode.type === 'expression') {
        const expr = innerNode as ExpressionNode;
        if (COMPARISON_OPS.includes(expr.operator.value)) {
          const trailing = this.takeTrailingComments(innerNode);
          // Format operands at the condition's indent level so nested
          // constructs that wrap (e.g. a long function call) indent correctly.
          const prevIndent = this.indent;
          this.indent = indentLevel;
          const left = this.maybeParenthesize(expr.left, this.formatNode(expr.left));
          const right = this.maybeParenthesize(expr.right, this.formatNode(expr.right));
          this.indent = prevIndent;
          const op = this.tokenValueWithComments(expr.operator);
          let leftStr = left;
          let rightStr = op + ' ' + right;
          if (trailing.length) rightStr += ' ' + trailing.join(' ');
          if (parenthesized) {
            leftStr = '(' + leftStr;
            rightStr = rightStr + ')';
          }
          formattedItems.push({ left: leftStr, op, right: rightStr, isComparison: true, logicalOp: item.op, opComments: item.opComments });
          continue;
        }
      }
      // Non-comparison leaf — format normally
      let formatted: string;
      if (parenthesized) {
        const prevIndent = this.indent;
        this.indent = indentLevel;
        formatted = this.appendBeforeLineComment('(' + this.formatNode(innerNode), ')');
        this.indent = prevIndent;
      } else {
        formatted = this.formatConditionLeaf(innerNode, indentLevel);
      }
      formattedItems.push({ left: formatted, op: '', right: '', isComparison: false, logicalOp: item.op, opComments: item.opComments });
    }

    // Find max total width (prefix + left-hand side) among comparison
    // expressions so that the comparison operators align vertically.
    // The first item uses initialPrefixWidth (e.g. width of "ON ") while
    // subsequent items use their logical operator prefix width (e.g. "AND ").
    // A multi-line left-hand side (e.g. a wrapped function call) is excluded:
    // its raw string length spans several lines, so it must neither set the
    // alignment column nor be padded to it — that would fling the operator far
    // to the right. Such operators simply follow their last line directly.
    let maxTotalWidth = 0;
    for (let i = 0; i < formattedItems.length; i++) {
      const item = formattedItems[i];
      if (item.isComparison && !item.left.includes('\n')) {
        const prefixWidth = i === 0 ? initialPrefixWidth : (item.logicalOp ? item.logicalOp.length + 1 : 0);
        const totalWidth = prefixWidth + item.left.length;
        if (totalWidth > maxTotalWidth) {
          maxTotalWidth = totalWidth;
        }
      }
    }

    // Build output
    const indent = this.indentStr(indentLevel);
    let result = '';
    for (let i = 0; i < formattedItems.length; i++) {
      const item = formattedItems[i];
      const prefixWidth = i === 0 ? initialPrefixWidth : (item.logicalOp ? item.logicalOp.length + 1 : 0);
      if (i > 0) {
        result += '\n' + (item.opComments ? item.opComments : '') + indent + this.kw(item.logicalOp) + ' ';
      }
      if (item.isComparison) {
        if (item.left.includes('\n')) {
          // Multi-line left side: operator follows its last line directly.
          result += item.left + ' ' + item.right;
        } else {
          const targetLeftWidth = maxTotalWidth - prefixWidth;
          const padded = item.left + ' '.repeat(Math.max(0, targetLeftWidth - item.left.length));
          result += padded + ' ' + item.right;
        }
      } else {
        result += item.left;
      }
    }
    return result;
  }

  /** Flatten an AND/OR chain into a list of leaf condition nodes. */
  private collectConditionChain(
    node: SqlNode,
    items: { node: SqlNode; op: string; opComments: string; parenthesized: boolean }[],
    indentLevel: number,
  ): void {
    const parenthesized = !!(node as any)._parenthesized;
    if (node.type === 'expression') {
      const expr = node as ExpressionNode;
      const opUpper = expr.operator.value.toUpperCase();
      if ((opUpper === 'AND' || opUpper === 'OR') && !parenthesized) {
        this.collectConditionChain(expr.left, items, indentLevel);
        const opComments = this.formatTokenLeadingComments(expr.operator, indentLevel);
        // For the right side, push with this logical op
        const rightItems: { node: SqlNode; op: string; opComments: string; parenthesized: boolean }[] = [];
        this.collectConditionChain(expr.right, rightItems, indentLevel);
        if (rightItems.length > 0) {
          rightItems[0].op = opUpper;
          rightItems[0].opComments = opComments;
          items.push(...rightItems);
        }
        return;
      }
    }
    items.push({ node, op: '', opComments: '', parenthesized });
  }

  /**
   * Lay out a keyword-led list clause (GROUP BY, ORDER BY, UPDATE SET).
   *
   * Comments around each item are handled the same way in every layout:
   * a comment after an item, or after the comma that follows it, goes at the
   * end of that item's line (after the comma, so it is never commented out),
   * and single-line block comments stay inline. With one item per line, a
   * comment on its own line before an item keeps its own line; in packed
   * layouts it moves to the end of the previous item's line. If an item has
   * a comment anywhere else, the clause falls back to one item per line.
   *
   * `inlineFirst` puts the first item on the keyword's line; `textIndent`
   * is the indent level items are formatted at (for multi-line items).
   */
  private formatListClause(
    keyword: string,
    keywordToken: Token | undefined,
    entries: { nodes: SqlNode[]; first?: Token; last?: Token; text: () => string }[],
    bi: number,
    inlineFirst: boolean,
    textIndent: number = bi + 1,
  ): string[] {
    const indent = this.indentStr(bi);
    const clauseIndent = this.indentStr(bi + 1);
    const movable = entries.every(e => !this.hasCommentsExcept(e.nodes, e.first, e.last));
    const mode = movable ? this.packMode(this.config.lists.placeSubsequentItemsOnNewLines) : 'always';

    // A comment after the keyword ends the keyword's line.
    let head = indent + keyword;
    const kwComment = keywordToken?.trailingComment;
    if (kwComment && !this.emittedComments.has(kwComment)) {
      this.emittedComments.add(kwComment);
      head += ' ' + kwComment.value;
      inlineFirst = false;
    }

    const take = (c: Token | undefined, into: string[]) => {
      if (c && !this.emittedComments.has(c)) {
        this.emittedComments.add(c);
        into.push(c.value);
      }
    };
    const n = entries.length;
    const ownLine: string[] = entries.map(() => '');
    const endOfLine: string[][] = entries.map(() => []);
    const texts: string[] = [];
    const savedIndent = this.indent;
    this.indent = textIndent;
    entries.forEach((e, i) => {
      // The comment after the preceding comma comes first in source order.
      if (e.first && i > 0) take(e.first._commaComment, endOfLine[i - 1]);
      if (mode === 'always') {
        // formatLeadingComments indents with this.indent: use the clause indent.
        this.indent = bi + 1;
        ownLine[i] = this.formatLeadingComments(e.nodes[0]).replace(/\n$/, '');
        this.indent = textIndent;
      } else if (e.first) {
        for (const c of e.first.leadingComments ?? []) take(c, endOfLine[Math.max(0, i - 1)]);
      }
      const inline: string[] = [];
      if (e.last) {
        for (const c of [e.last.trailingComment, ...(e.last.trailingComments ?? [])]) {
          if (c && !this.emittedComments.has(c)) {
            this.emittedComments.add(c);
            (c.value.startsWith('/*') && !c.value.includes('\n') ? inline : endOfLine[i]).push(c.value);
          }
        }
      }
      const text = e.text();
      texts.push((inline.length ? text + ' ' + inline.join(' ') : text) + (i < n - 1 ? ',' : ''));
    });
    this.indent = savedIndent;

    if (inlineFirst && ownLine[0]) inlineFirst = false;
    const contIndent = inlineFirst && this.config.lists.alignSubsequentItemsWithFirstItem
      ? ' '.repeat(head.length + 1)
      : clauseIndent;

    if (mode !== 'always') {
      if (inlineFirst) return this.packItems(head, texts, contIndent, mode, endOfLine);
      return [head, ...this.packItems(clauseIndent, texts, clauseIndent, mode, endOfLine)];
    }

    const lines: string[] = [];
    if (!inlineFirst) lines.push(head);
    texts.forEach((t, i) => {
      if (ownLine[i]) lines.push(ownLine[i]);
      const body = endOfLine[i].length ? t + ' ' + endOfLine[i].join(' ') : t;
      if (i === 0 && inlineFirst) lines.push(head + ' ' + body);
      else lines.push((i === 0 ? clauseIndent : contIndent) + body);
    });
    return lines;
  }

  // --- GROUP BY ---

  formatGroupBy(node: GroupByNode, baseIndent?: number): string {
    const bi = baseIndent ?? this.indent;
    return this.formatListClause(
      this.kw('GROUP') + ' ' + this.kw('BY'),
      node.tokens[node.tokens.length - 1],
      node.items.map(it => ({
        nodes: [it],
        first: this.getFirstToken(it),
        last: this.getLastToken(it),
        text: () => this.formatNode(it),
      })),
      bi,
      this.inlineClause(this.config.dml.listItems.placeGroupByAndOrderByOnNewLine),
    ).join('\n');
  }

  // --- ORDER BY ---

  formatOrderBy(node: OrderByNode, baseIndent?: number, inline?: boolean): string {
    if (inline) {
      const items = node.items.map(i => {
        let s = this.formatNode(i.expr);
        if (i.direction) s += ' ' + this.kw(i.direction.value);
        return s;
      });
      let s = this.kw('ORDER') + ' ' + this.kw('BY') + ' ' + items.join(', ');
      if (node.offset) {
        s += ' ' + this.kw('OFFSET') + ' ' + this.formatNode(node.offset.value) + ' ' + this.kw(node.offset.rowsToken.value);
      }
      if (node.fetch) {
        s += ' ' + this.kw('FETCH') + ' ' + this.kw(node.fetch.nextToken.value) + ' ' + this.formatNode(node.fetch.value) + ' ' + this.kw(node.fetch.rowsToken.value) + ' ' + this.kw('ONLY');
      }
      return s;
    }
    const bi = baseIndent ?? this.indent;
    const indent = this.indentStr(bi);
    const lines = this.formatListClause(
      this.kw('ORDER') + ' ' + this.kw('BY'),
      node.tokens[node.tokens.length - 1],
      node.items.map(it => ({
        nodes: [it.expr],
        first: this.getFirstToken(it.expr),
        // A comment before ASC/DESC can't move; only one after the item can.
        last: it.direction && !it.direction.leadingComments?.length ? it.direction
          : it.direction ? undefined : this.getLastToken(it.expr),
        text: () => this.formatNode(it.expr) + (it.direction ? ' ' + this.kw(it.direction.value) : ''),
      })),
      bi,
      this.inlineClause(this.config.dml.listItems.placeGroupByAndOrderByOnNewLine),
    );
    if (node.offset) {
      const offsetComments = this.formatLeadingComments(node.offset.value);
      if (offsetComments) lines.push(offsetComments.replace(/\n$/, ''));
      lines.push(indent + this.kw('OFFSET') + ' ' + this.formatNode(node.offset.value) + ' ' + this.kw(node.offset.rowsToken.value));
    }
    if (node.fetch) {
      const fetchComments = this.formatLeadingComments(node.fetch.value);
      if (fetchComments) lines.push(fetchComments.replace(/\n$/, ''));
      lines.push(indent + this.kw('FETCH') + ' ' + this.kw(node.fetch.nextToken.value) + ' ' + this.formatNode(node.fetch.value) + ' ' + this.kw(node.fetch.rowsToken.value) + ' ' + this.kw('ONLY'));
    }
    return lines.join('\n');
  }

  // --- HAVING ---

  formatHaving(node: HavingNode, baseIndent?: number): string {
    const bi = baseIndent ?? this.indent;
    const indent = this.indentStr(bi);
    const clauseIndent = this.indentStr(bi + 1);
    const savedIndent = this.indent;
    this.indent = bi + 1;
    const comments = this.formatLeadingComments(node.condition);
    this.indent = savedIndent;
    if (this.inlineClause(this.config.dml.listItems.placeWhereConditionOnNewLine) &&
        !comments && !this.tokenHasComments(node.token)) {
      const head = indent + this.kw('HAVING') + ' ';
      return head + this.formatCondition(node.condition, bi + 1, head.length);
    }
    if (this.shouldPackCondition(node.condition)) {
      return indent + this.kw('HAVING') + '\n' + (comments || '') + clauseIndent + this.formatCondition(node.condition, bi + 1);
    }
    return indent + this.kw('HAVING') + '\n' + (comments || '') + clauseIndent + this.formatNode(node.condition);
  }

  // --- INSERT ---

  private formatInsert(node: InsertNode): string {
    const indent = this.indentStr();
    const clauseIndent = this.indentStr(this.indent + 1);

    // Try collapse (skip if any node has comments)
    if (this.config.dml.collapseShortStatements && !this.nodeHasComments(node)) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseInsert(node);
      if (collapsed !== null && collapsed.length <= this.config.dml.collapseStatementsShorterThan) {
        return indent + collapsed;
      }
      this.restoreEmittedComments(saved);
    }

    const lines: string[] = [];

    let insertLine = indent + this.kw('INSERT');
    if (node.intoToken) insertLine += ' ' + this.kw('INTO');
    insertLine += ' ' + this.formatNode(node.target);
    lines.push(insertLine);

    if (node.columns) {
      lines.push(indent + '(');
      const colLines: string[] = [];
      for (let i = 0; i < node.columns.length; i++) {
        const c = node.columns[i];
        const firstToken = this.getFirstToken(c)!;
        const comments = this.formatTokenLeadingComments(firstToken, this.indent + 1);
        const commaComment = i < node.columns.length - 1 && node.columns[i + 1]
          ? this.getCommaComment(node.columns[i + 1])
          : '';
        const comma = i < node.columns.length - 1 ? ',' + commaComment : '';
        colLines.push(comments + clauseIndent + this.formatNode(c) + comma);
      }
      lines.push(colLines.join('\n'));
      lines.push(indent + ')');
    }

    if (node.values) {
      lines.push(indent + this.kw('VALUES'));
      for (let ri = 0; ri < node.values.rows.length; ri++) {
        const rowEntry = node.values.rows[ri];
        const row = rowEntry.values;
        const rowComma = ri < node.values.rows.length - 1 ? ',' : '';

        // Emit leading comments on the row's opening paren (e.g. a commented-out row)
        const rowComments = this.formatTokenLeadingComments(rowEntry.openParen, this.indent);
        if (rowComments) lines.push(rowComments.trimEnd());

        const hasComments = row.some(v => (v as any)._trailingComment);
        if (hasComments) {
          // Format each value on its own line with comments
          const formatted = row.map(v => ({
            text: this.formatNode(v),
            comment: (v as any)._trailingComment as Token | undefined,
          }));

          // Compute alignment width for comments
          let alignWidth = 0;
          if (this.config.lists.alignComments) {
            for (let i = 0; i < formatted.length; i++) {
              const suffix = i < formatted.length - 1 ? ',' : '';
              const lineLen = formatted[i].text.length + suffix.length;
              if (formatted[i].comment && lineLen > alignWidth) alignWidth = lineLen;
            }
          }

          lines.push(indent + '(');
          for (let i = 0; i < formatted.length; i++) {
            const comma = i < formatted.length - 1 ? ',' : '';
            let valueLine = clauseIndent + formatted[i].text + comma;
            if (formatted[i].comment) {
              if (this.config.lists.alignComments && alignWidth > 0) {
                const contentLen = formatted[i].text.length + comma.length;
                const pad = alignWidth - contentLen;
                if (pad > 0) valueLine += ' '.repeat(pad);
              }
              valueLine += ' ' + formatted[i].comment!.value;
            }
            lines.push(valueLine);
          }
          lines.push(indent + ')' + rowComma);
        } else {
          lines.push(indent + '(' + row.map(v => this.formatNode(v)).join(', ') + ')' + rowComma);
        }
      }
    }

    if (node.select) {
      // Pass semicolon trailing comment to the SELECT so it can be included in comment alignment
      if ((node as any)._semicolonTrailingComment) {
        (node.select as any)._semicolonTrailingComment = (node as any)._semicolonTrailingComment;
        (node as any)._semicolonTrailingComment = undefined;
      }
      // Pass _hasSemicolon so SELECT knows a semicolon will follow the last column
      if ((node as any)._hasSemicolon) {
        (node.select as any)._hasSemicolon = true;
      }
      lines.push(this.formatSelect(node.select));
      // If the SELECT handled the semicolon (for alignment), mark INSERT as handled too
      if ((node.select as any)._semicolonHandled) {
        (node as any)._hasSemicolon = false;
        (node as any)._semicolonHandled = true;
      }
    }

    if (node.exec) {
      lines.push(indent + this.formatNode(node.exec));
    }

    return lines.join('\n');
  }

  private collapseInsert(node: InsertNode): string | null {
    let s = this.kw('INSERT');
    if (node.intoToken) s += ' ' + this.kw('INTO');
    s += ' ' + this.formatNode(node.target);
    if (node.columns) {
      s += ' (' + node.columns.map(c => this.formatNode(c)).join(', ') + ')';
    }
    if (node.values) {
      if (node.values.rows.length !== 1) return null; // multi-row VALUES don't collapse
      const rowEntry = node.values.rows[0];
      // Skip collapse if row has leading comments or any value has trailing comments
      if (rowEntry.openParen.leadingComments?.length) return null;
      if (rowEntry.values.some(v => (v as any)._trailingComment)) return null;
      s += ' ' + this.kw('VALUES') + ' (' + rowEntry.values.map(v => this.formatNode(v)).join(', ') + ')';
    }
    if (node.select) {
      if (this.nodeHasComments(node.select)) return null;
      s += ' ' + this.collapseSelect(node.select);
    }
    if (node.exec) {
      s += ' ' + this.formatNode(node.exec);
    }
    return s;
  }

  // --- UPDATE ---

  private formatUpdate(node: UpdateNode): string {
    const indent = this.indentStr();
    const clauseIndent = this.indentStr(this.indent + 1);

    // Try collapse (skip if any node has comments)
    if (this.config.dml.collapseShortStatements && !this.nodeHasComments(node)) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseUpdate(node);
      if (collapsed.length <= this.config.dml.collapseStatementsShorterThan) {
        return indent + collapsed;
      }
      this.restoreEmittedComments(saved);
    }

    const lines: string[] = [];

    lines.push(indent + this.kw('UPDATE') + ' ' + this.formatNode(node.target));
    lines.push(...this.formatListClause(
      this.kw('SET'),
      node.setToken,
      node.assignments.map(a => ({
        nodes: [a.column, a.value],
        first: this.getFirstToken(a.column),
        last: this.getLastToken(a.value),
        text: () => this.formatNode(a.column) + ' = ' + this.formatNode(a.value),
      })),
      this.indent,
      this.packMode(this.config.lists.placeSubsequentItemsOnNewLines) !== 'always' &&
        this.config.lists.placeFirstItemOnNewLine !== 'always',
      this.indent,
    ));

    if (node.from) {
      lines.push(indent + this.kw('FROM') + ' ' + this.formatNode(node.from.source));
      for (const join of node.from.joins) {
        lines.push(this.formatJoin(join, this.indent));
      }
    }
    if (node.where) {
      lines.push(this.formatWhere(node.where));
    }

    return lines.join('\n');
  }

  private collapseUpdate(node: UpdateNode): string {
    let s = this.kw('UPDATE') + ' ' + this.formatNode(node.target);
    s += ' ' + this.kw('SET') + ' ' + node.assignments.map(a =>
      this.formatNode(a.column) + ' = ' + this.formatNode(a.value)
    ).join(', ');
    if (node.from) {
      s += ' ' + this.kw('FROM') + ' ' + this.formatNode(node.from.source);
      for (const j of node.from.joins) {
        s += ' ' + this.collapseJoin(j);
      }
    }
    if (node.where) {
      s += ' ' + this.kw('WHERE') + ' ' + this.formatNode(node.where.condition);
    }
    return s;
  }

  // --- DELETE ---

  private formatDelete(node: DeleteNode): string {
    const indent = this.indentStr();
    let s = indent + this.kw('DELETE');
    if (node.fromToken) s += ' ' + this.kw('FROM');
    s += ' ' + this.formatNode(node.target);
    if (node.where) {
      s += '\n' + this.formatWhere(node.where);
    }
    return s;
  }

  // --- CTE ---

  private formatCTE(node: CteNode): string {
    const indent = this.indentStr();
    const cfg = this.config.cte;
    const nameIndent = cfg.indentName ? this.indentStr(this.indent + 1) : indent;
    const lines: string[] = [];

    for (let i = 0; i < node.ctes.length; i++) {
      const cte = node.ctes[i];

      // CTE name (with optional column list and AS)
      let namePart = this.tokenValueWithComments(cte.name);
      if (cte.columns) {
        const colList = '(' + cte.columns.map(c => this.tokenValueWithComments(c)).join(', ') + ')';
        if (cfg.placeColumnsOnNewLine) {
          namePart += '\n' + nameIndent + colList;
        } else {
          namePart += ' ' + colList;
        }
      }

      // AS keyword
      if (cfg.placeAsOnNewLine) {
        namePart += '\n' + indent + this.kw('AS');
      } else {
        namePart += ' ' + this.kw('AS');
      }

      // WITH/comma prefix + name placement
      if (i === 0) {
        if (cfg.placeNameOnNewLine) {
          lines.push(indent + this.kw('WITH'));
          lines.push(nameIndent + namePart);
        } else {
          lines.push(indent + this.kw('WITH') + ' ' + namePart);
        }
      } else {
        if (cfg.placeNameOnNewLine) {
          lines.push(nameIndent + namePart);
        } else {
          lines.push(indent + namePart);
        }
      }

      // CTE body parentheses
      lines.push(indent + '(');
      if (cfg.indentContents) {
        this.indent++;
        lines.push(this.formatNode(cte.query));
        this.indent--;
      } else {
        lines.push(this.formatNode(cte.query));
      }
      lines.push(indent + ')' + (i < node.ctes.length - 1 ? ',' : ''));
    }

    lines.push(this.formatNode(node.statement));
    return lines.join('\n');
  }

  // --- BEGIN/END ---

  private formatBeginEnd(node: BeginEndNode): string {
    const preserve = this.config.whitespace.newLines.preserveExistingEmptyLinesBetweenStatements;
    const indent = this.indentStr();
    const lines: string[] = [];
    const beginStr = node.modifier
      ? indent + this.kw('BEGIN') + ' ' + this.kw(node.modifier.value)
      : indent + this.kw('BEGIN');
    lines.push(beginStr);

    this.indent++;
    for (const stmt of node.statements) {
      const formatted = this.formatStatement(stmt);
      if (preserve && lines.length > 1 && this.hasPrecedingBlankLine(stmt)) {
        lines.push('');
      }
      lines.push(formatted);
    }
    this.indent--;

    const endComments = this.formatTokenLeadingComments(node.endToken, this.indent + 1);
    if (endComments) {
      if (preserve && node.endToken.precedingBlankLine) {
        lines.push('');
      }
      lines.push(endComments.replace(/\n$/, ''));
    }
    const endStr = node.endModifier
      ? indent + this.kw('END') + ' ' + this.kw(node.endModifier.value)
      : indent + this.kw('END');
    lines.push(endStr);
    return lines.join('\n');
  }

  private formatTryCatch(node: TryCatchNode): string {
    const tryFormatted = this.formatBeginEnd(node.tryBlock);
    const catchFormatted = this.formatBeginEnd(node.catchBlock);
    return tryFormatted + '\n' + catchFormatted;
  }

  // --- IF/ELSE ---

  private formatIfElse(node: IfElseNode): string {
    const indent = this.indentStr();
    const lines: string[] = [];
    const kwName = node.ifToken.value.toUpperCase() === 'WHILE' ? 'WHILE' : 'IF';

    // Try collapse (skip if any node has comments)
    if (this.config.controlFlow.collapseShortStatements && !this.nodeHasComments(node)) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseIfElse(node, kwName);
      if (collapsed.length <= this.config.controlFlow.collapseStatementsShorterThan) {
        return indent + collapsed;
      }
      this.restoreEmittedComments(saved);
    }

    lines.push(indent + this.kw(kwName) + ' ' + this.formatNode(node.condition));

    if (node.thenStatement.type === 'beginEnd') {
      lines.push(this.formatNode(node.thenStatement));
    } else {
      this.indent++;
      lines.push(this.formatStatement(node.thenStatement));
      this.indent--;
    }

    if (node.elseClause) {
      lines.push(indent + this.kw('ELSE'));
      if (node.elseClause.statement.type === 'beginEnd') {
        lines.push(this.formatNode(node.elseClause.statement));
      } else if (node.elseClause.statement.type === 'ifElse') {
        // ELSE IF on same line
        lines[lines.length - 1] = indent + this.kw('ELSE') + ' ' + this.formatStatement(node.elseClause.statement).trimStart();
      } else {
        this.indent++;
        lines.push(this.formatStatement(node.elseClause.statement));
        this.indent--;
      }
    }

    return lines.join('\n');
  }

  private collapseIfElse(node: IfElseNode, kwName: string): string {
    let s = this.kw(kwName) + ' ' + this.formatNode(node.condition) + ' ' + this.formatStatement(node.thenStatement).trim();
    if (node.elseClause) {
      s += ' ' + this.kw('ELSE') + ' ' + this.formatStatement(node.elseClause.statement).trim();
    }
    return s;
  }

  // --- DECLARE ---

  private formatDeclare(node: DeclareNode): string {
    const indent = this.indentStr();
    let nameWidth = 0;
    if (this.config.variables.alignDataTypesAndValues && node.variables.length > 1) {
      nameWidth = Math.max(...node.variables.map(v => v.name.value.length));
    }
    const vars = node.variables.map(v => {
      const name = nameWidth > 0 ? this.padToWidth(v.name.value, nameWidth) : v.name.value;
      const asPrefix = v.asToken ? this.kw('AS') + ' ' : '';
      // Table variable: DECLARE @t AS TABLE (columns...)
      if (v.tableColumns) {
        const baseIndent = this.indentStr();
        const colIndent = this.indentStr(this.indent + 1);
        let colNameWidth = 0;
        if (this.config.ddl.alignDataTypesAndConstraints && v.tableColumns.length > 1) {
          const saved = this.saveEmittedComments();
          colNameWidth = Math.max(...v.tableColumns.map(c => {
            if (c.type === 'columnDef') {
              return this.formatIdentifierPart((c as ColumnDefNode).name).length;
            }
            return 0;
          }));
          this.restoreEmittedComments(saved);
        }
        const colData = v.tableColumns.map(c => {
          const token = c.type === 'columnDef' ? (c as ColumnDefNode).name : (c as ConstraintNode).tokens[0];
          const comments = this.formatTokenLeadingComments(token, this.indent + 1);
          const commaComment = this.getTokenCommaComment(token);
          const line = c.type === 'constraint'
            ? colIndent + this.formatConstraint(c as ConstraintNode)
            : colIndent + this.formatColumnDef(c as ColumnDefNode, colNameWidth);
          return { str: comments ? comments.trimEnd() + '\n' + line : line, commaComment };
        });
        const colLines: string[] = [];
        for (let i = 0; i < colData.length; i++) {
          const suffix = i < colData.length - 1
            ? ',' + (colData[i + 1].commaComment || '')
            : '';
          colLines.push(colData[i].str + suffix);
        }
        let closeCommentStr = '';
        if (v.tableCloseParen) {
          const closeComments = this.formatTokenLeadingComments(v.tableCloseParen, this.indent + 1);
          if (closeComments) {
            closeCommentStr = '\n' + closeComments.trimEnd();
          }
        }
        return name + ' ' + asPrefix + this.kw('TABLE') + '\n' +
          baseIndent + '(\n' +
          colLines.join('\n') + closeCommentStr + '\n' +
          baseIndent + ')';
      }
      let s = name + ' ' + asPrefix + this.formatDataType(v.dataType);
      if (v.default) s += ' = ' + this.formatNode(v.default);
      return s;
    });

    if (vars.length === 1) {
      return indent + this.kw('DECLARE') + ' ' + vars[0];
    }

    return indent + this.kw('DECLARE') + '\n' +
      vars.map(v => this.indentStr(this.indent + 1) + v).join(',\n');
  }

  // --- SET ---

  private formatSet(node: SetNode): string {
    const indent = this.indentStr();
    if (node.isSpecial) {
      // Special SET options use space-separated keywords (not dot-joined identifiers)
      const fmtSpecialIdent = (n: SqlNode): string => {
        if (n.type === 'identifier') {
          return (n as IdentifierNode).parts.map(p => this.kw(p.value)).join(' ');
        }
        return this.formatNode(n);
      };
      let s = indent + this.kw('SET') + ' ' + fmtSpecialIdent(node.target);
      // SET IDENTITY_INSERT has a table name between target and value
      if ((node as any).tableName) {
        s += ' ' + this.formatNode((node as any).tableName);
      }
      s += ' ' + fmtSpecialIdent(node.value);
      return s;
    }
    const assignOp = node.assignOp ? node.assignOp.value : '=';
    const prefix = indent + this.kw('SET') + ' ' + this.formatNode(node.target) + ' ' + assignOp + ' ';
    const value = node.value.type === 'expression'
      ? this.wrapExpression(node.value, this.indent)
      : this.formatNode(node.value);
    return prefix + value;
  }

  // --- PRINT ---

  private formatPrint(node: PrintNode): string {
    const indent = this.indentStr();
    return indent + this.kw('PRINT') + ' ' + this.formatNode(node.expression);
  }

  // --- RETURN ---

  private formatReturn(node: ReturnNode): string {
    const indent = this.indentStr();
    if (node.expression) {
      return indent + this.kw('RETURN') + ' ' + this.formatNode(node.expression);
    }
    return indent + this.kw('RETURN');
  }

  // --- USE ---

  private formatUse(node: UseNode): string {
    const indent = this.indentStr();
    return indent + this.kw('USE') + ' ' + this.formatNode(node.database);
  }

  // --- THROW ---

  private formatThrow(node: ThrowNode): string {
    const indent = this.indentStr();
    if (!node.errorNumber) {
      return indent + this.kw('THROW');
    }
    let result = indent + this.kw('THROW') + ' ' + this.formatNode(node.errorNumber);
    if (node.message) {
      result += ', ' + this.formatNode(node.message);
    }
    if (node.state) {
      result += ', ' + this.formatNode(node.state);
    }
    return result;
  }

  // --- RAISERROR ---

  private formatRaiserror(node: RaiserrorNode): string {
    const indent = this.indentStr();
    const args = node.args.map(a => this.formatNode(a)).join(', ');
    let result = indent + this.kw('RAISERROR') + ' (' + args + ')';
    if (node.withOptions && node.withOptions.length > 0) {
      const parts: string[] = [];
      for (const t of node.withOptions) {
        if (t.type === TokenType.Comma) {
          parts[parts.length - 1] += ',';
        } else {
          parts.push(this.kw(t.value));
        }
      }
      result += ' ' + parts.join(' ');
    }
    return result;
  }

  // --- CURSOR statements ---

  private formatDeclareCursor(node: DeclareCursorNode): string {
    const indent = this.indentStr();
    let result = indent + this.kw('DECLARE') + ' ' + node.name.value;

    // Cursor options: INSENSITIVE, SCROLL, CURSOR, LOCAL, GLOBAL, etc.
    for (const opt of node.cursorOptions) {
      result += ' ' + this.kw(opt.value);
    }

    result += '\n' + indent + this.kw('FOR') + '\n';

    // Format the SELECT indented one level
    this.indent++;
    result += this.formatNode(node.select);
    this.indent--;

    if (node.forUpdate) {
      result += '\n' + indent + this.kw('FOR') + ' ' + this.kw(node.forUpdate.actionToken.value);
      if (node.forUpdate.ofColumns && node.forUpdate.ofColumns.length > 0) {
        result += ' ' + this.kw('OF') + ' ' + node.forUpdate.ofColumns.map(c => c.value).join(', ');
      }
    }

    return result;
  }

  private formatSetCursor(node: SetCursorNode): string {
    const indent = this.indentStr();
    let result = indent + this.kw('SET') + ' ' + this.formatNode(node.target) + ' = ';

    // CURSOR [options]
    result += node.cursorOptions.map(opt => this.kw(opt.value)).join(' ');

    result += '\n' + indent + this.kw('FOR') + '\n';

    // Format the SELECT indented one level
    this.indent++;
    result += this.formatNode(node.select);
    this.indent--;

    if (node.forUpdate) {
      result += '\n' + indent + this.kw('FOR') + ' ' + this.kw(node.forUpdate.actionToken.value);
      if (node.forUpdate.ofColumns && node.forUpdate.ofColumns.length > 0) {
        result += ' ' + this.kw('OF') + ' ' + node.forUpdate.ofColumns.map(c => c.value).join(', ');
      }
    }

    return result;
  }

  private formatCursorRef(global: Token | undefined, name: SqlNode): string {
    let result = '';
    if (global) result += this.kw('GLOBAL') + ' ';
    result += this.formatNode(name);
    return result;
  }

  private formatOpenCursor(node: OpenCursorNode): string {
    const indent = this.indentStr();
    return indent + this.kw('OPEN') + ' ' + this.formatCursorRef(node.global, node.name);
  }

  private formatCloseCursor(node: CloseCursorNode): string {
    const indent = this.indentStr();
    return indent + this.kw('CLOSE') + ' ' + this.formatCursorRef(node.global, node.name);
  }

  private formatDeallocateCursor(node: DeallocateCursorNode): string {
    const indent = this.indentStr();
    return indent + this.kw('DEALLOCATE') + ' ' + this.formatCursorRef(node.global, node.name);
  }

  // --- Transactions ---

  private formatTransaction(node: TransactionNode): string {
    let result = this.indentStr() + node.keywords.map(t => this.kwTokenWithComments(t)).join(' ');
    if (node.name) result += ' ' + this.tokenValueWithComments(node.name);
    if (node.withTokens?.length) {
      for (const t of node.withTokens) {
        if (t.type === TokenType.LeftParen) {
          result += ' (';
        } else if (t.type === TokenType.RightParen) {
          result = result.trimEnd() + ')';
        } else if (t.type === TokenType.Comma) {
          result = result.trimEnd() + ',';
        } else {
          if (!result.endsWith('(')) result += ' ';
          if (t.type === TokenType.Equals) {
            result += '=';
          } else if (t.type === TokenType.Word) {
            // Every word in the WITH clause is a keyword (MARK, DELAYED_DURABILITY, ON/OFF)
            const { prefix, suffix } = this.tokenComments(t);
            result += prefix + applyCase(t.value, this.config.casing.reservedKeywords) + suffix;
          } else {
            result += this.tokenValueWithComments(t);
          }
        }
      }
    }
    return result;
  }

  private formatFetchCursor(node: FetchCursorNode): string {
    const indent = this.indentStr();
    let result = indent + this.kw('FETCH');

    if (node.orientation) {
      result += ' ' + this.kw(node.orientation.value);
      if (node.orientationValue) {
        result += ' ' + this.formatNode(node.orientationValue);
      }
    }

    if (node.fromToken) {
      result += ' ' + this.kw('FROM');
    }

    result += ' ' + this.formatCursorRef(node.global, node.name);

    if (node.into) {
      result += ' ' + this.kw('INTO') + ' ' + node.into.variables.map(v => this.formatNode(v)).join(', ');
    }

    return result;
  }

  // --- CASE ---

  private isAndOrExpression(node: SqlNode): boolean {
    if (node.type !== 'expression') return false;
    const op = (node as ExpressionNode).operator.value.toUpperCase();
    return op === 'AND' || op === 'OR';
  }

  private formatCase(node: CaseNode): string {
    // Try collapse (skip if any node has comments)
    if (this.config.caseExpressions.collapseShortCaseExpressions && !this.nodeHasComments(node)) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseCase(node);
      const indentWidth = this.indent * this.tabStr.length;
      if (collapsed.length + indentWidth <= this.config.caseExpressions.collapseCaseExpressionsShorterThan) {
        return collapsed;
      }
      this.restoreEmittedComments(saved);
    }

    const parts: string[] = [];
    let caseLine = this.kw('CASE');
    if (node.inputExpr) caseLine += ' ' + this.formatNode(node.inputExpr);
    parts.push(caseLine);

    const whenIndent = this.indentStr(this.indent + 1);
    const thenAlignment = this.config.caseExpressions.thenAlignment;
    let thenIndent: string;
    if (thenAlignment === 'toWhen') {
      thenIndent = whenIndent;
    } else {
      // 'indentedFromWhen' or default
      thenIndent = whenIndent + this.tabStr;
    }
    const wrapEnabled = this.config.whitespace.wrapLongLines;
    const maxLineLen = this.config.whitespace.wrapLinesLongerThan;
    const resultIndent = thenIndent + this.tabStr;
    // Compute result indent level for wrapExpression
    const resultIndentLevel = thenAlignment === 'toWhen'
      ? this.indent + 2
      : this.indent + 3;

    for (const wc of node.whenClauses) {
      let whenLine = whenIndent + this.kw('WHEN') + ' ' + this.formatNode(wc.condition);

      // Wrap long WHEN conditions with AND/OR onto multiple lines
      if (wrapEnabled && whenLine.length > maxLineLen && this.isAndOrExpression(wc.condition)) {
        const condIndentLevel = this.indent + 2;
        const whenPrefix = this.kw('WHEN') + ' ';
        const condFormatted = this.config.operators.comparison.align
          ? this.formatConditionAligned(wc.condition, condIndentLevel, whenPrefix.length)
          : this.formatCondition(wc.condition, condIndentLevel);
        whenLine = whenIndent + whenPrefix + condFormatted;
      }

      const resultStr = this.formatNode(wc.result);
      if (this.config.caseExpressions.placeThenOnNewLine) {
        parts.push(whenLine);
        const thenLine = thenIndent + this.kw('THEN') + ' ' + resultStr;
        if (wrapEnabled && thenLine.length > maxLineLen) {
          parts.push(thenIndent + this.kw('THEN'));
          const wrappedResult = this.wrapExpression(wc.result, resultIndentLevel);
          parts.push(resultIndent + wrappedResult);
        } else {
          parts.push(thenLine);
        }
      } else {
        const fullLine = whenLine + ' ' + this.kw('THEN') + ' ' + resultStr;
        if (wrapEnabled && fullLine.length > maxLineLen) {
          // Put THEN on new line, and possibly the result on another
          parts.push(whenLine);
          const thenLine = thenIndent + this.kw('THEN') + ' ' + resultStr;
          if (thenLine.length > maxLineLen) {
            parts.push(thenIndent + this.kw('THEN'));
            const wrappedResult = this.wrapExpression(wc.result, resultIndentLevel);
            parts.push(resultIndent + wrappedResult);
          } else {
            parts.push(thenLine);
          }
        } else {
          parts.push(fullLine);
        }
      }
    }

    if (node.elseClause) {
      const elseResultStr = this.formatNode(node.elseClause.result);
      const elseLine = whenIndent + this.kw('ELSE') + ' ' + elseResultStr;
      if (wrapEnabled && elseLine.length > maxLineLen) {
        // Mirror THEN handling: ELSE on its own line, result wrapped beneath it
        parts.push(whenIndent + this.kw('ELSE'));
        const wrappedResult = this.wrapExpression(node.elseClause.result, resultIndentLevel);
        parts.push(resultIndent + wrappedResult);
      } else {
        parts.push(elseLine);
      }
    }

    parts.push(this.indentStr() + this.kw('END'));
    return parts.join('\n');
  }

  private collapseCase(node: CaseNode): string {
    let s = this.kw('CASE');
    if (node.inputExpr) s += ' ' + this.formatNode(node.inputExpr);
    for (const wc of node.whenClauses) {
      s += ' ' + this.kw('WHEN') + ' ' + this.formatNode(wc.condition) + ' ' + this.kw('THEN') + ' ' + this.formatNode(wc.result);
    }
    if (node.elseClause) s += ' ' + this.kw('ELSE') + ' ' + this.formatNode(node.elseClause.result);
    s += ' ' + this.kw('END');
    return s;
  }

  // --- Expressions ---

  /**
   * Format an expression, wrapping at operator boundaries if the inline
   * result would exceed the configured max line length at the given indent.
   */
  private wrapExpression(node: SqlNode, indentLevel: number): string {
    // Format at the target indent level so any nested construct that expands
    // (e.g. a long function call) lays out its contents relative to where the
    // expression actually sits, not the ambient indent.
    const inline = this.formatNode(node, indentLevel);
    const indentWidth = indentLevel * this.tabStr.length;
    // Use last line length for multi-line results (e.g. expanded function calls)
    const effectiveLength = inline.includes('\n')
      ? this.lastLineLength(inline)
      : inline.length + indentWidth;
    if (!this.config.whitespace.wrapLongLines ||
        effectiveLength <= this.config.whitespace.wrapLinesLongerThan) {
      return inline;
    }
    // Try to split at the top-level operator
    if (node.type === 'expression') {
      const expr = node as ExpressionNode;

      // Assignment whose right side is an expandable construct (e.g.
      // `@var = COALESCE(...)`): keep `left = ` on the first line and expand
      // the right operand, rather than breaking before `=` and leaving the
      // operator dangling at the left operand's indent. We expand the right
      // operand by temporarily shrinking the wrap threshold by the prefix
      // width so its own expansion decision accounts for `left = `.
      if (expr.operator.value === '=' && !this.tokenHasComments(expr.operator) &&
          (expr.right.type === 'functionCall' || expr.right.type === 'parenGroup')) {
        const leftStr = this.maybeParenthesize(expr.left, this.formatNode(expr.left));
        const opStr = this.tokenValue(expr.operator);
        const prefix = leftStr + ' ' + opStr + ' ';
        const savedThreshold = this.config.whitespace.wrapLinesLongerThan;
        (this.config.whitespace as any).wrapLinesLongerThan = Math.max(0, savedThreshold - prefix.length);
        const rightStr = this.maybeParenthesize(expr.right, this.formatNode(expr.right, indentLevel));
        (this.config.whitespace as any).wrapLinesLongerThan = savedThreshold;
        const firstLineLen = prefix.length + this.lastLineLength(rightStr.split('\n')[0]) + indentLevel * this.tabStr.length;
        // Use this form when the right operand expanded, or when keeping it
        // inline still fits; otherwise fall through to the operator break.
        if (rightStr.includes('\n') || firstLineLen <= savedThreshold) {
          return prefix + rightStr;
        }
      }

      const left = this.maybeParenthesize(expr.left, this.wrapExpression(expr.left, indentLevel));
      const right = this.maybeParenthesize(expr.right, this.wrapExpression(expr.right, indentLevel));
      const op = this.tokenValue(expr.operator);
      const indent = this.indentStr(indentLevel);
      // Emit leading comments on the right operand (e.g. comment between + and next value)
      const rightToken = this.getFirstToken(expr.right);
      const rightComments = rightToken ? this.formatTokenLeadingComments(rightToken, indentLevel) : '';
      return left + '\n' + rightComments + indent + op + ' ' + right;
    }
    // Re-format non-expression nodes at the correct indent level so they can
    // make proper expansion decisions (e.g. function calls that need to expand)
    const reformatted = this.formatNode(node, indentLevel);
    if (reformatted !== inline) return reformatted;
    return inline;
  }

  /** Wrap a formatted child expression in parens if it was parenthesized in the source. */
  private maybeParenthesize(child: SqlNode, formatted: string): string {
    if ((child as any)._parenthesized) {
      return '(' + formatted + ')';
    }
    return formatted;
  }

  private formatExpression(node: ExpressionNode): string {
    // Emit leading comments on the operator token (e.g. comment before AND)
    const opComments = this.formatTokenLeadingComments(node.operator);
    // Emit leading comments on the right operand (e.g. comment between + and next value)
    const rightToken = this.getFirstToken(node.right);
    const rightComments = rightToken ? this.formatTokenLeadingComments(rightToken) : '';
    // Clear them so they don't get emitted again by child formatters
    let savedComments: any[] | undefined;
    if (rightComments && rightToken) {
      savedComments = rightToken.leadingComments;
      rightToken.leadingComments = undefined;
    }

    const hasComments = !!(opComments || rightComments);

    // When comments force a line break, wrap the left child independently
    // so each segment between comments is wrapped within the line limit
    const left = hasComments && this.config.whitespace.wrapLongLines
      ? this.maybeParenthesize(node.left, this.wrapExpression(node.left, this.indent))
      : this.maybeParenthesize(node.left, this.formatNode(node.left));
    const right = this.maybeParenthesize(node.right, this.formatNode(node.right));
    const op = this.tokenValue(node.operator);

    // Handle unary (empty left)
    if (left === '') return op + right;

    const opUpper = node.operator.value.toUpperCase();

    // If there are comments on either the operator or the right operand, force a line break
    const commentStr = (opComments || '') + (rightComments || '');

    // Format operator with optional leading comments
    const opPrefix = hasComments
      ? '\n' + commentStr + this.indentStr()
      : ' ';

    let result: string;

    // Special: IS, IS NOT, LIKE, NOT LIKE
    if (opUpper === 'IS' || opUpper === 'IS NOT' || opUpper === 'LIKE' || opUpper.startsWith('NOT ')) {
      result = `${left}${opPrefix}${this.kw(opUpper)} ${right}`;
      if (node.escape) {
        result += ` ${this.kw('ESCAPE')} ${this.formatNode(node.escape.value)}`;
      }
    }
    // Comparison and arithmetic operators — add spaces around them
    else if (this.config.operators.comparison.addSpacesAroundComparisonOperators &&
        ['=', '<', '>', '<=', '>=', '<>', '!='].includes(node.operator.value)) {
      if (hasComments) result = `${left}${opPrefix}${op} ${right}`;
      else result = `${left} ${op} ${right}`;
    }
    else if (this.config.operators.comparison.addSpacesAroundArithmeticOperators &&
        ['+', '-', '*', '/', '%'].includes(node.operator.value)) {
      if (hasComments) result = `${left}${opPrefix}${op} ${right}`;
      else result = `${left} ${op} ${right}`;
    }
    // AND/OR at top level
    else if (opUpper === 'AND' || opUpper === 'OR') {
      result = `${left}${opPrefix}${this.kw(opUpper)} ${right}`;
    }
    else if (hasComments) {
      result = `${left}${opPrefix}${op} ${right}`;
    }
    else {
      result = `${left} ${op} ${right}`;
    }

    // Restore comments in case node is re-formatted (e.g. by wrapExpression)
    if (savedComments && rightToken) {
      rightToken.leadingComments = savedComments;
    }

    return result;
  }

  // --- Function calls ---

  private formatFunctionCall(node: FunctionCallNode): string {
    const name = this.formatNode(node.name);

    // Comments between arguments. Take them before formatting so the
    // arguments don't print them inline (a `--` comment printed inline would
    // comment out the rest of the call). Per argument:
    //  - inlineAfter: single-line block comments right after the argument
    //  - commaBefore: a single-line block comment after the preceding comma
    //  - endOfLine: line comments (after the argument, or after the comma
    //    that follows it) — these force one argument per line
    const n = node.args.length;
    const inlineAfter: string[][] = node.args.map(() => []);
    const commaBefore: string[][] = node.args.map(() => []);
    const endOfLine: string[][] = node.args.map(() => []);
    const isInline = (c: string) => c.startsWith('/*') && !c.includes('\n');
    node.args.forEach((a, i) => {
      const first = this.getFirstToken(a);
      const cc = first?._commaComment;
      if (i > 0 && cc && !this.emittedComments.has(cc)) {
        this.emittedComments.add(cc);
        (isInline(cc.value) ? commaBefore[i] : endOfLine[i - 1]).push(cc.value);
      }
      for (const c of this.takeTrailingComments(a)) {
        (isInline(c) ? inlineAfter[i] : endOfLine[i]).push(c);
      }
    });
    const hasLineComments = endOfLine.some(c => c.length > 0);
    const withComments = (formatted: string, i: number) => {
      let out = commaBefore[i].length ? commaBefore[i].join(' ') + ' ' + formatted : formatted;
      if (inlineAfter[i].length) out += ' ' + inlineAfter[i].join(' ');
      return out;
    };

    const formattedArgs = node.args.map((a, i) => withComments(this.isUsingKeywordArg(a)
      ? applyCase((a as RawTokenNode).token.value, this.config.casing.reservedKeywords)
      : this.formatNode(a), i));

    // Build inline string: use space (not comma) before AS keyword args (CAST/TRY_CAST/PARSE/TRY_PARSE etc.)
    const inlineParts: string[] = [];
    for (let i = 0; i < formattedArgs.length; i++) {
      if (i === 0) {
        inlineParts.push(formattedArgs[i]);
      } else if (this.isAsKeywordArg(node.args[i]) || this.isAsKeywordArg(node.args[i - 1])) {
        inlineParts.push(' ' + formattedArgs[i]);
      } else {
        inlineParts.push(', ' + formattedArgs[i]);
      }
    }
    const inline = `${name}(${inlineParts.join('')})`;

    // Check if the inline version exceeds the wrap limit or any arg is multi-line
    const indentWidth = this.indent * this.tabStr.length;
    const hasCloseComments = node.closeComments?.length;
    // Account for suffixes (WITHIN GROUP, OVER, alias) that add to the line length
    let suffixLength = 0;
    if (node.withinGroup) {
      const wg = node.withinGroup;
      suffixLength += 1 + wg.tokens[0].value.length + 1 + wg.tokens[1].value.length +
        2 + this.formatOrderBy(wg.orderBy, undefined, true).length + 1;
    }
    if (node.overClause) suffixLength += 1 + this.formatOverClause(node.overClause).length;
    const needsExpand = hasCloseComments || hasLineComments ||
      formattedArgs.some(a => a.includes('\n')) ||
      (this.config.whitespace.wrapLongLines &&
       inline.length + indentWidth + suffixLength > this.config.whitespace.wrapLinesLongerThan &&
       node.args.length > 1);

    let result: string;
    if (needsExpand) {
      const innerIndent = this.indentStr(this.indent + 1);
      const outerIndent = this.indentStr(this.indent);
      // Re-format args at the inner indent level so nested constructs align
      const expanded = node.args.map((a, i) => {
        let formatted = this.isUsingKeywordArg(a)
          ? applyCase((a as RawTokenNode).token.value, this.config.casing.reservedKeywords)
          : this.formatNode(a, this.indent + 1);
        // Wrap long expression arguments
        if (a.type === 'expression') {
          formatted = this.wrapExpression(a, this.indent + 1);
        }
        formatted = withComments(formatted, i);
        // No comma before/after AS/USING keyword args
        const useComma = i < n - 1 &&
          !this.isAsKeywordArg(node.args[i + 1]) && !this.isAsKeywordArg(a);
        const comma = useComma ? ',' : '';
        // First line needs innerIndent; subsequent lines already have absolute indentation
        const lines = (innerIndent + formatted).split('\n');
        lines[lines.length - 1] += comma;
        if (endOfLine[i].length) lines[lines.length - 1] += ' ' + endOfLine[i].join(' ');
        return lines.join('\n');
      });
      const closeCommentStr = this.formatCloseComments(node.closeComments, this.indent);
      result = `${name}(\n${expanded.join('\n')}${closeCommentStr}\n${outerIndent})`;
    } else {
      result = inline;
    }

    // WITHIN GROUP (ORDER BY ...) clause
    if (node.withinGroup) {
      const wg = node.withinGroup;
      result += ' ' + this.kw(wg.tokens[0].value) + ' ' + this.kw(wg.tokens[1].value) +
        ' (' + this.formatOrderBy(wg.orderBy, undefined, true) + ')';
    }

    // OVER clause: SUM(...) OVER (PARTITION BY ...)
    if (node.overClause) {
      result += ' ' + this.formatOverClause(node.overClause);
    }

    // Table-valued function alias (e.g., OPENJSON(...) AS [w])
    const alias = node.alias;
    if (alias) {
      if (alias.asToken) {
        result += ' ' + this.kw(alias.asToken.value) + ' ' + this.formatIdentifierPartWithComments(alias.name);
      } else {
        result += ' ' + this.formatIdentifierPartWithComments(alias.name);
      }
    }

    return result;
  }

  /** Format an OVER clause, e.g. OVER (PARTITION BY col ORDER BY col) */
  private formatOverClause(node: SqlNode): string {
    if (node.type === 'parenGroup') {
      const pg = node as ParenGroupNode;
      // First element is the OVER keyword rawToken, rest is the clause content
      // Build output by joining keywords with space and expressions with commas
      let result = this.kw('OVER') + ' (';
      let first = true;
      // Once a window-frame keyword (ROWS/RANGE/GROUPS) is seen, the remaining
      // tokens form a frame clause (e.g. BETWEEN UNBOUNDED PRECEDING AND
      // CURRENT ROW), never a comma-separated list — join them with spaces.
      let inFrame = false;
      for (let i = 1; i < pg.inner.length; i++) {
        const n = pg.inner[i];
        const isFrameKeyword = n.type === 'rawToken' && /^(ROWS|RANGE|GROUPS)\b/i.test((n as RawTokenNode).token.value);
        const isKeyword = isFrameKeyword || (n.type === 'rawToken' && /^(PARTITION BY|ORDER BY)\b/i.test((n as RawTokenNode).token.value));
        if (isFrameKeyword) inFrame = true;
        // Sort-direction / null-ordering modifiers belong to the preceding
        // expression, not a new list item — join them with a space, not a comma.
        const isSortModifier = n.type === 'rawToken' && /^(ASC|DESC|NULLS|FIRST|LAST)$/i.test((n as RawTokenNode).token.value);
        if (isKeyword) {
          if (!first) result += ' ';
          result += this.kw((n as RawTokenNode).token.value.toUpperCase());
        } else {
          if (!first && !isKeywordAt(pg.inner, i - 1) && !isSortModifier && !inFrame) {
            result += ', ';
          } else {
            if (!first) result += ' ';
          }
          result += isSortModifier ? this.kw((n as RawTokenNode).token.value.toUpperCase()) : this.formatNode(n);
        }
        first = false;
      }
      result += ')';
      return result;
    }
    return this.formatNode(node);
  }

  /** Check if a function arg is the AS/USING keyword (used in CAST/TRY_PARSE etc.) */
  private isAsKeywordArg(node: SqlNode): boolean {
    if (node.type !== 'rawToken') return false;
    const value = (node as RawTokenNode).token.value.toUpperCase();
    return value === 'AS' || value === 'USING';
  }

  /** USING in PARSE/TRY_PARSE isn't a reserved word, so case it as a keyword here */
  private isUsingKeywordArg(node: SqlNode): boolean {
    return node.type === 'rawToken' &&
      (node as RawTokenNode).token.value.toUpperCase() === 'USING';
  }

  // --- Data types ---

  /**
   * Format a data type node (e.g. INT, VARCHAR(50)), applying bracket
   * enclosure per the dataTypes.encloseDataTypes config.
   */
  private formatDataType(node: SqlNode): string {
    // Datatype with precision/scale, e.g. VARCHAR(50), DECIMAL(10, 2), [varchar](50)
    if (node.type === 'functionCall') {
      const fn = node as FunctionCallNode;
      const nameToken = (fn.name as IdentifierNode).parts[0];
      if (nameToken) {
        const name = this.formatDataTypeName(nameToken);
        const args = fn.args.map(a => this.formatNode(a)).join(', ');
        return `${name}(${args})`;
      }
    }

    // Simple datatype, e.g. INT, [datetime]
    if (node.type === 'identifier') {
      const id = node as IdentifierNode;
      if (id.parts.length === 1) {
        return this.formatDataTypeName(id.parts[0]);
      }
    }

    // Fallback for any other shape (e.g. RawTokenNode): format then apply
    // bracket enclosure via string manipulation.
    const mode = this.config.dataTypes.encloseDataTypes;
    const formatted = this.formatNode(node);

    if (mode === 'asis') return formatted;

    if (mode === 'withBrackets') {
      // VARCHAR(50) → [VARCHAR](50), INT → [INT]
      // The formatted string is either "TYPE" or "TYPE(args)"
      const parenIdx = formatted.indexOf('(');
      if (parenIdx > 0) {
        const typeName = formatted.slice(0, parenIdx);
        const rest = formatted.slice(parenIdx);
        return '[' + typeName + ']' + rest;
      }
      return '[' + formatted + ']';
    }

    if (mode === 'withoutBrackets') {
      // [VARCHAR](50) → VARCHAR(50), [INT] → INT
      return formatted.replace(/\[([^\]]+)\]/g, '$1');
    }

    return formatted;
  }

  /**
   * Format the name portion of a data type, applying datatype casing
   * (casing.builtInDataTypes) independently of bracket enclosure
   * (dataTypes.encloseDataTypes). Unlike identifier formatting, this recases
   * the inner name even when the source token is bracketed (e.g. [int] → [INT]),
   * since a bracketed builtin datatype is still a datatype. User-defined types
   * (not recognized builtins) keep their original case.
   */
  private formatDataTypeName(token: Token): string {
    const { prefix, suffix } = this.tokenComments(token);
    const wasQuoted = token.type === TokenType.QuotedIdentifier;
    const bare = wasQuoted ? stripQuoting(token.value) : token.value;

    const cased = categorizeWord(bare) === 'dataType'
      ? applyCase(bare, this.config.casing.builtInDataTypes)
      : bare;

    const mode = this.config.dataTypes.encloseDataTypes;
    let enclosed: string;
    if (mode === 'withBrackets') {
      enclosed = '[' + cased + ']';
    } else if (mode === 'withoutBrackets') {
      enclosed = cased;
    } else {
      // asis: preserve the source bracketing
      enclosed = wasQuoted ? '[' + cased + ']' : cased;
    }

    return prefix + enclosed + suffix;
  }

  // --- Identifiers ---

  private formatIdentifier(node: IdentifierNode, alignWidth?: number): string {
    let s = node.parts.map(p => this.formatIdentifierPartWithComments(p)).join('.');
    if (node.alias && alignWidth !== undefined && alignWidth > s.length) {
      s += ' '.repeat(alignWidth - s.length);
    }
    if (node.alias) {
      if (node.alias.asToken) {
        s += ' ' + this.kw('AS') + ' ' + this.formatIdentifierPartWithComments(node.alias.name);
      } else {
        s += ' ' + this.formatIdentifierPartWithComments(node.alias.name);
      }
    }
    if (node.pivot) {
      s += '\n' + this.formatPivot(node.pivot, this.indent + 1);
    }
    return s;
  }

  /** Get the formatted length of just the table name (no alias) for alignment purposes. */
  private getTableNameLength(node: SqlNode): number {
    if (node.type === 'identifier') {
      return (node as IdentifierNode).parts.map(p => this.formatIdentifierPart(p)).join('.').length;
    }
    return 0;
  }

  /**
   * Format a single identifier part (table name, column name, alias, schema),
   * applying bracket enclosure rules. This is only called for tokens that
   * appear in identifier positions (IdentifierNode parts), never for
   * standalone SQL keywords.
   */
  private formatIdentifierPart(token: Token): string {
    const idConfig = this.config.identifiers;
    const mode = idConfig.encloseIdentifiers;

    // Already-quoted identifier: [name] or "name"
    if (token.type === TokenType.QuotedIdentifier) {
      const inner = stripQuoting(token.value);
      if (mode === 'withoutBrackets') {
        // Strip brackets, but keep them on reserved words if configured
        if (idConfig.alwaysBracketReservedWordIdentifiers && isReservedWord(inner)) {
          return '[' + inner + ']';
        }
        return inner;
      } else if (mode === 'withBrackets') {
        // Normalize double-quotes to brackets
        return '[' + inner + ']';
      }
      return token.value; // asis
    } else if (token.type === TokenType.Word) {
      // Regular word token in an identifier position
      // Skip @variables and wildcards
      if (token.value.startsWith('@') || token.value === '*') {
        return caseWord(token.value, this.config.casing);
      }
      const cased = caseWord(token.value, this.config.casing);
      if (mode === 'withBrackets') {
        const category = categorizeWord(token.value);
        // Only bracket user-defined identifiers (not keywords, functions, data types)
        if (category === 'identifier') {
          return '[' + cased + ']';
        }
        return cased;
      }
      return cased; // withoutBrackets or asis
    }
    return token.value;
  }

  // --- Literals ---

  private formatLiteral(node: LiteralNode): string {
    // Apply casing to keyword-like literals (NULL, DEFAULT, etc.)
    if (node.token.type === TokenType.Word) {
      return this.tokenValueWithComments(node.token);
    }
    return node.token.value;
  }

  // --- IN expression ---

  private formatInExpression(node: InExpressionNode): string {
    const expr = this.formatNode(node.expression);
    const notStr = node.notToken ? this.kw('NOT') + ' ' : '';

    // Subquery: IN (SELECT ...) — format as a subquery, not a value list.
    // The value-list placement settings (placeFirstValueOnNewLine etc.) treat
    // each value as a flat string and prepend indentation, which double-indents
    // an already-indented SELECT and bypasses the collapseShortSubqueries logic.
    if (node.values.length === 1 && node.values[0].type === 'select') {
      return this.formatInSubquery(node, expr, notStr);
    }

    const formattedValues = node.values.map(v => this.formatNode(v));
    const space = this.config.operators.in.addSpaceAroundInContents ? ' ' : '';

    const valuesStr = formattedValues.join(', ');
    const singleLine = `${expr} ${notStr}${this.kw('IN')} (${space}${valuesStr}${space})`;

    const inConfig = this.config.operators.in;
    const parenOnNewLine = inConfig.placeOpeningParenthesisOnNewLine;
    const firstValueOnNewLine = inConfig.placeFirstValueOnNewLine;

    // Expanded format: opening paren and/or values on new lines
    if (parenOnNewLine || firstValueOnNewLine === 'always') {
      const outerIndent = this.indentStr(this.indent);
      const innerIndent = this.indentStr(this.indent + 1);
      let result = `${expr} ${notStr}${this.kw('IN')}`;

      if (parenOnNewLine) {
        result += '\n' + outerIndent + '(';
      } else {
        result += ' (';
      }

      if (firstValueOnNewLine === 'always') {
        const subsequentOnNewLines = inConfig.placeSubsequentValuesOnNewLines;
        const maxLineLength = this.config.whitespace.wrapLinesLongerThan;
        const valueLine = innerIndent + valuesStr;

        if (subsequentOnNewLines === 'always') {
          // One value per line
          result += '\n';
          for (let i = 0; i < formattedValues.length; i++) {
            const comma = i < formattedValues.length - 1 ? ',' : '';
            result += innerIndent + formattedValues[i] + comma + '\n';
          }
          result += outerIndent + ')';
        } else if (subsequentOnNewLines === 'never' || !this.config.whitespace.wrapLongLines || valueLine.length <= maxLineLength) {
          // All values on one line
          result += '\n' + innerIndent + valuesStr + '\n' + outerIndent + ')';
        } else {
          // Wrap values: pack as many as fit per line
          const available = maxLineLength - innerIndent.length;
          const wrappedLines: string[][] = [];
          let currentGroup: string[] = [];
          let currentLen = 0;

          for (const val of formattedValues) {
            const addLen = currentGroup.length === 0 ? val.length : val.length + 2;
            if (currentGroup.length > 0 && currentLen + addLen > available) {
              wrappedLines.push(currentGroup);
              currentGroup = [val];
              currentLen = val.length;
            } else {
              currentGroup.push(val);
              currentLen += addLen;
            }
          }
          if (currentGroup.length > 0) {
            wrappedLines.push(currentGroup);
          }

          result += '\n';
          for (let i = 0; i < wrappedLines.length; i++) {
            result += innerIndent + wrappedLines[i].join(', ');
            if (i < wrappedLines.length - 1) {
              result += ',\n';
            }
          }
          result += '\n' + outerIndent + ')';
        }
      } else {
        result += `${space}${valuesStr}${space})`;
      }

      return result;
    }

    const subsequentOnNewLines = inConfig.placeSubsequentValuesOnNewLines;

    // Check if wrapping is needed
    const maxLineLength = this.config.whitespace.wrapLinesLongerThan;
    // The IN expression is typically placed at indent + 1 (inside a clause)
    const lineIndentWidth = (this.indent + 1) * this.tabStr.length;

    if (subsequentOnNewLines === 'always') {
      // One value per line
      const outerIndent = this.indentStr(this.indent);
      const innerIndent = this.indentStr(this.indent + 1);
      let result = `${expr} ${notStr}${this.kw('IN')} (\n`;
      for (let i = 0; i < formattedValues.length; i++) {
        const comma = i < formattedValues.length - 1 ? ',' : '';
        result += innerIndent + formattedValues[i] + comma + '\n';
      }
      result += outerIndent + ')';
      return result;
    }

    if (subsequentOnNewLines === 'never' || !this.config.whitespace.wrapLongLines || singleLine.length + lineIndentWidth <= maxLineLength) {
      return singleLine;
    }

    // Wrap values: pack as many as fit per line, aligning to after the opening paren
    const prefix = `${expr} ${notStr}${this.kw('IN')} (${space}`;
    const continuationPad = ' '.repeat(lineIndentWidth + prefix.length);
    const availableFirstLine = maxLineLength - lineIndentWidth - prefix.length;
    const availableContinuation = maxLineLength - continuationPad.length;

    const lineGroups: string[][] = [];
    let currentGroup: string[] = [];
    let currentLen = 0;
    let isFirstLine = true;

    for (const val of formattedValues) {
      const addLen = currentGroup.length === 0 ? val.length : val.length + 2; // 2 for ", "
      const available = isFirstLine ? availableFirstLine : availableContinuation;

      if (currentGroup.length > 0 && currentLen + addLen > available) {
        lineGroups.push(currentGroup);
        currentGroup = [val];
        currentLen = val.length;
        isFirstLine = false;
      } else {
        currentGroup.push(val);
        currentLen += addLen;
      }
    }
    if (currentGroup.length > 0) {
      lineGroups.push(currentGroup);
    }

    // Build result with continuation lines aligned after the opening paren
    let result = prefix;
    for (let i = 0; i < lineGroups.length; i++) {
      if (i > 0) result += continuationPad;
      result += lineGroups[i].join(', ');
      if (i < lineGroups.length - 1) {
        result += ',\n';
      } else {
        result += space + ')';
      }
    }

    return result;
  }

  /**
   * Format `expr IN (SELECT ...)` as a subquery, mirroring the subquery branch
   * of formatParenGroup: try collapsing a short subquery, otherwise expand the
   * inner SELECT at indent + 1. Honors operators.in.placeOpeningParenthesisOnNewLine
   * for the opening paren position.
   */
  private formatInSubquery(node: InExpressionNode, expr: string, notStr: string): string {
    const inConfig = this.config.operators.in;
    const dml = this.config.dml;
    const innerSelect = node.values[0] as SelectNode;
    const prefix = `${expr} ${notStr}${this.kw('IN')}`;
    const outerIndent = this.indentStr(this.indent);

    const hasInnerComments = !!innerSelect.selectToken?.leadingComments?.length || this.nodeHasComments(innerSelect);

    // Try collapsing a short subquery onto one line.
    if (dml.collapseShortSubqueries && !hasInnerComments) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseSelect(innerSelect);
      if (('(' + collapsed + ')').length <= dml.collapseSubqueriesShorterThan) {
        return `${prefix} (${collapsed})`;
      }
      this.restoreEmittedComments(saved);
    }

    // Expanded: format the inner SELECT at indent + 1 using subquery collapse settings.
    const savedCollapse = dml.collapseShortStatements;
    const savedThreshold = dml.collapseStatementsShorterThan;
    (this.config.dml as any).collapseShortStatements = dml.collapseShortSubqueries;
    (this.config.dml as any).collapseStatementsShorterThan = dml.collapseSubqueriesShorterThan;
    const innerFormatted = this.formatNode(innerSelect, this.indent + 1);
    (this.config.dml as any).collapseShortStatements = savedCollapse;
    (this.config.dml as any).collapseStatementsShorterThan = savedThreshold;

    const open = inConfig.placeOpeningParenthesisOnNewLine
      ? `${prefix}\n${outerIndent}(`
      : `${prefix} (`;
    return `${open}\n${innerFormatted}\n${outerIndent})`;
  }

  // --- BETWEEN ---

  private formatBetween(node: BetweenNode): string {
    const expr = this.formatNode(node.expression);
    const notStr = node.notToken ? this.kw('NOT') + ' ' : '';
    const low = this.formatNode(node.low);
    const high = this.formatNode(node.high);
    return `${expr} ${notStr}${this.kw('BETWEEN')} ${low} ${this.kw('AND')} ${high}`;
  }

  // --- EXISTS ---

  private formatExists(node: ExistsNode): string {
    const notStr = node.notToken ? this.kwTokenWithComments(node.notToken) + ' ' : '';
    const prefix = `${notStr}${this.kwTokenWithComments(node.existsToken)}`;

    // Non-SELECT subquery (rare): keep inline.
    if (node.subquery.type !== 'select') {
      return `${prefix} (${this.formatNode(node.subquery)})`;
    }

    const innerSelect = node.subquery as SelectNode;
    const dml = this.config.dml;
    const outerIndent = this.indentStr(this.indent);
    const hasInnerComments = !!innerSelect.selectToken?.leadingComments?.length || this.nodeHasComments(innerSelect);

    // Try collapsing a short subquery onto one line.
    if (dml.collapseShortSubqueries && !hasInnerComments) {
      const saved = this.saveEmittedComments();
      const collapsed = this.collapseSelect(innerSelect);
      if (('(' + collapsed + ')').length <= dml.collapseSubqueriesShorterThan) {
        return `${prefix} (${collapsed})`;
      }
      this.restoreEmittedComments(saved);
    }

    // Expanded: format the inner SELECT at indent + 1 using subquery collapse settings.
    const savedCollapse = dml.collapseShortStatements;
    const savedThreshold = dml.collapseStatementsShorterThan;
    (this.config.dml as any).collapseShortStatements = dml.collapseShortSubqueries;
    (this.config.dml as any).collapseStatementsShorterThan = dml.collapseSubqueriesShorterThan;
    const innerFormatted = this.formatNode(innerSelect, this.indent + 1);
    (this.config.dml as any).collapseShortStatements = savedCollapse;
    (this.config.dml as any).collapseStatementsShorterThan = savedThreshold;

    return `${prefix} (\n${innerFormatted}\n${outerIndent})`;
  }

  // --- PIVOT / UNPIVOT ---

  private formatPivot(node: PivotNode, baseIndent?: number): string {
    const bi = baseIndent ?? this.indent;
    const indent = this.indentStr(bi);
    const innerIndent = this.indentStr(bi + 1);
    const lines: string[] = [];

    lines.push(indent + this.kw(node.pivotToken.value));
    lines.push(indent + '(');

    // Aggregation expression
    lines.push(innerIndent + this.formatNode(node.aggregation));

    // FOR column IN (values) — respects operators.in config
    const inConfig = this.config.operators.in;
    const formattedValues = node.values.map(v => this.formatNode(v));
    const space = inConfig.addSpaceAroundInContents ? ' ' : '';
    const valuesStr = formattedValues.join(', ');
    const forColumnStr = this.kw('FOR') + ' ' + this.formatNode(node.pivotColumn) + ' ' + this.kw('IN');

    // Check if any values have comments (trailing or leading)
    const hasComments = node.values.some(v => {
      const tc = (v as any)._trailingComment;
      const firstToken = this.getFirstToken(v);
      return tc || firstToken?.leadingComments?.length;
    });

    const parenOnNewLine = inConfig.placeOpeningParenthesisOnNewLine;
    const firstValueOnNewLine = inConfig.placeFirstValueOnNewLine;

    if (parenOnNewLine || firstValueOnNewLine === 'always') {
      // Expanded format using operators.in placement settings
      let result = innerIndent + forColumnStr;
      if (parenOnNewLine) {
        result += '\n' + innerIndent + '(';
      } else {
        result += ' (';
      }
      if (firstValueOnNewLine === 'always') {
        const valueIndent = this.indentStr(bi + 2);

        if (hasComments) {
          // Wrap values to max line length, preserving comments
          const maxLineLength = this.config.whitespace.wrapLinesLongerThan;
          const available = maxLineLength - valueIndent.length;
          const subsequentOnNewLines = inConfig.placeSubsequentValuesOnNewLines;
          result += '\n';
          let currentLine = '';

          for (let i = 0; i < node.values.length; i++) {
            const v = node.values[i];
            const firstToken = this.getFirstToken(v);
            const hasLeading = firstToken?.leadingComments?.length;
            const tc = (v as any)._trailingComment as Token | undefined;
            const comma = i < node.values.length - 1 ? ',' : '';
            const valWithComma = formattedValues[i] + comma;

            // Leading comments force a new line
            if (hasLeading) {
              if (currentLine) {
                result += valueIndent + currentLine + '\n';
                currentLine = '';
              }
              for (const c of firstToken!.leadingComments!) {
                result += valueIndent + c.value + '\n';
              }
            }

            // Trailing comments force this value onto its own line
            if (tc) {
              if (currentLine) {
                result += valueIndent + currentLine + '\n';
                currentLine = '';
              }
              result += valueIndent + valWithComma + ' ' + tc.value + '\n';
              continue;
            }

            if (subsequentOnNewLines === 'always') {
              if (currentLine) {
                result += valueIndent + currentLine + '\n';
                currentLine = '';
              }
              result += valueIndent + valWithComma + '\n';
            } else if (subsequentOnNewLines === 'never' || !this.config.whitespace.wrapLongLines) {
              currentLine += (currentLine ? ' ' : '') + valWithComma;
            } else {
              const addLen = currentLine ? valWithComma.length + 1 : valWithComma.length;
              if (currentLine && currentLine.length + addLen > available) {
                result += valueIndent + currentLine + '\n';
                currentLine = valWithComma;
              } else {
                currentLine += (currentLine ? ' ' : '') + valWithComma;
              }
            }
          }
          if (currentLine) {
            result += valueIndent + currentLine + '\n';
          }
          result += innerIndent + ')';
        } else {
          const valueLine = valueIndent + valuesStr;
          const maxLineLength = this.config.whitespace.wrapLinesLongerThan;
          const subsequentOnNewLines = inConfig.placeSubsequentValuesOnNewLines;

          if (subsequentOnNewLines === 'always') {
            // One value per line
            result += '\n';
            for (let i = 0; i < formattedValues.length; i++) {
              const comma = i < formattedValues.length - 1 ? ',' : '';
              result += valueIndent + formattedValues[i] + comma + '\n';
            }
            result += innerIndent + ')';
          } else if (subsequentOnNewLines === 'never' || !this.config.whitespace.wrapLongLines || valueLine.length <= maxLineLength) {
            // All values on one line
            result += '\n' + valueLine + '\n' + innerIndent + ')';
          } else {
            // Wrap values: pack as many as fit per line
            const available = maxLineLength - valueIndent.length;
            const wrappedLines: string[][] = [];
            let currentGroup: string[] = [];
            let currentLen = 0;

            for (const val of formattedValues) {
              const addLen = currentGroup.length === 0 ? val.length : val.length + 2;
              if (currentGroup.length > 0 && currentLen + addLen > available) {
                wrappedLines.push(currentGroup);
                currentGroup = [val];
                currentLen = val.length;
              } else {
                currentGroup.push(val);
                currentLen += addLen;
              }
            }
            if (currentGroup.length > 0) {
              wrappedLines.push(currentGroup);
            }

            result += '\n';
            for (let i = 0; i < wrappedLines.length; i++) {
              result += valueIndent + wrappedLines[i].join(', ');
              if (i < wrappedLines.length - 1) {
                result += ',\n';
              }
            }
            result += '\n' + innerIndent + ')';
          }
        }
      } else {
        result += space + valuesStr + space + ')';
      }
      lines.push(result);
    } else if (hasComments) {
      // Comments present in default mode — wrap values, preserving comments
      const valueIndent = this.indentStr(bi + 2);
      const maxLineLength = this.config.whitespace.wrapLinesLongerThan;
      const available = maxLineLength - valueIndent.length;
      const subsequentOnNewLines = inConfig.placeSubsequentValuesOnNewLines;
      let result = innerIndent + forColumnStr + '\n' + innerIndent + '(\n';
      let currentLine = '';

      for (let i = 0; i < node.values.length; i++) {
        const v = node.values[i];
        const firstToken = this.getFirstToken(v);
        const hasLeading = firstToken?.leadingComments?.length;
        const tc = (v as any)._trailingComment as Token | undefined;
        const comma = i < node.values.length - 1 ? ',' : '';
        const valWithComma = formattedValues[i] + comma;

        if (hasLeading) {
          if (currentLine) {
            result += valueIndent + currentLine + '\n';
            currentLine = '';
          }
          for (const c of firstToken!.leadingComments!) {
            result += valueIndent + c.value + '\n';
          }
        }

        if (tc) {
          if (currentLine) {
            result += valueIndent + currentLine + '\n';
            currentLine = '';
          }
          result += valueIndent + valWithComma + ' ' + tc.value + '\n';
          continue;
        }

        if (subsequentOnNewLines === 'always') {
          if (currentLine) {
            result += valueIndent + currentLine + '\n';
            currentLine = '';
          }
          result += valueIndent + valWithComma + '\n';
        } else if (subsequentOnNewLines === 'never' || !this.config.whitespace.wrapLongLines) {
          currentLine += (currentLine ? ' ' : '') + valWithComma;
        } else {
          const addLen = currentLine ? valWithComma.length + 1 : valWithComma.length;
          if (currentLine && currentLine.length + addLen > available) {
            result += valueIndent + currentLine + '\n';
            currentLine = valWithComma;
          } else {
            currentLine += (currentLine ? ' ' : '') + valWithComma;
          }
        }
      }
      if (currentLine) {
        result += valueIndent + currentLine + '\n';
      }
      result += innerIndent + ')';
      lines.push(result);
    } else {
      // Default: single-line or wrap-on-overflow
      const forPrefix = forColumnStr + ' (';
      const forLine = innerIndent + forPrefix + space + valuesStr + space + ')';
      const maxLineLength = this.config.whitespace.wrapLinesLongerThan;

      const subsequentOnNewLines = inConfig.placeSubsequentValuesOnNewLines;
      if (subsequentOnNewLines === 'always') {
        // One value per line
        const valueIndent = this.indentStr(bi + 2);
        let result = innerIndent + forColumnStr + '\n' + innerIndent + '(\n';
        for (let i = 0; i < formattedValues.length; i++) {
          const comma = i < formattedValues.length - 1 ? ',' : '';
          result += valueIndent + formattedValues[i] + comma + '\n';
        }
        result += innerIndent + ')';
        lines.push(result);
      } else if (subsequentOnNewLines === 'never' || !this.config.whitespace.wrapLongLines || forLine.length <= maxLineLength) {
        // All values on one line
        lines.push(forLine);
      } else {
        // Wrap values: pack as many as fit per line, aligning after the opening paren
        const fullPrefix = forPrefix + space;
        const continuationPad = innerIndent + ' '.repeat(fullPrefix.length);
        const availableFirstLine = maxLineLength - innerIndent.length - fullPrefix.length;
        const availableContinuation = maxLineLength - continuationPad.length;

        const lineGroups: string[][] = [];
        let currentGroup: string[] = [];
        let currentLen = 0;
        let isFirstLine = true;

        for (const val of formattedValues) {
          const addLen = currentGroup.length === 0 ? val.length : val.length + 2;
          const available = isFirstLine ? availableFirstLine : availableContinuation;

          if (currentGroup.length > 0 && currentLen + addLen > available) {
            lineGroups.push(currentGroup);
            currentGroup = [val];
            currentLen = val.length;
            isFirstLine = false;
          } else {
            currentGroup.push(val);
            currentLen += addLen;
          }
        }
        if (currentGroup.length > 0) {
          lineGroups.push(currentGroup);
        }

        let result = innerIndent + fullPrefix;
        for (let i = 0; i < lineGroups.length; i++) {
          if (i > 0) result += continuationPad;
          result += lineGroups[i].join(', ');
          if (i < lineGroups.length - 1) {
            result += ',\n';
          } else {
            result += space + ')';
          }
        }
        lines.push(result);
      }
    }

    // Closing paren + alias
    let closeLine = indent + ')';
    if (node.alias) {
      if (node.alias.asToken) {
        closeLine += ' ' + this.kw('AS') + ' ' + this.formatIdentifierPartWithComments(node.alias.name);
      } else {
        closeLine += ' ' + this.formatIdentifierPartWithComments(node.alias.name);
      }
    }
    lines.push(closeLine);

    return lines.join('\n');
  }

  // --- Paren group ---

  private formatParenGroupAlias(node: ParenGroupNode): string {
    if (!node.alias) return '';
    if (node.alias.asToken) {
      return ' ' + this.kw('AS') + ' ' + this.formatIdentifierPartWithComments(node.alias.name);
    }
    return ' ' + this.formatIdentifierPartWithComments(node.alias.name);
  }

  private formatParenGroup(node: ParenGroupNode, baseIndent?: number): string {
    const isSubquery = node.inner.length === 1 && node.inner[0].type === 'select';
    const bi = baseIndent ?? this.indent;
    const pivotSuffix = node.pivot ? '\n' + this.formatPivot(node.pivot, bi) : '';

    if (isSubquery) {
      const indent = this.indentStr(bi);
      const dml = this.config.dml;
      const alias = this.formatParenGroupAlias(node);
      const innerSelect = node.inner[0] as SelectNode;
      const hasInnerComments = !!innerSelect.selectToken?.leadingComments?.length || this.nodeHasComments(innerSelect);

      // Try collapsing the subquery if configured (skip collapse if pivot, comments, or inner leading comments)
      if (dml.collapseShortSubqueries && !node.pivot && !node.openParenComments?.length && !node.closeComments?.length && !hasInnerComments) {
        const saved = this.saveEmittedComments();
        const collapsed = this.collapseSelect(innerSelect);
        if (('(' + collapsed + ')' + alias).length <= dml.collapseSubqueriesShorterThan) {
          return '(' + collapsed + ')' + alias;
        }
        this.restoreEmittedComments(saved);
      }

      // Expanded: use subquery collapse settings for the inner SELECT
      const savedCollapse = dml.collapseShortStatements;
      const savedThreshold = dml.collapseStatementsShorterThan;
      (this.config.dml as any).collapseShortStatements = dml.collapseShortSubqueries;
      (this.config.dml as any).collapseStatementsShorterThan = dml.collapseSubqueriesShorterThan;
      let openCommentStr = '';
      if (node.openParenComments?.length) {
        const oci = this.indentStr(bi + 1);
        openCommentStr = node.openParenComments.map(c => { this.emittedComments.add(c); return oci + c.value; }).join('\n') + '\n';
      }
      const innerComments = this.formatTokenLeadingComments(innerSelect.selectToken, bi + 1);
      const innerFormatted = this.formatNode(node.inner[0], bi + 1);
      (this.config.dml as any).collapseShortStatements = savedCollapse;
      (this.config.dml as any).collapseStatementsShorterThan = savedThreshold;

      const closeCommentStr = this.formatCloseComments(node.closeComments, bi);
      const allInnerComments = openCommentStr + (innerComments || '');
      const innerContent = allInnerComments ? allInnerComments.trimEnd() + '\n' + innerFormatted : innerFormatted;
      return '(\n' + innerContent + closeCommentStr + '\n' + indent + ')' + alias + pivotSuffix;
    }

    const inner = node.inner.map(n => this.formatNode(n)).join(', ');
    return `(${inner})` + this.formatParenGroupAlias(node) + pivotSuffix;
  }
}

/** Check if the inner node at a given index is an OVER-clause keyword */
function isKeywordAt(inner: SqlNode[], idx: number): boolean {
  if (idx < 0 || idx >= inner.length) return false;
  const n = inner[idx];
  return n.type === 'rawToken' && /^(PARTITION BY|ORDER BY|ROWS|RANGE|GROUPS)\b/i.test((n as RawTokenNode).token.value);
}

/** Strip [brackets] or "double quotes" from a quoted identifier, returning the inner name. */
function stripQuoting(value: string): string {
  if (value.startsWith('[') && value.endsWith(']')) {
    return value.slice(1, -1);
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

/** Check if a word is a SQL reserved word (used for alwaysBracketReservedWordIdentifiers). */
function isReservedWord(word: string): boolean {
  return categorizeWord(word) !== 'identifier';
}
