import {
  assertValidColumn,
  assertValidTable,
  findRelation,
  RPC_ALLOWLIST,
  TABLE_COLUMNS,
  visibleColumnsFor,
  type ColumnType,
} from './schema-meta';
import { toDbError, withDbContext, type DbExecContext } from './sql';
import type {
  DbResult,
  FilterOp,
  OrderSpec,
  QuerySpec,
  RpcSpec,
} from './types';

function qIdent(name: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Invalid SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function pgCastFor(type: ColumnType): string {
  switch (type) {
    case 'uuid':
      return '::uuid';
    case 'int4':
      return '::integer';
    case 'int8':
      return '::bigint';
    case 'numeric':
      return '::numeric';
    case 'bool':
      return '::boolean';
    case 'timestamptz':
      return '::timestamptz';
    case 'date':
      return '::date';
    case 'jsonb':
      return '::text::jsonb';
    case 'json':
      return '::text::json';
    case '_text':
      return '::text[]';
    case '_uuid':
      return '::uuid[]';
    case 'account_role_enum':
      return '::account_role_enum';
    case 'vector':
      return '::vector';
    default:
      return '';
  }
}

function serializeParam(value: unknown, type?: ColumnType): unknown {
  if (value === null || value === undefined) return null;
  if (type === 'jsonb' || type === 'json') {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (type === '_text' || type === '_uuid') {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') return [value];
    return [];
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (type === 'vector' && Array.isArray(value)) {
    return `[${value.join(',')}]`;
  }
  return value;
}

function normalizeValue(value: unknown, type?: ColumnType): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) {
    if (type === 'date') {
      return value.toISOString().slice(0, 10);
    }
    return value.toISOString();
  }
  if ((type === 'jsonb' || type === 'json') && typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  if ((type === 'numeric' || type === 'int8') && typeof value === 'string') {
    const num = Number(value);
    return Number.isNaN(num) ? value : num;
  }
  return value;
}

function normalizeRow(
  table: string,
  row: Record<string, unknown>,
  embeddedKeys: Map<string, string>
): Record<string, unknown> {
  const cols = TABLE_COLUMNS[table] ?? {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (embeddedKeys.has(k)) {
      if (typeof v === 'string') {
        try {
          out[k] = JSON.parse(v);
        } catch {
          out[k] = v;
        }
      } else {
        out[k] = v;
      }
      continue;
    }
    out[k] = normalizeValue(v, cols[k]);
  }
  return out;
}

// ------------------------------------------------------------
// Select clause parser (columns + nested relational embeds)
// ------------------------------------------------------------

interface EmbedSpec {
  alias: string;
  target: string;
  fkHint?: string;
  inner: boolean;
  selectExpr: string;
}

interface ParsedSelect {
  star: boolean;
  columns: string[];
  embeds: EmbedSpec[];
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseSelectClause(raw?: string): ParsedSelect {
  const text = (raw ?? '*').trim();
  if (!text || text === '*') {
    return { star: true, columns: [], embeds: [] };
  }
  const tokens = splitTopLevelCommas(text);
  let star = false;
  const columns: string[] = [];
  const embeds: EmbedSpec[] = [];

  for (const token of tokens) {
    if (token === '*') {
      star = true;
      continue;
    }
    const parenIdx = token.indexOf('(');
    if (parenIdx !== -1 && token.endsWith(')')) {
      const header = token.slice(0, parenIdx).trim();
      const innerExpr = token.slice(parenIdx + 1, -1).trim();

      let alias: string | undefined;
      let rest = header;
      const colonIdx = rest.indexOf(':');
      if (colonIdx !== -1) {
        alias = rest.slice(0, colonIdx).trim();
        rest = rest.slice(colonIdx + 1).trim();
      }

      const bangParts = rest.split('!');
      const target = bangParts[0].trim();
      let inner = false;
      let fkHint: string | undefined;
      for (const modifier of bangParts.slice(1)) {
        if (modifier === 'inner') inner = true;
        else if (modifier !== 'left' && modifier.length > 0) fkHint = modifier;
      }

      embeds.push({
        alias: alias || target,
        target,
        fkHint,
        inner,
        selectExpr: innerExpr || '*',
      });
    } else {
      columns.push(token);
    }
  }

  return { star, columns, embeds };
}

// ------------------------------------------------------------
// Safe filter expression parser (strictly allow-listed + bound)
// ------------------------------------------------------------

function splitFilterList(expr: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let cur = '';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (!inQuotes) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ',' && depth === 0) {
        if (cur.trim()) items.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

function unquoteFilterVal(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return trimmed;
}

interface SqlBuilderState {
  params: unknown[];
  aliasCounter: number;
}

function addParam(
  state: SqlBuilderState,
  val: unknown,
  type?: ColumnType
): string {
  state.params.push(serializeParam(val, type));
  const idx = state.params.length;
  return type ? `$${idx}${pgCastFor(type)}` : `$${idx}`;
}

function resolveColumnExpression(
  table: string,
  tableAlias: string,
  col: string,
  isBrowser: boolean
): { colSql: string; colType: ColumnType } {
  const jsonTextMatch =
    /^([a-zA-Z_][a-zA-Z0-9_]*)->>([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(col);
  if (jsonTextMatch) {
    const [, baseCol, jsonKey] = jsonTextMatch;
    const baseType = assertValidColumn(table, baseCol, isBrowser);
    if (baseType !== 'jsonb' && baseType !== 'json') {
      throw new Error(`Column ${table}.${baseCol} is not JSON`);
    }
    return {
      colSql: `${tableAlias}.${qIdent(baseCol)}->>'${jsonKey}'`,
      colType: 'text',
    };
  }
  const colType = assertValidColumn(table, col, isBrowser);
  return { colSql: `${tableAlias}.${qIdent(col)}`, colType };
}

function compilePredicate(
  table: string,
  tableAlias: string,
  col: string,
  op: string,
  rawVal: unknown,
  isBrowser: boolean,
  state: SqlBuilderState,
  negate = false
): string {
  const { colSql, colType } = resolveColumnExpression(
    table,
    tableAlias,
    col,
    isBrowser
  );

  let expr: string;
  switch (op) {
    case 'eq':
      expr = `${colSql} = ${addParam(state, rawVal, colType)}`;
      break;
    case 'neq':
      expr = `${colSql} <> ${addParam(state, rawVal, colType)}`;
      break;
    case 'gt':
      expr = `${colSql} > ${addParam(state, rawVal, colType)}`;
      break;
    case 'gte':
      expr = `${colSql} >= ${addParam(state, rawVal, colType)}`;
      break;
    case 'lt':
      expr = `${colSql} < ${addParam(state, rawVal, colType)}`;
      break;
    case 'lte':
      expr = `${colSql} <= ${addParam(state, rawVal, colType)}`;
      break;
    case 'like':
      expr = `${colSql} LIKE ${addParam(state, String(rawVal), 'text')}`;
      break;
    case 'ilike':
      expr = `${colSql} ILIKE ${addParam(state, String(rawVal), 'text')}`;
      break;
    case 'ilikeAnyOf': {
      const patterns = Array.isArray(rawVal) ? rawVal.map(String) : [];
      if (patterns.length === 0) {
        expr = 'FALSE';
      } else {
        expr = `${colSql} ILIKE ANY (${addParam(state, patterns, '_text')})`;
      }
      break;
    }
    case 'is': {
      if (rawVal === null || rawVal === 'null') {
        expr = `${colSql} IS NULL`;
      } else if (rawVal === true || rawVal === 'true') {
        expr = `${colSql} IS TRUE`;
      } else if (rawVal === false || rawVal === 'false') {
        expr = `${colSql} IS FALSE`;
      } else {
        throw new Error(`Invalid IS value for ${col}`);
      }
      break;
    }
    case 'in': {
      const arr = Array.isArray(rawVal) ? rawVal : [];
      if (arr.length === 0) {
        expr = 'FALSE';
      } else {
        const placeholders = arr.map((v) => addParam(state, v, colType));
        expr = `${colSql} IN (${placeholders.join(', ')})`;
      }
      break;
    }
    case 'contains': {
      if (colType === '_text' || colType === '_uuid') {
        expr = `${colSql} @> ${addParam(state, rawVal, colType)}`;
      } else {
        expr = `${colSql} @> ${addParam(state, rawVal, 'jsonb')}`;
      }
      break;
    }
    case 'containedBy': {
      if (colType === '_text' || colType === '_uuid') {
        expr = `${colSql} <@ ${addParam(state, rawVal, colType)}`;
      } else {
        expr = `${colSql} <@ ${addParam(state, rawVal, 'jsonb')}`;
      }
      break;
    }
    case 'overlaps': {
      expr = `${colSql} && ${addParam(state, rawVal, colType)}`;
      break;
    }
    default:
      throw new Error(`Unsupported filter operator: ${op}`);
  }

  return negate ? `NOT (${expr})` : expr;
}

function compileOrExpression(
  table: string,
  tableAlias: string,
  expr: string,
  combiner: 'OR' | 'AND',
  isBrowser: boolean,
  state: SqlBuilderState
): string {
  const parts = splitFilterList(expr);
  if (parts.length === 0) return 'TRUE';

  const compiled = parts.map((part) => {
    if (part.startsWith('and(') && part.endsWith(')')) {
      return `(${compileOrExpression(table, tableAlias, part.slice(4, -1), 'AND', isBrowser, state)})`;
    }
    if (part.startsWith('or(') && part.endsWith(')')) {
      return `(${compileOrExpression(table, tableAlias, part.slice(3, -1), 'OR', isBrowser, state)})`;
    }
    if (part.startsWith('not.')) {
      const rest = part.slice(4);
      const firstDot = rest.indexOf('.');
      const secondDot = rest.indexOf('.', firstDot + 1);
      if (firstDot === -1 || secondDot === -1) {
        throw new Error(`Malformed filter expression: ${part}`);
      }
      const col = rest.slice(0, firstDot);
      const op = rest.slice(firstDot + 1, secondDot);
      const val = unquoteFilterVal(rest.slice(secondDot + 1));
      return compilePredicate(
        table,
        tableAlias,
        col,
        op,
        val,
        isBrowser,
        state,
        true
      );
    }

    const firstDot = part.indexOf('.');
    const secondDot = part.indexOf('.', firstDot + 1);
    if (firstDot === -1 || secondDot === -1) {
      throw new Error(`Malformed filter expression: ${part}`);
    }
    const col = part.slice(0, firstDot);
    const op = part.slice(firstDot + 1, secondDot);
    const rawVal = part.slice(secondDot + 1);

    if (op === 'in' && rawVal.startsWith('(') && rawVal.endsWith(')')) {
      const vals = splitFilterList(rawVal.slice(1, -1)).map(unquoteFilterVal);
      return compilePredicate(
        table,
        tableAlias,
        col,
        'in',
        vals,
        isBrowser,
        state
      );
    }

    return compilePredicate(
      table,
      tableAlias,
      col,
      op,
      unquoteFilterVal(rawVal),
      isBrowser,
      state
    );
  });

  return compiled.join(` ${combiner} `);
}

function compileFilterOp(
  table: string,
  tableAlias: string,
  filter: FilterOp,
  isBrowser: boolean,
  state: SqlBuilderState
): string {
  if (filter.type === 'or') {
    return `(${compileOrExpression(table, tableAlias, String(filter.value ?? ''), 'OR', isBrowser, state)})`;
  }
  if (filter.type === 'filter') {
    return compilePredicate(
      table,
      tableAlias,
      filter.column!,
      filter.operator ?? 'eq',
      filter.value,
      isBrowser,
      state
    );
  }
  if (filter.type === 'not') {
    const op = filter.operator ?? 'eq';
    if (
      op === 'in' &&
      typeof filter.value === 'string' &&
      filter.value.startsWith('(') &&
      filter.value.endsWith(')')
    ) {
      const vals = splitFilterList(filter.value.slice(1, -1)).map(
        unquoteFilterVal
      );
      return compilePredicate(
        table,
        tableAlias,
        filter.column!,
        'in',
        vals,
        isBrowser,
        state,
        true
      );
    }
    return compilePredicate(
      table,
      tableAlias,
      filter.column!,
      op,
      filter.value,
      isBrowser,
      state,
      true
    );
  }
  return compilePredicate(
    table,
    tableAlias,
    filter.column!,
    filter.type,
    filter.value,
    isBrowser,
    state
  );
}

function buildEmbedJsonSql(
  parentTable: string,
  parentAlias: string,
  embed: EmbedSpec,
  isBrowser: boolean,
  state: SqlBuilderState,
  extraPredicates: FilterOp[]
): { selectSql: string; existsSql?: string } {
  const rel = findRelation(parentTable, embed.target, embed.fkHint);
  const childAlias = `e${++state.aliasCounter}`;
  const parsed = parseSelectClause(embed.selectExpr);

  const cols = parsed.star
    ? visibleColumnsFor(embed.target, isBrowser)
    : parsed.columns.map((c) => {
        assertValidColumn(embed.target, c, isBrowser);
        return c;
      });

  const jsonPairs: string[] = cols.map(
    (c) => `'${c}', ${childAlias}.${qIdent(c)}`
  );

  const childWhereParts: string[] = [
    `${childAlias}.${qIdent(rel.remoteCol)} = ${parentAlias}.${qIdent(rel.localCol)}`,
  ];

  for (const subEmbed of parsed.embeds) {
    const sub = buildEmbedJsonSql(
      embed.target,
      childAlias,
      subEmbed,
      isBrowser,
      state,
      []
    );
    jsonPairs.push(`'${subEmbed.alias}', (${sub.selectSql})`);
    if (sub.existsSql) {
      childWhereParts.push(sub.existsSql);
    }
  }

  for (const f of extraPredicates) {
    childWhereParts.push(
      compileFilterOp(embed.target, childAlias, f, isBrowser, state)
    );
  }

  const objExpr = `jsonb_build_object(${jsonPairs.join(', ')})`;
  const whereSql = childWhereParts.join(' AND ');

  const selectSql =
    rel.kind === 'many-to-one'
      ? `SELECT ${objExpr} FROM public.${qIdent(embed.target)} ${childAlias} WHERE ${whereSql} LIMIT 1`
      : `SELECT COALESCE(jsonb_agg(${objExpr}), '[]'::jsonb) FROM public.${qIdent(embed.target)} ${childAlias} WHERE ${whereSql}`;

  const existsSql = embed.inner
    ? `EXISTS (SELECT 1 FROM public.${qIdent(embed.target)} ${childAlias} WHERE ${whereSql})`
    : undefined;

  return { selectSql, existsSql };
}

function buildSelectList(
  table: string,
  tableAlias: string,
  selectStr: string | undefined,
  isBrowser: boolean,
  state: SqlBuilderState,
  embedFilters: Map<string, FilterOp[]>
): {
  selectSql: string;
  innerExistsClauses: string[];
  embeddedKeys: Map<string, string>;
} {
  const parsed = parseSelectClause(selectStr);
  const cols = parsed.star
    ? visibleColumnsFor(table, isBrowser)
    : parsed.columns.map((c) => {
        assertValidColumn(table, c, isBrowser);
        return c;
      });

  const parts: string[] = cols.map((c) => `${tableAlias}.${qIdent(c)}`);
  const innerExistsClauses: string[] = [];
  const embeddedKeys = new Map<string, string>();

  for (const embed of parsed.embeds) {
    const matchingFilters = [
      ...(embedFilters.get(embed.alias) ?? []),
      ...(embed.alias !== embed.target
        ? (embedFilters.get(embed.target) ?? [])
        : []),
    ];
    const built = buildEmbedJsonSql(
      table,
      tableAlias,
      embed,
      isBrowser,
      state,
      matchingFilters
    );
    parts.push(`(${built.selectSql}) AS ${qIdent(embed.alias)}`);
    embeddedKeys.set(embed.alias, embed.target);
    if (built.existsSql) {
      innerExistsClauses.push(built.existsSql);
    }
  }

  return {
    selectSql: parts.length > 0 ? parts.join(', ') : `${tableAlias}.*`,
    innerExistsClauses,
    embeddedKeys,
  };
}

function partitionFilters(filters: FilterOp[]): {
  rootFilters: FilterOp[];
  embedFilters: Map<string, FilterOp[]>;
} {
  const rootFilters: FilterOp[] = [];
  const embedFilters = new Map<string, FilterOp[]>();
  for (const f of filters) {
    if (f.column && f.column.includes('.') && !f.column.includes('->>')) {
      const [prefix, col] = f.column.split('.', 2);
      const list = embedFilters.get(prefix) ?? [];
      list.push({ ...f, column: col });
      embedFilters.set(prefix, list);
    } else {
      rootFilters.push(f);
    }
  }
  return { rootFilters, embedFilters };
}

function buildWhereClause(
  table: string,
  tableAlias: string,
  rootFilters: FilterOp[],
  innerExistsClauses: string[],
  isBrowser: boolean,
  state: SqlBuilderState
): string {
  const clauses: string[] = [...innerExistsClauses];
  for (const f of rootFilters) {
    clauses.push(compileFilterOp(table, tableAlias, f, isBrowser, state));
  }
  return clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
}

function buildOrderClause(
  table: string,
  tableAlias: string,
  orders: OrderSpec[],
  isBrowser: boolean
): string {
  if (orders.length === 0) return '';
  const parts = orders.map((o) => {
    assertValidColumn(table, o.column, isBrowser);
    const dir = o.ascending ? 'ASC' : 'DESC';
    const nulls =
      o.nullsFirst === undefined
        ? ''
        : o.nullsFirst
          ? ' NULLS FIRST'
          : ' NULLS LAST';
    return `${tableAlias}.${qIdent(o.column)} ${dir}${nulls}`;
  });
  return `ORDER BY ${parts.join(', ')}`;
}

function applySingleMode(
  rows: Record<string, unknown>[],
  single: 'single' | 'maybeSingle' | undefined,
  count: number | null
): DbResult {
  if (single === 'single') {
    if (rows.length !== 1) {
      return {
        data: null,
        error: {
          message:
            rows.length === 0
              ? 'JSON object requested, multiple (or no) rows returned'
              : 'JSON object requested, multiple rows returned',
          code: 'PGRST116',
          details: `The result contains ${rows.length} rows`,
          hint: null,
        },
        count,
      };
    }
    return { data: rows[0], error: null, count };
  }
  if (single === 'maybeSingle') {
    if (rows.length > 1) {
      return {
        data: null,
        error: {
          message: 'JSON object requested, multiple rows returned',
          code: 'PGRST116',
          details: `The result contains ${rows.length} rows`,
          hint: null,
        },
        count,
      };
    }
    return { data: rows[0] ?? null, error: null, count };
  }
  return { data: rows, error: null, count };
}

export async function executeQuerySpec(
  ctx: DbExecContext,
  spec: QuerySpec,
  isBrowser: boolean
): Promise<DbResult> {
  try {
    assertValidTable(spec.table, isBrowser);

    return await withDbContext(ctx, async (tx) => {
      const tableSql = `public.${qIdent(spec.table)}`;
      const alias = 't0';

      if (spec.action === 'select') {
        const state: SqlBuilderState = { params: [], aliasCounter: 0 };
        const { rootFilters, embedFilters } = partitionFilters(spec.filters);
        const { selectSql, innerExistsClauses, embeddedKeys } = buildSelectList(
          spec.table,
          alias,
          spec.columns,
          isBrowser,
          state,
          embedFilters
        );
        const whereSql = buildWhereClause(
          spec.table,
          alias,
          rootFilters,
          innerExistsClauses,
          isBrowser,
          state
        );

        let count: number | null = null;
        if (spec.selectOptions?.count === 'exact') {
          const countSql = `SELECT COUNT(*)::bigint AS total FROM ${tableSql} ${alias} ${whereSql}`;
          const countRows = (await tx.unsafe(countSql, state.params)) as Array<{
            total: string | number;
          }>;
          count = Number(countRows[0]?.total ?? 0);
        }

        if (spec.selectOptions?.head) {
          return { data: null, error: null, count };
        }

        const orderSql = buildOrderClause(
          spec.table,
          alias,
          spec.orders,
          isBrowser
        );
        let limitOffsetSql = '';
        if (spec.range) {
          const limitVal = Math.max(0, spec.range.to - spec.range.from + 1);
          const offsetVal = Math.max(0, spec.range.from);
          limitOffsetSql = `LIMIT ${limitVal} OFFSET ${offsetVal}`;
        } else if (spec.limit !== undefined) {
          limitOffsetSql = `LIMIT ${Math.max(0, Math.floor(spec.limit))}`;
        }

        const sql = `SELECT ${selectSql} FROM ${tableSql} ${alias} ${whereSql} ${orderSql} ${limitOffsetSql}`;
        const rawRows = (await tx.unsafe(sql, state.params)) as Record<
          string,
          unknown
        >[];
        const rows = rawRows.map((r) =>
          normalizeRow(spec.table, r, embeddedKeys)
        );
        return applySingleMode(rows, spec.single, count);
      }

      if (spec.action === 'insert' || spec.action === 'upsert') {
        const rowsInput = (
          Array.isArray(spec.values)
            ? spec.values
            : spec.values
              ? [spec.values]
              : []
        ) as Record<string, unknown>[];
        if (rowsInput.length === 0) {
          return applySingleMode([], spec.single, null);
        }

        const colSet = new Set<string>();
        for (const row of rowsInput) {
          for (const key of Object.keys(row)) {
            if (row[key] !== undefined) {
              assertValidColumn(spec.table, key, isBrowser);
              colSet.add(key);
            }
          }
        }
        const cols = [...colSet];
        const state: SqlBuilderState = { params: [], aliasCounter: 0 };

        let insertSql: string;
        if (cols.length === 0) {
          insertSql = `INSERT INTO ${tableSql} AS ${alias} DEFAULT VALUES`;
        } else {
          const colList = cols.map(qIdent).join(', ');
          const valueTuples = rowsInput.map((row) => {
            const tuple = cols.map((col) => {
              if (row[col] === undefined) return 'DEFAULT';
              const colType = assertValidColumn(spec.table, col, isBrowser);
              return addParam(state, row[col], colType);
            });
            return `(${tuple.join(', ')})`;
          });
          insertSql = `INSERT INTO ${tableSql} AS ${alias} (${colList}) VALUES ${valueTuples.join(', ')}`;
        }

        if (spec.action === 'upsert') {
          const conflictCols = spec.upsertOptions?.onConflict
            ? spec.upsertOptions.onConflict
                .split(',')
                .map((c) => c.trim())
                .filter(Boolean)
            : ['id'];
          for (const c of conflictCols) {
            assertValidColumn(spec.table, c, isBrowser);
          }
          const conflictTarget = `(${conflictCols.map(qIdent).join(', ')})`;
          if (spec.upsertOptions?.ignoreDuplicates) {
            insertSql += ` ON CONFLICT ${conflictTarget} DO NOTHING`;
          } else {
            const updateCols = cols.filter((c) => !conflictCols.includes(c));
            if (updateCols.length > 0) {
              const sets = updateCols
                .map((c) => `${qIdent(c)} = EXCLUDED.${qIdent(c)}`)
                .join(', ');
              insertSql += ` ON CONFLICT ${conflictTarget} DO UPDATE SET ${sets}`;
            } else {
              insertSql += ` ON CONFLICT ${conflictTarget} DO NOTHING`;
            }
          }
        }

        if (!spec.returning) {
          await tx.unsafe(insertSql, state.params);
          return { data: null, error: null, count: null };
        }

        const { selectSql, embeddedKeys } = buildSelectList(
          spec.table,
          alias,
          spec.returningColumns,
          isBrowser,
          state,
          new Map()
        );
        const sql = `${insertSql} RETURNING ${selectSql}`;
        const rawRows = (await tx.unsafe(sql, state.params)) as Record<
          string,
          unknown
        >[];
        const rows = rawRows.map((r) =>
          normalizeRow(spec.table, r, embeddedKeys)
        );
        return applySingleMode(rows, spec.single, null);
      }

      if (spec.action === 'update') {
        const patch = (spec.values ?? {}) as Record<string, unknown>;
        const entries = Object.entries(patch).filter(
          ([, v]) => v !== undefined
        );
        if (entries.length === 0) {
          return { data: spec.returning ? [] : null, error: null, count: null };
        }

        const state: SqlBuilderState = { params: [], aliasCounter: 0 };
        const sets = entries.map(([col, val]) => {
          const colType = assertValidColumn(spec.table, col, isBrowser);
          return `${qIdent(col)} = ${addParam(state, val, colType)}`;
        });
        const { rootFilters } = partitionFilters(spec.filters);
        const whereSql = buildWhereClause(
          spec.table,
          alias,
          rootFilters,
          [],
          isBrowser,
          state
        );

        let sql = `UPDATE ${tableSql} AS ${alias} SET ${sets.join(', ')} ${whereSql}`;
        if (!spec.returning) {
          await tx.unsafe(sql, state.params);
          return { data: null, error: null, count: null };
        }

        const { selectSql, embeddedKeys } = buildSelectList(
          spec.table,
          alias,
          spec.returningColumns,
          isBrowser,
          state,
          new Map()
        );
        sql += ` RETURNING ${selectSql}`;
        const rawRows = (await tx.unsafe(sql, state.params)) as Record<
          string,
          unknown
        >[];
        const rows = rawRows.map((r) =>
          normalizeRow(spec.table, r, embeddedKeys)
        );
        return applySingleMode(rows, spec.single, null);
      }

      if (spec.action === 'delete') {
        const state: SqlBuilderState = { params: [], aliasCounter: 0 };
        const { rootFilters } = partitionFilters(spec.filters);
        const whereSql = buildWhereClause(
          spec.table,
          alias,
          rootFilters,
          [],
          isBrowser,
          state
        );
        let sql = `DELETE FROM ${tableSql} AS ${alias} ${whereSql}`;
        if (!spec.returning) {
          if (spec.deleteOptions?.count === 'exact') {
            const deleted = (await tx.unsafe(
              `${sql} RETURNING 1`,
              state.params
            )) as unknown[];
            return { data: null, error: null, count: deleted.length };
          }
          await tx.unsafe(sql, state.params);
          return { data: null, error: null, count: null };
        }
        const { selectSql, embeddedKeys } = buildSelectList(
          spec.table,
          alias,
          spec.returningColumns,
          isBrowser,
          state,
          new Map()
        );
        sql += ` RETURNING ${selectSql}`;
        const rawRows = (await tx.unsafe(sql, state.params)) as Record<
          string,
          unknown
        >[];
        const rows = rawRows.map((r) =>
          normalizeRow(spec.table, r, embeddedKeys)
        );
        return applySingleMode(
          rows,
          spec.single,
          spec.deleteOptions?.count === 'exact' ? rows.length : null
        );
      }

      return {
        data: null,
        error: { message: `Unsupported action: ${spec.action}` },
      };
    });
  } catch (err) {
    return { data: null, error: toDbError(err), count: null };
  }
}

export async function executeRpcSpec(
  ctx: DbExecContext,
  spec: RpcSpec,
  isBrowser: boolean
): Promise<DbResult> {
  try {
    const meta = RPC_ALLOWLIST[spec.fn];
    if (!meta) {
      throw new Error(`RPC function not allowed: ${spec.fn}`);
    }
    if (isBrowser && !meta.browserAllowed) {
      throw new Error(`RPC function not accessible from browser: ${spec.fn}`);
    }

    const args = spec.args ?? {};
    const argParts: string[] = [];
    const params: unknown[] = [];

    for (const [paramName, rawValue] of Object.entries(args)) {
      if (rawValue === undefined) continue;
      const pgType = meta.params[paramName];
      if (!pgType) {
        throw new Error(`Unknown RPC parameter ${spec.fn}.${paramName}`);
      }
      const serialized =
        pgType === 'jsonb'
          ? rawValue === null
            ? null
            : typeof rawValue === 'string'
              ? rawValue
              : JSON.stringify(rawValue)
          : rawValue instanceof Date
            ? rawValue.toISOString()
            : rawValue;
      params.push(serialized);
      const pgCast =
        pgType === 'jsonb'
          ? 'text::jsonb'
          : pgType === 'json'
            ? 'text::json'
            : pgType;
      argParts.push(`${qIdent(paramName)} => $${params.length}::${pgCast}`);
    }

    const callSql = `public.${qIdent(spec.fn)}(${argParts.join(', ')})`;

    return await withDbContext(ctx, async (tx) => {
      if (meta.returns === 'void') {
        await tx.unsafe(`SELECT ${callSql}`, params);
        return { data: null, error: null };
      }
      if (meta.returns === 'scalar' || meta.returns === 'json') {
        const rows = (await tx.unsafe(
          `SELECT ${callSql} AS result`,
          params
        )) as Array<{ result: unknown }>;
        let val = rows[0]?.result ?? null;
        if (meta.returns === 'json' && typeof val === 'string') {
          try {
            val = JSON.parse(val);
          } catch {
            // keep string
          }
        } else if (val instanceof Date) {
          val = val.toISOString();
        }
        return { data: val, error: null };
      }

      const rows = (await tx.unsafe(
        `SELECT to_jsonb(r) AS row FROM ${callSql} r`,
        params
      )) as Array<{ row: unknown }>;
      const parsed = rows.map((entry) => {
        if (typeof entry.row === 'string') {
          try {
            return JSON.parse(entry.row);
          } catch {
            return entry.row;
          }
        }
        return entry.row;
      });
      return { data: parsed, error: null };
    });
  } catch (err) {
    return { data: null, error: toDbError(err) };
  }
}
