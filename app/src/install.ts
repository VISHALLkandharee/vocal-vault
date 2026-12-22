// Installing as an app, and the service worker that makes it work offline.
import { $, hide, toast } from './dom';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<unknown>;
}
let offer: InstallPrompt | null = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  offer = e as InstallPrompt;
  hide('bInstall', false);
});
addEventListener('appinstalled', () => {
  offer = null;
  hide('bInstall', true);
  toast('Installed — open Vocal Vault from your home screen');
});
$('bInstall').onclick = async () => {
  if (!offer) return;
  offer.prompt();
  await offer.userChoice.catch(() => {});
  offer = null;
  hide('bInstall', true);
};

// The address must stay /app/sw.js: installed copies look there for updates.
if (import.meta.env.PROD && 'serviceWorker' in navigator)
  addEventListener('load', () => navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => {}));
