import type { Entry, VaultData } from '@core';

export const entry = (over: Partial<Entry> & { service: string }): Entry => ({
  id: over.service.toLowerCase().replace(/\W+/g, '-'),
  keyName: over.service.toLowerCase(),
  aliases: [],
  username: 'me@example.com',
  password: 'pw-' + over.service,
  notes: '',
  created: 1_796_000_000_000,
  updated: 1_796_000_000_000,
  ...over,
});
export const sample = (): VaultData => ({
  entries: [
    entry({ service: 'Instagram', keyName: 'insta', aliases: ['gram', 'my photos'], sites: ['instagram.com'] }),
    entry({ service: 'Gmail', keyName: 'gmail work', password: 'pä$$ "wörd" 密码 🔐', notes: 'line 1\nline 2 <b>&amp;</b>' }),
    entry({ service: 'Gmail Personal', id: 'gmail-2', keyName: 'gmail personal' }),
    entry({ service: 'Meezan Bank', keyName: 'bank', sites: ['meezanbank.com.pk'] }),
    entry({ service: 'Netflix', keyName: 'netflix' }),
  ],
  deleted: { gone: Date.now() - 1000 },
  created: 1_796_000_000_000,
  updated: 1_796_000_500_000,
});
