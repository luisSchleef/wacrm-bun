import type { DbResult, QueryBuilder, QuerySpec } from "./types";

export function createQueryBuilder(
  table: string,
  executor: (spec: QuerySpec, signal?: AbortSignal) => Promise<DbResult>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): QueryBuilder<any> {
  const spec: QuerySpec = {
    table,
    action: "select",
    filters: [],
    orders: [],
  };
  let signal: AbortSignal | undefined;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const builder: QueryBuilder<any> = {
    select(columns, options) {
      if (spec.action === "select") {
        spec.columns = columns;
        spec.selectOptions = options;
      } else {
        spec.returning = true;
        spec.returningColumns = columns;
      }
      return builder;
    },
    insert(values) {
      spec.action = "insert";
      spec.values = values;
      return builder;
    },
    update(values) {
      spec.action = "update";
      spec.values = values;
      return builder;
    },
    upsert(values, options) {
      spec.action = "upsert";
      spec.values = values;
      spec.upsertOptions = options;
      return builder;
    },
    delete(options) {
      spec.action = "delete";
      spec.deleteOptions = options;
      return builder;
    },
    filter(column, operator, value) {
      spec.filters.push({ type: "filter", column, operator, value });
      return builder;
    },
    eq(column, value) {
      spec.filters.push({ type: "eq", column, value });
      return builder;
    },
    neq(column, value) {
      spec.filters.push({ type: "neq", column, value });
      return builder;
    },
    gt(column, value) {
      spec.filters.push({ type: "gt", column, value });
      return builder;
    },
    gte(column, value) {
      spec.filters.push({ type: "gte", column, value });
      return builder;
    },
    lt(column, value) {
      spec.filters.push({ type: "lt", column, value });
      return builder;
    },
    lte(column, value) {
      spec.filters.push({ type: "lte", column, value });
      return builder;
    },
    like(column, pattern) {
      spec.filters.push({ type: "like", column, value: pattern });
      return builder;
    },
    ilike(column, pattern) {
      spec.filters.push({ type: "ilike", column, value: pattern });
      return builder;
    },
    ilikeAnyOf(column, patterns) {
      spec.filters.push({ type: "ilikeAnyOf", column, value: patterns });
      return builder;
    },
    is(column, value) {
      spec.filters.push({ type: "is", column, value });
      return builder;
    },
    in(column, values) {
      spec.filters.push({ type: "in", column, value: values });
      return builder;
    },
    contains(column, value) {
      spec.filters.push({ type: "contains", column, value });
      return builder;
    },
    containedBy(column, value) {
      spec.filters.push({ type: "containedBy", column, value });
      return builder;
    },
    overlaps(column, value) {
      spec.filters.push({ type: "overlaps", column, value });
      return builder;
    },
    not(column, operator, value) {
      spec.filters.push({ type: "not", column, operator, value });
      return builder;
    },
    or(filters) {
      spec.filters.push({ type: "or", value: filters });
      return builder;
    },
    order(column, options) {
      spec.orders.push({
        column,
        ascending: options?.ascending ?? true,
        nullsFirst: options?.nullsFirst,
        referencedTable: options?.referencedTable,
      });
      return builder;
    },
    limit(count) {
      spec.limit = count;
      return builder;
    },
    range(from, to) {
      spec.range = { from, to };
      return builder;
    },
    single() {
      spec.single = "single";
      return builder;
    },
    maybeSingle() {
      spec.single = "maybeSingle";
      return builder;
    },
    abortSignal(s) {
      signal = s;
      return builder;
    },
    then(onfulfilled, onrejected) {
      return executor(spec, signal).then(onfulfilled, onrejected);
    },
  };

  return builder;
}
