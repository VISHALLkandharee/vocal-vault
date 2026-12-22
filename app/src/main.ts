import './settings';
import './install';
import { scheduleSync } from './account';
import { toast } from './dom';
import { enterApp, lockForNewPassword, show, showUnlock } from './lock';
import { clearOpen } from './state';
import { storedVault, tab, TAB_KEYS } from './storage';
import { dropUnlocked, reopen, wireVault } from './vault';

wireVault({ afterSave: scheduleSync, onKeyChangedElsewhere: lockForNewPassword });

function supported() {
  try {
    localStorage.setItem('vv.t', '1');
    localStorage.removeItem('vv.t');
    return isSecureContext && !!crypto.subtle;
  } catch {
    return false;
  }
}

async function boot() {
  if (!supported()) return show('scrUnsupported');
  const message = tab.get(TAB_KEYS.flash);
  if (message) {
    tab.remove(TAB_KEYS.flash);
    setTimeout(() => toast(message, 6000), 300);
  }
  if (!storedVault()) show('scrSetup');
  else if (await reopen()) return enterApp();
  else {
    dropUnlocked();
    clearOpen();
    showUnlock();
  }
  setTimeout(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLInputElement>('section:not(.hidden) input')?.focus();
  }, 50);
}
boot();
