export interface FillResult {
  user: boolean;
  pw: boolean;
  host: string;
}

/**
 * Types a login into the page's form. Chrome copies this function's source into the page, so it must not use
 * anything from outside itself: no imports, no helpers, no module variables.
 */
export function fillPage(username: string, password: string): FillResult {
  const vis = (el: HTMLInputElement) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled && !el.readOnly;
  };
  const setVal = (el: HTMLInputElement, v: string) => {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, v); // native setter so React/Vue/Angular register the change
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const hint = (i: HTMLInputElement) => [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), i.autocomplete].join(' ').toLowerCase();
  const userish = (i: HTMLInputElement) =>
    ['text', 'email', 'tel'].includes(i.type) && !/search|captcha|otp|one.?time|2fa|verification|coupon|promo/.test(hint(i));
  const isNamed = (i: HTMLInputElement) => /user|email|login|phone|account|identifier/.test(hint(i) + ' ' + i.type);
  const inputs = [...document.querySelectorAll('input')].filter(vis);
  const pw = inputs.find((i) => i.type === 'password' && !/new-password/.test(i.autocomplete)) || inputs.find((i) => i.type === 'password');
  let user: HTMLInputElement | null = null;
  if (pw) {
    const before = inputs.filter((i) => userish(i) && (!pw.form || i.form === pw.form) && i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
    user = before.filter(isNamed).pop() || before.pop() || null; // closest username-like field before the password
  } else {
    user = inputs.find((i) => userish(i) && isNamed(i)) || null;
  }
  let didUser = false;
  if (user && username) {
    setVal(user, username);
    didUser = true;
  }
  if (pw) setVal(pw, password);
  (pw || user)?.focus();
  return { user: didUser, pw: !!pw, host: location.hostname };
}
