// The game as an app: an icon on the Home Screen, the Dock or the desktop, opened without the
// browser around it, and playable with no network once it has been opened once.
//
// That is the web's own mechanism and nothing more: a manifest (name, icon, colours), and a
// service worker (sw.js) that keeps the game's own files (the page, the sprite sheet, the
// manifest and the icons) and gives them back when the network will not. The worker sees only this site's own files and never anything
// the player plays, says or saves: those stay in the page as before. Only the page served
// from the web carries the manifest, so the one-file download and a viewer that embeds the
// game do none of this.

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function openedAsApp() {
  try {
    return !!(window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone);
  } catch {
    return false;
  }
}

// What the diagnostics say about it, as text.
const state = { offline: 'not set up' };
export function appLines() {
  const where = openedAsApp() ? 'opened as an app' : 'in a browser tab';
  return [`app: ${where}; copy for offline use: ${state.offline}`];
}

// Start the worker, if this page is the kind that has one. `ui` has the install row's parts:
// { row, button, help }.
//
// None of this may stop the game from starting: a page in a sandboxed frame, say, is not
// allowed even to look at navigator.serviceWorker.
export function setUpApp(ui, win = window) {
  try {
    setUp(ui, win);
  } catch {
    state.offline = 'not available here';
  }
}

function setUp(ui, win) {
  if (!win.document.querySelector('link[rel="manifest"]')) return;
  const secure = win.isSecureContext;
  if (secure && 'serviceWorker' in win.navigator) {
    win.navigator.serviceWorker
      .register('sw.js', { scope: './' })
      .then((reg) => {
        const worker = reg.installing || reg.waiting || reg.active;
        const say = () => {
          state.offline = worker && worker.state === 'activated' ? 'ready' : worker ? worker.state : 'not set up';
        };
        say();
        if (worker) worker.addEventListener('statechange', say);
      })
      .catch(() => {
        state.offline = 'could not be set up';
      });
  } else {
    state.offline = secure ? 'not supported here' : 'needs https';
  }

  if (openedAsApp()) return; // already installed: nothing to offer
  // Chrome, Edge and others hand the page the install prompt to show when it likes.
  let offered = null;
  win.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    offered = ev;
    ui.help.textContent = 'Put the game on your Home Screen, Dock or desktop, with its own icon.';
    ui.button.hidden = false;
    ui.row.hidden = false;
  });
  ui.button.addEventListener('click', async () => {
    if (!offered) return;
    const asked = offered;
    offered = null;
    ui.button.hidden = true;
    try {
      await asked.prompt();
      await asked.userChoice;
    } catch {
      /* the prompt was dismissed or not allowed twice: nothing to do */
    }
  });
  win.addEventListener('appinstalled', () => {
    ui.row.hidden = true;
  });
  // A browser on an iPhone or iPad has no prompt to show: only its Share menu does this. (Not
  // inside another page's frame, where the Share menu would add that page.)
  if (isIOS() && win.self === win.top) {
    ui.help.textContent = 'To put the game on your Home Screen with its own icon: open your browser\'s Share menu, then choose Add to Home Screen.';
    ui.button.hidden = true;
    ui.row.hidden = false;
  }
}
