// Writes a typed list of every element id in a page, so $('uPw') is an HTMLInputElement and a wrong id fails the type check.
import { readFileSync, writeFileSync } from 'node:fs';

const TAGS = {
  input: 'HTMLInputElement', button: 'HTMLButtonElement', form: 'HTMLFormElement', dialog: 'HTMLDialogElement',
  select: 'HTMLSelectElement', textarea: 'HTMLTextAreaElement', details: 'HTMLDetailsElement', img: 'HTMLImageElement',
}; // prettier-ignore

export function elementTypes(html) {
  const ids = [...html.matchAll(/<([a-z0-9]+)\b[^>]*?\sid="([^"]+)"/g)].map(([, tag, id]) => `  ${id}: ${TAGS[tag] ?? 'HTMLElement'};`);
  return `// Generated from the page's HTML by scripts/gen-elements.mjs. Don't edit.\nexport interface ElementIds {\n${ids.join('\n')}\n}\n`;
}
export const PAGES = [
  ['app/index.html', 'app/src/elements.ts'],
  ['extension/public/popup.html', 'extension/src/popup-elements.ts'],
  ['extension/public/save.html', 'extension/src/save-elements.ts'],
];
export function generate() {
  for (const [page, out] of PAGES) writeFileSync(out, elementTypes(readFileSync(page, 'utf8')));
}
if (import.meta.filename === process.argv[1]) generate();
