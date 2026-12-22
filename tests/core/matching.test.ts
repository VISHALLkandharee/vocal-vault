import { describe, expect, it } from 'vitest';
import { answerTo, baseDomain, cleanSite, core, intent, listNames, matchesSite, pickOption, rank, voiceKeyClash } from '@core';
import { entry, sample } from '../support/data';

const { entries } = sample();
const top = (said: string, host?: string) => rank(entries, [said], host)[0]?.e.service;

describe('voice matching', () => {
  it.each([
    ['insta', 'Instagram'],
    ['give me my insta password', 'Instagram'],
    ['sign into instagram', 'Instagram'],
    ['inster', 'Instagram'],
    ['open the bank', 'Meezan Bank'],
    ['net flix', 'Netflix'],
    ['gmail personal', 'Gmail Personal'],
  ])('“%s” finds %s', (said, service) => expect(top(said)).toBe(service));
  it('finds nothing for a name that isn’t there', () => expect(top('spotify')).toBeUndefined());
  it('prefers the account linked to the website you’re on', () => {
    const two = [entry({ service: 'Work', keyName: 'mail', id: 'a' }), entry({ service: 'Home', keyName: 'mail', id: 'b', sites: ['home.com'] })];
    expect(rank(two, ['mail'], 'login.home.com')[0]!.e.id).toBe('b');
  });
  it('understands commands', () => {
    expect(intent('lock the vault')).toEqual({ type: 'lock' });
    expect(intent('add new netflix')).toEqual({ type: 'add', name: 'netflix' });
    expect(intent('insta')).toEqual({ type: 'get' });
  });
  it('accepts “sign”, “into” and “fill” as voice keys, and as filler otherwise', () => {
    expect(core('fill')).toEqual(['fill']);
    expect(core('fill insta')).toEqual(['insta']);
  });
  it('picks an option by order or by name', () => {
    const [, work, personal] = entries as [never, (typeof entries)[0], (typeof entries)[0]];
    expect(pickOption('the second one', ['the second one'], [work, personal])).toBe(personal);
    expect(pickOption('personal', ['personal'], [work, personal])).toBe(personal);
    expect(pickOption('banana', ['banana'], [work, personal])).toBeNull();
    expect(listNames([work, personal])).toBe('Gmail or Gmail Personal');
  });
  it('after "which one?", takes a different request as a new one', () => {
    const work = entry({ service: 'Gmail Work', keyName: 'gmail work', id: 'w' });
    const personal = entry({ service: 'Gmail Personal', keyName: 'gmail personal', id: 'p' });
    const all = [work, personal, ...entries.filter((e) => !/gmail/i.test(e.service))];
    const answer = (t: string) => answerTo([work, personal], t, [t], all);
    expect(answer('personal')).toBe(personal);
    expect(answer('the second one')).toBe(personal);
    expect(answer('the personal one')).toBe(personal);
    expect(answer('the work one')).toBe(work);
    expect(answer('number two')).toBe(personal);
    expect(answer('one')).toBe(work);
    expect(answer('instagram')).toBe('new');
    expect(answer('add netflix')).toBe('new');
    expect(answer('lock')).toBe('new');
    expect(answer('gmail')).toBeNull();
    expect(answer('banana')).toBeNull();
  });
  it('finds accounts whose name starts like a command', () => {
    const nyt = entry({ service: 'New York Times', keyName: 'new york times' });
    expect(intent('new york times', [nyt])).toEqual({ type: 'get' });
    expect(intent('new york times')).toEqual({ type: 'add', name: 'york times' });
    expect(intent('add new york times', [nyt]).type).toBe('add');
  });
  it('spots a voice key that’s taken, by name or alias, but not by the account itself', () => {
    expect(voiceKeyClash(entries, ['Gram'])).toMatchObject({ name: 'gram', entry: { service: 'Instagram' } });
    expect(voiceKeyClash(entries, ['insta'], 'instagram')).toBeNull();
  });
});

describe('websites (phishing protection)', () => {
  it.each([
    ['www.instagram.com', 'instagram.com'],
    ['accounts.google.com', 'google.com'],
    ['login.meezanbank.com.pk', 'meezanbank.com.pk'],
    ['a.b.example.co.uk', 'example.co.uk'],
    ['localhost', 'localhost'],
    ['192.168.1.10', '192.168.1.10'],
  ])('%s belongs to %s', (host, base) => expect(baseDomain(host)).toBe(base));
  it('refuses look-alikes', () => {
    const e = entry({ service: 'Instagram', sites: ['instagram.com'] });
    expect(matchesSite(e, 'www.instagram.com')).toBe(true);
    for (const fake of ['instagram.com.evil.io', 'lnstagram.com', 'instagram.co', 'myinstagram.com', '']) expect(matchesSite(e, fake), fake).toBe(false);
  });
  it('cleans what people type', () => {
    expect(cleanSite(' https://www.Instagram.com/accounts/login?x=1 ')).toBe('instagram.com');
    expect(cleanSite('not a site')).toBe('');
  });
});
