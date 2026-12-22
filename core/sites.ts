// Which website a login belongs to. Autofill relies on this to refuse look-alike (phishing) pages.
import type { Entry } from './types';

const TWO_LEVEL = new Set(
  (
    'co.uk org.uk ac.uk gov.uk com.pk org.pk edu.pk gov.pk net.pk co.in org.in com.au net.au co.jp com.br co.nz ' +
    'com.sg com.my co.za com.tr com.sa com.mx com.cn com.hk co.kr'
  ).split(' '),
);

export function baseDomain(hostname: string): string {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '')
    .replace(/^www\./, '');
  if (/^[\d.]+$/.test(host) || host === 'localhost' || !host.includes('.')) return host;
  const p = host.split('.');
  const last2 = p.slice(-2).join('.');
  return TWO_LEVEL.has(last2) && p.length >= 3 ? p.slice(-3).join('.') : last2;
}

/** Turns what someone typed ("https://www.Instagram.com/login") into a base domain, or '' if it isn't one. */
export function cleanSite(input: string): string {
  const s = String(input || '').trim();
  if (!s) return '';
  try {
    return baseDomain(new URL(/^[a-z]+:\/\//i.test(s) ? s : 'https://' + s).hostname);
  } catch {
    return '';
  }
}

export function matchesSite(e: Entry, host: string): boolean {
  const b = baseDomain(host);
  return !!b && (e.sites || []).some((s) => baseDomain(s) === b);
}
