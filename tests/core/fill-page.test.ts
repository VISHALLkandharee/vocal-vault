import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import path from 'node:path';

// Runs the function the way Chrome does: from the built extension's source, inside a page with nothing else around it.
let source: string;
beforeAll(async () => {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, target: 'chrome116', minify: false, lib: { entry: path.resolve('core/fill-page.ts'), formats: ['es'], fileName: 'x' } },
  });
  source = (out as { output: { code: string }[] }[])[0]!.output[0]!.code.replace(/export \{[^}]*\};?/, '');
});
function fill(html: string, user = 'me', pw = 'secret') {
  const { window } = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.com/' });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 20 }) as DOMRect;
  const seen: string[] = [];
  window.document.addEventListener('input', (e) => seen.push((e.target as HTMLInputElement).id));
  const result = window.eval(`${source}; fillPage(${JSON.stringify(user)}, ${JSON.stringify(pw)})`);
  const value = (id: string) => window.document.querySelector<HTMLInputElement>('#' + id)!.value;
  return { result, value, seen };
}

describe('autofill', () => {
  it('fills a normal login form and tells the page about it', () => {
    const f = fill('<form><input id=u name=email><input id=p type=password></form>');
    expect(f.result).toEqual({ user: true, pw: true, host: 'example.com' });
    expect([f.value('u'), f.value('p')]).toEqual(['me', 'secret']);
    expect(f.seen).toEqual(['u', 'p']);
  });
  it('leaves the search box alone', () => {
    const f = fill('<input id=q name=search><form><input id=u name=user><input id=p type=password></form>');
    expect([f.value('q'), f.value('u')]).toEqual(['', 'me']);
  });
  it('fills only the username on the first step of a two-step login', () => {
    expect(fill('<input id=u type=email>').result).toMatchObject({ user: true, pw: false });
  });
  it('prefers the current password over a new-password field, and never types a password into a visible text box', () => {
    const f = fill('<form><input id=n type=password autocomplete=new-password><input id=p type=password></form><input id=t>');
    expect([f.value('n'), f.value('p'), f.value('t')]).toEqual(['', 'secret', '']);
  });
  it('reports when there is no login form', () => expect(fill('<p>hi</p>').result).toMatchObject({ user: false, pw: false }));
});
