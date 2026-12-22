// The version that was live before this repo was rebuilt (Dec 20, 2026), loaded as it was. See tests/legacy/README.md.
import { readFileSync } from 'node:fs';
import type { AccountStatus, Bytes, Entry, OpenVault, Session, ServerRecovery, VaultBlob, VaultData, Wrapped } from '@core';

const file = (p: string) => readFileSync(new URL('../legacy/' + p, import.meta.url), 'utf8');

interface OldCore {
  deriveKey(pw: string, salt: Bytes, iter: number): Promise<CryptoKey>;
  exportKey(k: CryptoKey): Promise<string>;
  seal(k: CryptoKey, salt: Bytes, iter: number, d: VaultData): Promise<VaultBlob>;
  openWithKey(b: VaultBlob, k: CryptoKey): Promise<VaultData>;
  openWithPassword(b: VaultBlob, pw: string): Promise<OpenVault>;
  strength(p: string): unknown;
  norm(s: string): string;
  core(s: string): string[];
  score(q: string, e: Entry): number;
  rank(es: Entry[], alts: string[], host?: string): { e: Entry; s: number }[];
  intent(t: string): unknown;
  baseDomain(h: string): string;
  cleanSite(s: string): string;
  b64(b: Bytes): string;
}
interface OldSync {
  authHash(pw: string, email: string): Promise<string>;
  merge(a: VaultData, b: VaultData): VaultData;
  connect(o: object): Promise<OpenVault & { session: Session; blob: VaultBlob; created: boolean }>;
  syncOnce(ctx: object): Promise<{ changed?: boolean; pushed?: boolean; pwChanged?: boolean }>;
  setRecovery(s: Session, r: ServerRecovery): Promise<void>;
  status(s: Session): Promise<AccountStatus | null>;
  fresh(s: Session): Promise<Session>;
}
interface OldRecovery {
  makeRec(k: CryptoKey, salt: string): Promise<{ code: string; rec: ServerRecovery }>;
  codeBytes(c: string): Bytes | null;
  recKeys(b: Bytes): Promise<{ wRaw: Bytes; proof: string; ver: string }>;
  aesFrom(raw: Bytes, extractable?: boolean): Promise<CryptoKey>;
  unwrapBytes(k: CryptoKey, w: Wrapped): Promise<Bytes>;
}

export const load = (dir: 'web' | 'extension') =>
  new Function(`${file(dir + '/core.js')}\n${file(dir + '/sync.js')}\nreturn { VV, VVSync };`)() as { VV: OldCore; VVSync: OldSync };
export const old = load('web');

const app = file('web/index.html');
const between = (a: string, b: string) => app.slice(app.indexOf(a), app.indexOf(b));
export const oldRecovery = new Function(
  `const te = new TextEncoder();
  ${between('function b64(buf)', 'function randInt')}
  ${between("const REC='vv.recovery.v1'", 'const getRec=')}
  return { makeRec, codeBytes, recKeys, aesFrom, unwrapBytes };`,
)() as OldRecovery;
/** The web app had its own copy of the matcher. */
export const oldAppMatching = new Function(
  'entries',
  `const vault = { entries };
  ${between("const NUM={zero:'0'", '/* ---------- speech out')}
  return { norm, core, score, findBest, intent };`,
) as (entries: Entry[]) => { findBest(alts: string[]): { e: Entry; s: number }[]; core(s: string): string[]; intent(s: string): unknown };
