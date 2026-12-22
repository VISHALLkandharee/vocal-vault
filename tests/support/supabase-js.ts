// Stand-in for supabase-js inside the edge functions: the few calls they make, run against the test database.
import type { Database } from './database';

let db: Database;
export const useDatabase = (d: Database) => (db = d);
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string; status?: number } | null };

const attempt = async (fn: () => Promise<unknown>): Promise<Result> => {
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    return { data: null, error: { message: (e as Error).message } };
  }
};
const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
const rows = async (sql: string, params: unknown[]) =>
  (await db.query<Row>(sql, params)).rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])));

/** Calls a database function by argument name, as Supabase's REST layer does. */
export async function callFunction(name: string, args: Row, run: Pick<Database, 'query'> = db) {
  const keys = Object.keys(args);
  const values = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
  const r = await run.query<{ v: unknown }>(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as v`, values);
  return plain(r.rows[0]?.v ?? null);
}

class Query implements PromiseLike<Result> {
  private where: string[] = [];
  private params: unknown[] = [];
  private max = '';
  constructor(
    private table: string,
    private columns = '*',
    private values?: Row,
  ) {}
  select(columns: string) {
    this.columns = columns;
    return this;
  }
  update(values: Row) {
    this.values = values;
    return this;
  }
  private add(col: string, op: string, v: unknown) {
    this.params.push(v);
    this.where.push(`${col} ${op} $${this.params.length}`);
    return this;
  }
  eq = (col: string, v: unknown) => this.add(col, '=', v);
  lte = (col: string, v: unknown) => this.add(col, '<=', v);
  not(col: string) {
    this.where.push(`${col} is not null`);
    return this;
  }
  limit(n: number) {
    this.max = ` limit ${n}`;
    return this;
  }
  private async run() {
    const cond = this.where.length ? ' where ' + this.where.join(' and ') : '';
    if (!this.values) return rows(`select ${this.columns} from public.${this.table}${cond}${this.max}`, this.params);
    const set = Object.entries(this.values).map(([k, v]) => `${k} = $${this.params.push(v)}`);
    return rows(`update public.${this.table} set ${set.join(', ')}${cond}`, this.params);
  }
  maybeSingle = () => attempt(async () => (await this.run())[0] ?? null);
  single = this.maybeSingle;
  then<A, B>(ok?: ((r: Result) => A | PromiseLike<A>) | null, no?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return attempt(() => this.run()).then(ok, no);
  }
}

const userById = async (id: string) => (await rows('select id, email from auth.users where id = $1', [id]))[0];
export const createClient = () => ({
  from: (table: string) => new Query(table),
  rpc: (name: string, args: Row) => attempt(() => callFunction(name, args)),
  auth: {
    getUser: async (token: string) => {
      const c = JSON.parse(atob(token.split('.')[1] || 'e30='));
      const live = c.session_id && (await rows('select 1 from auth.sessions where id = $1', [c.session_id])).length;
      return live ? { data: { user: await userById(c.sub) }, error: null } : { data: { user: null }, error: { message: 'session missing' } };
    },
    admin: {
      getUserById: async (id: string) => {
        const user = await userById(id);
        return { data: { user: user ?? null }, error: user ? null : { message: 'User not found', status: 404 } };
      },
      deleteUser: (id: string) => attempt(() => rows('delete from auth.users where id = $1', [id])),
    },
  },
});
