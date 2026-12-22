// Runs the built extension with a stand-in for Chrome's extension API: storage, messages, tabs, permissions and alarms.
import type { BrowserContext, Page } from 'playwright';

type Store = Record<string, unknown>;

/** Runs in each extension page, before its own scripts. */
function fakeChrome() {
  const call = (op: string, ...args: unknown[]) => (window as unknown as { __ext: (op: string, args: unknown[]) => Promise<any> }).__ext(op, args);
  type Listener = (...a: any[]) => unknown;
  const event = () => {
    const listeners: Listener[] = [];
    return { listeners, addListener: (f: Listener) => void listeners.push(f) };
  };
  const area = (name: string) => ({
    get: (k: string | string[]) => call('get', name, [k].flat()),
    set: (v: object) => call('set', name, JSON.parse(JSON.stringify(v))),
    remove: (k: string | string[]) => call('remove', name, [k].flat()),
  });
  const onMessage = event();
  const onAlarm = event();
  Object.assign(window, {
    __deliver: (msg: unknown, sender: unknown) =>
      new Promise((done) => {
        let waits = false;
        for (const f of onMessage.listeners) if (f(msg, sender, done) === true) waits = true;
        if (!waits) setTimeout(done, 0);
      }),
    __alarm: (name: string) => Promise.all(onAlarm.listeners.map((f) => f({ name }))),
    chrome: {
      storage: { local: area('local'), session: area('session') },
      runtime: {
        onMessage,
        onInstalled: event(),
        sendMessage: (m: unknown) => call('message', m, location.pathname.endsWith('/save.html') || !location.pathname.startsWith('/ext')),
        getManifest: () => ({ version: 'test' }),
        getURL: (p: string) => location.origin + '/ext/' + p,
      },
      alarms: { onAlarm, get: async () => undefined, create: () => {} },
      tabs: { query: () => call('activeTab'), create: (o: { url: string }) => call('opened', o.url), sendMessage: async () => {} },
      scripting: {
        executeScript: (o: { func: Function; args: unknown[] }) => call('inPage', o.func.toString(), o.args),
        getRegisteredContentScripts: async () => [],
        registerContentScripts: async () => {},
      },
      permissions: { onAdded: event(), onRemoved: event(), contains: async () => false, request: async () => true, remove: async () => true },
      tts: { stop: () => {}, speak: (_t: string, o: { onEvent: Listener }) => setTimeout(() => o.onEvent({ type: 'end' }), 5) },
      offscreen: { Reason: { CLIPBOARD: 'CLIPBOARD' }, hasDocument: async () => true, closeDocument: async () => {} },
    },
  });
  Object.defineProperty(window, 'close', { value: () => {} });
}

export async function installExtension(context: BrowserContext, origin: string) {
  const areas: Record<string, Store> = { local: {}, session: {} };
  const opened: string[] = [];
  /** Runs before the extension stores something, to make that slow. */
  const hooks: { beforeSet?: (v: Store) => Promise<void> | void } = {};
  let background: Page | undefined;
  /** The website the popup is opened on. */
  let site: { page: Page; url: string } | undefined;
  const deliver = (msg: unknown, tab?: { id: number; url: string }) =>
    background!.evaluate(([m, t]) => (window as any).__deliver(m, t ? { tab: { id: t.id }, url: t.url } : {}), [msg, tab] as const);

  const ops: Record<string, (...a: any[]) => unknown> = {
    get: (area: string, keys: string[]) => Object.fromEntries(keys.filter((k) => k in areas[area]!).map((k) => [k, areas[area]![k]])),
    set: async (area: string, v: Store) => {
      await hooks.beforeSet?.(v);
      Object.assign(areas[area]!, v);
    },
    remove: (area: string, keys: string[]) => keys.forEach((k) => delete areas[area]![k]),
    message: (m: unknown, fromPage: boolean) => (background ? deliver(m, fromPage && site ? { id: 1, url: site.url } : undefined) : undefined),
    activeTab: () => (site ? [{ id: 1, url: site.url }] : []),
    opened: (url: string) => void opened.push(url),
    inPage: async (source: string, args: unknown[]) => [{ result: await site!.page.evaluate(`(${source})(...${JSON.stringify(args)})`) }],
  };
  await context.exposeBinding('__ext', (_src, op: string, args: unknown[]) => ops[op]!(...args));
  await context.addInitScript(fakeChrome);
  return {
    areas,
    hooks,
    opened,
    async startBackground() {
      background = await context.newPage();
      await background.goto(origin + '/ext/offscreen.html');
      await background.addScriptTag({ url: origin + '/ext/background.js' });
    },
    alarm: (name: string) => background!.evaluate((n) => (window as any).__alarm(n), name),
    /** A message as the capture script on a website would send it. */
    fromSite: (msg: object, url: string) => deliver(msg, { id: 1, url }) as Promise<any>,
    visit: (page: Page | undefined, url = '') => (site = page && { page, url }),
  };
}
export type Extension = Awaited<ReturnType<typeof installExtension>>;
