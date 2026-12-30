declare namespace Bun {
  interface SQLTransaction {
    unsafe<T = Record<string, unknown>>(
      query: string,
      values?: unknown[]
    ): Promise<T[]>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (strings: TemplateStringsArray, ...values: unknown[]): Promise<any[]>;
  }

  class SQL {
    constructor(url: string | Record<string, unknown>);
    unsafe<T = Record<string, unknown>>(
      query: string,
      values?: unknown[]
    ): Promise<T[]>;
    begin<T>(fn: (tx: SQLTransaction) => Promise<T>): Promise<T>;
    listen(
      channel: string,
      callback: (payload: string) => void
    ): Promise<{ unlisten?: () => Promise<void> }>;
    notify(channel: string, payload: string): Promise<void>;
    close(): Promise<void>;
  }

  interface BunFile {
    exists(): Promise<boolean>;
    arrayBuffer(): Promise<ArrayBuffer>;
    json(): Promise<unknown>;
    text(): Promise<string>;
  }

  function file(path: string): BunFile;
  function write(
    destination: string,
    input: string | Uint8Array | ArrayBuffer | Blob
  ): Promise<number>;

  class CryptoHasher {
    constructor(algorithm: 'sha256' | 'sha512' | 'sha1' | 'md5');
    update(input: string | Uint8Array | ArrayBuffer): this;
    digest(encoding: 'hex' | 'base64' | 'base64url'): string;
  }

  const password: {
    hash(
      password: string,
      options?:
        | {
            algorithm: 'argon2id' | 'argon2d' | 'argon2i';
            memoryCost?: number;
            timeCost?: number;
          }
        | { algorithm: 'bcrypt'; cost?: number }
    ): Promise<string>;
    verify(password: string, hash: string): Promise<boolean>;
  };
}
