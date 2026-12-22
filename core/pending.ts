// Logins that couldn't be synced before the master password was changed on another device. This device's vault is then
// replaced by the account's, which needs the new password. What was here is kept aside, still encrypted with the old key,
// until it can be merged into the new vault.
import { openWithKey, openWithPassword, seal } from './crypto';
import { b64 } from './encoding';
import { merge } from './sync';
import type { OpenVault, VaultBlob, VaultData } from './types';

/** Adds `open` to the vaults kept aside: one per key, so nothing kept earlier is replaced. */
export async function keepAside(list: VaultBlob[], open: OpenVault): Promise<VaultBlob[]> {
  const salt = b64(open.salt);
  const others: VaultBlob[] = [];
  let data = open.data;
  for (const blob of list) {
    const earlier = blob.salt === salt ? await openWithKey(blob, open.key).catch(() => null) : null;
    if (earlier) data = merge(data, earlier);
    else others.push(blob);
  }
  return [...others, await seal(open.key, open.salt, open.iter, data)];
}

/** Opens what was kept aside, with the keys at hand or an earlier master password. `opened` are the blobs that `data` covers. */
export async function openKept(
  list: VaultBlob[],
  keys: { key: CryptoKey; salt: string }[],
  password?: string,
): Promise<{ data: VaultData | null; opened: VaultBlob[] }> {
  let data: VaultData | null = null;
  const opened: VaultBlob[] = [];
  for (const blob of list) {
    const key = keys.find((k) => k.salt === blob.salt)?.key;
    let kept = key ? await openWithKey(blob, key).catch(() => null) : null;
    if (!kept && password)
      kept = await openWithPassword(blob, password).then(
        (v) => v.data,
        () => null,
      );
    if (!kept) continue;
    data = data ? merge(data, kept) : kept;
    opened.push(blob);
  }
  return { data, opened };
}
