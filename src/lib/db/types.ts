export interface DbError {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DbResult<T = any> =
  | { data: T; error: null; count?: number | null }
  | { data: null; error: DbError; count?: number | null };

export type PostgrestError = DbError;

export interface AuthUser {
  id: string;
  email: string;
  email_confirmed_at?: string | null;
  created_at?: string;
  updated_at?: string;
  user_metadata: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}

export interface AuthSession {
  user: AuthUser;
  expires_at?: number;
}

export type EmailOtpType =
  | "signup"
  | "invite"
  | "magiclink"
  | "recovery"
  | "email_change"
  | "email";

export type AuthChangeEvent =
  | "INITIAL_SESSION"
  | "SIGNED_IN"
  | "SIGNED_OUT"
  | "USER_UPDATED";

export type RealtimeEventType = "INSERT" | "UPDATE" | "DELETE";

export interface RealtimePostgresChangesFilter {
  event: "*" | RealtimeEventType;
  schema?: string;
  table: string;
  filter?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface RealtimePayload<T = any> {
  eventType: RealtimeEventType;
  table: string;
  schema: string;
  new: T;
  old: Partial<T>;
}

export interface RealtimeChannel {
  on(
    type: "postgres_changes",
    filter: RealtimePostgresChangesFilter,
    callback: (payload: RealtimePayload) => void,
  ): RealtimeChannel;
  subscribe(callback?: (status: string) => void): RealtimeChannel;
  unsubscribe(): void;
}

export interface StorageBucketApi {
  upload(
    path: string,
    file: Blob | File | ArrayBuffer | Uint8Array | Buffer,
    options?: {
      cacheControl?: string;
      upsert?: boolean;
      contentType?: string;
    },
  ): Promise<{ data: { path: string } | null; error: DbError | null }>;
  remove(
    paths: string[],
  ): Promise<{ data: { path: string }[] | null; error: DbError | null }>;
  createSignedUrl(
    path: string,
    expiresIn: number,
  ): Promise<{ data: { signedUrl: string } | null; error: DbError | null }>;
}

export interface AuthApi {
  getUser(): Promise<{
    data: { user: AuthUser | null };
    error: DbError | null;
  }>;
  getSession(): Promise<{
    data: { session: AuthSession | null };
    error: DbError | null;
  }>;
  onAuthStateChange(
    callback: (event: AuthChangeEvent, session: AuthSession | null) => void,
  ): { data: { subscription: { unsubscribe: () => void } } };
  signInWithPassword(credentials: {
    email: string;
    password: string;
  }): Promise<{
    data: { user: AuthUser | null; session: AuthSession | null };
    error: DbError | null;
  }>;
  signUp(params: {
    email: string;
    password: string;
    options?: {
      data?: Record<string, unknown>;
      emailRedirectTo?: string;
    };
  }): Promise<{
    data: { user: AuthUser | null; session: AuthSession | null };
    error: DbError | null;
  }>;
  signOut(options?: { scope?: "global" | "local" | "others" }): Promise<{
    error: DbError | null;
  }>;
  updateUser(attributes: {
    email?: string;
    password?: string;
    data?: Record<string, unknown>;
  }): Promise<{
    data: { user: AuthUser | null };
    error: DbError | null;
  }>;
  resetPasswordForEmail(
    email: string,
    options?: { redirectTo?: string },
  ): Promise<{ data: Record<string, never> | null; error: DbError | null }>;
  exchangeCodeForSession(code: string): Promise<{
    data: { user: AuthUser | null; session: AuthSession | null };
    error: DbError | null;
  }>;
  verifyOtp(params: {
    type: EmailOtpType;
    token_hash: string;
  }): Promise<{
    data: { user: AuthUser | null; session: AuthSession | null };
    error: DbError | null;
  }>;
}

export interface FilterOp {
  type:
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "like"
    | "ilike"
    | "ilikeAnyOf"
    | "is"
    | "in"
    | "contains"
    | "containedBy"
    | "overlaps"
    | "not"
    | "or"
    | "filter";
  column?: string;
  operator?: string;
  value?: unknown;
}

export interface OrderSpec {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
  referencedTable?: string;
}

export interface QuerySpec {
  table: string;
  action: "select" | "insert" | "update" | "upsert" | "delete";
  columns?: string;
  selectOptions?: {
    count?: "exact" | "planned" | "estimated";
    head?: boolean;
  };
  returning?: boolean;
  returningColumns?: string;
  values?: object | object[];
  upsertOptions?: {
    onConflict?: string;
    ignoreDuplicates?: boolean;
  };
  deleteOptions?: {
    count?: "exact" | "planned" | "estimated";
  };
  filters: FilterOp[];
  orders: OrderSpec[];
  limit?: number;
  range?: { from: number; to: number };
  single?: "single" | "maybeSingle";
}

export interface RpcSpec {
  fn: string;
  args?: Record<string, unknown>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface QueryBuilder<T = any> extends PromiseLike<DbResult<T>> {
  select(
    columns?: string,
    options?: { count?: "exact" | "planned" | "estimated"; head?: boolean },
  ): QueryBuilder<T>;
  insert(
    values: object | object[],
    options?: { defaultToNull?: boolean },
  ): QueryBuilder<T>;
  update(values: object): QueryBuilder<T>;
  upsert(
    values: object | object[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean },
  ): QueryBuilder<T>;
  delete(options?: {
    count?: "exact" | "planned" | "estimated";
  }): QueryBuilder<T>;
  filter(column: string, operator: string, value: unknown): QueryBuilder<T>;
  eq(column: string, value: unknown): QueryBuilder<T>;
  neq(column: string, value: unknown): QueryBuilder<T>;
  gt(column: string, value: unknown): QueryBuilder<T>;
  gte(column: string, value: unknown): QueryBuilder<T>;
  lt(column: string, value: unknown): QueryBuilder<T>;
  lte(column: string, value: unknown): QueryBuilder<T>;
  like(column: string, pattern: string): QueryBuilder<T>;
  ilike(column: string, pattern: string): QueryBuilder<T>;
  ilikeAnyOf(column: string, patterns: string[]): QueryBuilder<T>;
  is(column: string, value: null | boolean): QueryBuilder<T>;
  in(column: string, values: unknown[]): QueryBuilder<T>;
  contains(column: string, value: unknown): QueryBuilder<T>;
  containedBy(column: string, value: unknown): QueryBuilder<T>;
  overlaps(column: string, value: unknown): QueryBuilder<T>;
  not(column: string, operator: string, value: unknown): QueryBuilder<T>;
  or(filters: string): QueryBuilder<T>;
  order(
    column: string,
    options?: {
      ascending?: boolean;
      nullsFirst?: boolean;
      referencedTable?: string;
    },
  ): QueryBuilder<T>;
  limit(count: number): QueryBuilder<T>;
  range(from: number, to: number): QueryBuilder<T>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  single<R = any>(): QueryBuilder<R>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  maybeSingle<R = any>(): QueryBuilder<R>;
  abortSignal(signal: AbortSignal): QueryBuilder<T>;
}

export interface DbClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): QueryBuilder<any[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc(fn: string, args?: Record<string, unknown>): Promise<DbResult<any>>;
  auth: AuthApi;
  storage: {
    from(bucket: string): StorageBucketApi;
  };
  channel(name: string): RealtimeChannel;
  removeChannel(channel: RealtimeChannel): void;
}

export type SupabaseClient = DbClient;
export type User = AuthUser;
