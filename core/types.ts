/** One saved login. Field names are part of the storage format: never rename them. */
export interface Entry {
  id: string;
  service: string;
  keyName: string;
  aliases?: string[];
  /** Domains this login may be filled on (extension only; the web app keeps them untouched). */
  sites?: string[];
  username?: string;
  password: string;
  notes?: string;
  created?: number;
  updated?: number;
  used?: number;
}

/** The decrypted vault. */
export interface VaultData {
  entries: Entry[];
  /** Tombstones: entry id -> time it was deleted, so other devices delete it too. */
  deleted?: Record<string, number>;
  created?: number;
  updated?: number;
}

/** The encrypted vault: what is stored on the device, in backups and on the server. */
export interface VaultBlob {
  app: 'vocal-vault';
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string;
  iv: string;
  ct: string;
}

export interface OpenVault {
  key: CryptoKey;
  salt: Bytes;
  iter: number;
  data: VaultData;
}

/** A signed-in account session. */
export interface Session {
  email: string;
  access: string;
  refresh: string;
  exp: number;
}

export interface AccountStatus {
  plan: 'trial' | 'free' | 'pro';
  trial_ends_at: string;
  pro_until: string | null;
  sync: boolean;
  subscription_status: string | null;
  has_subscription: boolean;
  /** When a cancelled plan ends; null while it renews. Missing until the server has been updated. */
  plan_ends_at?: string | null;
  delete_after: string | null;
  vault_version: number | null;
  vault_updated_at: string | null;
}

/** AES-GCM encrypted key material. */
export interface Wrapped {
  iv: string;
  ct: string;
}

/** What the server keeps for a recovery code. None of it can open a vault without the code. */
export interface ServerRecovery {
  salt: string;
  wk: Wrapped;
  wr: Wrapped;
  ver: string;
}

export type Bytes = Uint8Array<ArrayBuffer>;
