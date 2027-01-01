'use strict';

const { app, Menu, nativeTheme, powerMonitor, screen, globalShortcut } = require('electron');
const { APP_ID } = require('./src/main/constants');
const { Store } = require('./src/main/store');
const { AppLock } = require('./src/main/appLock');
const { createMainWindow } = require('./src/main/window');
const { ViewManager } = require('./src/main/viewManager');
const { UnreadTracker } = require('./src/main/unread');
const { Indicator } = require('./src/main/indicator');
const { NotificationsController } = require('./src/main/notifications');
const { HibernationController } = require('./src/main/hibernation');
const { PeriodicReloadController } = require('./src/main/periodicReload');
const { TrayController } = require('./src/main/tray');
const autolaunch = require('./src/main/autolaunch');
const { attachShortcuts } = require('./src/main/shortcuts');
const { LinkSwitcher } = require('./src/main/linkSwitcher');
const { SidebarAutoHide } = require('./src/main/sidebarAutoHide');
const { SidebarOverlay } = require('./src/main/sidebarOverlay');
const { ToolbarAutoHide } = require('./src/main/toolbarAutoHide');
const { SwitcherOverlay } = require('./src/main/switcherOverlay');
const { OfflineIndicator } = require('./src/main/offlineIndicator');
const { initIpc, recomputeAggregate } = require('./src/main/ipc');
const { startDevReload } = require('./src/main/devReload');
const { keepStartMenuClean } = require('./src/main/devStartMenu');
const { runStartupCommands } = require('./src/main/startupCommands');
const { StartupDelay, SIGN_IN_DELAY_MS } = require('./src/main/startupDelay');
const { applyDnsSettings } = require('./src/main/dns');
const downloads = require('./src/main/downloads');
const { startUpdateChecks, stopUpdateChecks } = require('./src/main/updater');
const { CH } = require('./src/main/constants');
const errorLog = require('./src/main/errorLog');
const { removePending } = require('./src/main/storageCleanup');

// Must be called before whenReady(), and must match build.appId in
// package.json, or packaged Windows notifications show as "electron.app.Electron".
// Dev runs (npm start) get their own ID: Windows ties the toast name/icon and the
// taskbar icon to this ID, and a dev run would otherwise register it as "Electron"
// and hijack the installed/unpacked app's identity.
const APP_USER_MODEL_ID = app.isPackaged ? APP_ID : `${APP_ID}.dev`;
app.setAppUserModelId(APP_USER_MODEL_ID);
// Popups (window.open) report this user-agent, not their session's one, so
// it must not say "Electron/" either: Snapchat, Google etc. block that.
app.userAgentFallback = app.userAgentFallback
  .split(' ')
  .filter((tok) => !tok.startsWith('Electron/') && !tok.startsWith('MyApps/'))
  .join(' ');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // Only the running instance logs (a second launch just quits above).
  errorLog.init();
  Menu.setApplicationMenu(null);

  const ctx = {
    store: null,
    mainWindow: null,
    viewManager: null,
    unreadTracker: null,
    appLock: null,
    indicator: null,
    notifications: null,
    hibernationController: null,
    tray: null,
    isQuitting: false,
  };

  function showAppWindow() {
    const w = ctx.mainWindow;
    if (!w || w.isDestroyed()) return;
    // A window that went through a real OS minimize (titlebar button) needs
    // to be restored out of that state first — maximizing while still
    // minimized leaves it slightly short of full size once shown.
    if (w.isMinimized()) w.restore();
    // Maximize before show — maximizing after show can race the OS's
    // restore animation and leave the window slightly short of full size.
    if (ctx.store.getState().ui.window.maximized && !w.isMaximized()) w.maximize();
    if (!w.isVisible()) w.show();
    w.focus();
    if (ctx.hibernationController) ctx.hibernationController.onWindowShow();
  }

  function quitApp() {
    ctx.isQuitting = true;
    app.quit();
  }

  // The system-wide show/hide key (Settings > Startup & window). Pressed while
  // the app is in front it hides the app; otherwise it brings the app up.
  function toggleWindow() {
    const w = ctx.mainWindow;
    if (!w || w.isDestroyed()) return;
    if (w.isVisible() && !w.isMinimized() && w.isFocused()) {
      // Without a tray icon there is no way back from a hidden window, so minimize instead.
      if (ctx.store.getState().settings.showTrayIcon) {
        w.hide();
        if (ctx.hibernationController) ctx.hibernationController.onWindowHide();
      } else {
        w.minimize();
      }
    } else {
      showAppWindow();
    }
  }

  // (Re)registers the key from settings. `notify`: tell the user when it cannot be used.
  ctx.applyHotkey = (notify) => {
    globalShortcut.unregisterAll();
    const accelerator = (ctx.store.getState().settings.globalHotkey || '').trim();
    if (!accelerator) return true;
    let ok = false;
    try { ok = globalShortcut.register(accelerator, toggleWindow); } catch (_e) { ok = false; }
    if (!ok && notify && ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
      ctx.mainWindow.webContents.send(CH.SHELL_TOAST, {
        type: 'warning',
        message: `Could not use "${accelerator}" as the global key. Windows or another app may already use it. Try a different one in Settings.`,
      });
    }
    return ok;
  };

  function toggleDnd(enabled) {
    ctx.store.updateSettings({ dnd: { enabled: !!enabled, until: null } });
    recomputeAggregate(ctx);
  }

  // Our own shell UI picks dark/light via a data-theme attribute, never the
  // OS setting, so this only affects embedded links. Without it, a Windows
  // dark-mode OS makes Chromium report "prefers-color-scheme: dark" to every
  // loaded site — and some sites carry a dark CSS variant that reacts to that
  // even though they have no visible dark-mode toggle of their own. Forcing
  // light here makes every link render the way it would in a normal browser
  // with a light OS theme.
  nativeTheme.themeSource = 'light';

  app.whenReady().then(() => {
    keepStartMenuClean(APP_USER_MODEL_ID);
    const store = new Store();
    require('./src/main/editContextMenu').initExternalApps(store);
    store.load();
    ctx.store = store;

    // Delete the session folders of links removed in the last run. Must run
    // before any link session is created, while no file in them is in use.
    {
      const state = store.getState();
      if (state.pendingPartitionCleanup.length) {
        state.pendingPartitionCleanup = removePending(app.getPath('userData'), state.pendingPartitionCleanup, state.links);
        store.save();
      }
    }

    applyDnsSettings(store.getState().settings);

    // Started by Windows at sign-in: the pages and startup commands wait a little,
    // or until the user opens the window (see startupDelay.js).
    const startHidden = autolaunch.wasLaunchedHidden();
    const startupDelay = new StartupDelay(startHidden ? SIGN_IN_DELAY_MS : 0);
    ctx.startupDelay = startupDelay;
    startupDelay.whenReady(() => runStartupCommands(store));

    // Created before the window so a saved lock password hides the shell from
    // the very first paint.
    const appLock = new AppLock({
      getIdleMinutes: () => store.getState().settings.lockIdleMinutes,
      idleSeconds: () => powerMonitor.getSystemIdleTime(),
    });
    ctx.appLock = appLock;
    appLock.startIdleWatch();

    const mainWindow = createMainWindow({ store, startHidden, startLocked: appLock.isLocked() });
    ctx.mainWindow = mainWindow;
    ctx.showAppWindow = showAppWindow;

    const viewManager = new ViewManager({ mainWindow, store });
    ctx.viewManager = viewManager;

    const unreadTracker = new UnreadTracker(store);
    ctx.unreadTracker = unreadTracker;

    const indicator = new Indicator({ store, tray: null, getMainWindow: () => ctx.mainWindow });
    ctx.indicator = indicator;

    const notifications = new NotificationsController({
      store,
      viewManager,
      getMainWindow: () => ctx.mainWindow,
    });
    ctx.notifications = notifications;

    const hibernationController = new HibernationController({ store, viewManager, unreadTracker });
    ctx.hibernationController = hibernationController;
    const periodicReload = new PeriodicReloadController({ store, viewManager });

    const tray = new TrayController({ store, showAppWindow, quitApp, toggleDnd });
    ctx.tray = tray;
    indicator.setTray(tray);

    downloads.init({
      getMainWindow: () => ctx.mainWindow,
      getLinkName: (id) => { const l = store.getState().links.find((x) => x.id === id); return l ? l.name : ''; },
    });

    initIpc(ctx);
    startUpdateChecks(ctx);

    // layoutViews() runs synchronously off these events — never debounced,
    // or resizing gets the classic BrowserView black-gutter lag.
    mainWindow.on('resize', () => viewManager.layout());
    mainWindow.on('maximize', () => viewManager.layout());
    mainWindow.on('unmaximize', () => viewManager.layout());
    mainWindow.on('restore', () => {
      viewManager.layout();
      // After a minimize the page's surface can stay stuck (video stalls and
      // the site pauses it again and again) until the view is re-attached. The
      // focus kick below can run before Windows has finished restoring, so
      // kick again once the window is really back.
      viewManager.kickActiveView();
      setTimeout(() => { if (!mainWindow.isDestroyed()) viewManager.kickActiveView(); }, 250);
    });

    // Self-heal a stuck-input state (see ViewManager.kickActiveView) every
    // time the window regains focus, instead of requiring a full
    // close-to-tray-and-reopen to unstick clicks.
    // Soft: a full kick hides the page for a moment and takes keyboard focus
    // away, so chat sites (Instagram: "you are no longer present") think the
    // user left every time they come back to the window.
    mainWindow.on('focus', () => viewManager.kickActiveView({ soft: true }));

    mainWindow.on('close', (event) => {
      if (ctx.isQuitting) return;
      const { settings } = store.getState();
      if (settings.closeToTray && settings.showTrayIcon) {
        event.preventDefault();
        mainWindow.hide();
        hibernationController.onWindowHide();
        tray.displayHint();
      }
    });

    mainWindow.on('show', () => hibernationController.onWindowShow());
    mainWindow.on('show', () => startupDelay.open());
    // Windows can drop the taskbar badge of a hidden window: draw it again.
    mainWindow.on('show', () => recomputeAggregate(ctx));

    // Mute + pause the active link's media while the window is hidden (e.g.
    // close-to-tray), and resume it once the window is shown again. Native
    // 'hide'/'show' events fire for any hide()/show() call, including the
    // tray path above and showAppWindow(), so this needs no extra wiring.
    mainWindow.on('hide', () => viewManager.suspendActiveMedia());
    mainWindow.on('show', () => viewManager.resumeActiveMedia());

    // A notification-based dot (see unreadTracker.reportNotified) only ever
    // clears on an explicit tab switch. If the user was already sitting on
    // that tab when the notification landed, switching tabs never happens —
    // so also clear it whenever the window comes back into focus while that
    // link is still the active one.
    mainWindow.on('focus', () => {
      const activeId = viewManager.getActiveId();
      if (activeId) unreadTracker.clearNotified(activeId);
      viewManager.focusActive();
    });

    const linkSwitcher = new LinkSwitcher({
      store,
      viewManager,
      overlay: new SwitcherOverlay({
        mainWindow,
        store,
        onPick: (index) => linkSwitcher.pick(index),
        onCancel: () => linkSwitcher.cancel(),
        onKey: (input) => linkSwitcher.handleInput(input, 'overlay'),
      }),
      // The same status the sidebar shows: asleep (no live page), unread count, or loaded.
      getStatus: (id) => {
        const unread = unreadTracker.get(id) || {};
        return {
          asleep: !viewManager.isLoaded(id),
          count: typeof unread.count === 'number' ? unread.count : null,
          activity: !!unread.activity,
        };
      },
    });
    ctx.linkSwitcher = linkSwitcher;
    // If focus leaves the window mid-gesture (Windows can open the Start menu when Win is
    // released) the key release may never arrive: finish the gesture instead of leaving
    // the overlay stuck on screen.
    mainWindow.on('blur', () => linkSwitcher.onBlur());

    // Optional: hide the sidebar until the mouse goes to the far left (setting autoHideSidebar).
    const sidebarAutoHide = new SidebarAutoHide({
      store,
      mainWindow,
      viewManager,
      overlay: new SidebarOverlay({ mainWindow }),
      getCursor: () => screen.getCursorScreenPoint(),
      // The main window gives up its own sidebar column while the setting is on.
      onActiveChange: (on) => { if (!mainWindow.isDestroyed()) mainWindow.webContents.send('shell:sidebar-hidden', on); },
      onHidden: () => viewManager.focusActive(),
      isBlocked: () => linkSwitcher.isOpen,
    });
    ctx.sidebarAutoHide = sidebarAutoHide;
    sidebarAutoHide.sync();

    // Red "No internet connection" pill while the computer is offline.
    new OfflineIndicator({ mainWindow }).start();

    // Optional: hide the toolbar until the mouse goes to the top edge (setting autoHideToolbar).
    const toolbarAutoHide = new ToolbarAutoHide({
      store,
      mainWindow,
      viewManager,
      getCursor: () => screen.getCursorScreenPoint(),
      isBlocked: () => linkSwitcher.isOpen,
    });
    ctx.toolbarAutoHide = toolbarAutoHide;
    toolbarAutoHide.sync();

    attachShortcuts(mainWindow.webContents, { store, viewManager, mainWindow, appLock, linkSwitcher });
    viewManager.on('loaded', (id) => {
      const view = viewManager.getView(id);
      if (view) attachShortcuts(view.webContents, { store, viewManager, mainWindow, appLock, linkSwitcher });
    });

    if (store.getState().settings.showTrayIcon) tray.create();

    // The shell must be loaded to show a toast, so tell about a bad key after it loads.
    const hotkeyOk = ctx.applyHotkey(false);
    if (!hotkeyOk) {
      mainWindow.webContents.once('did-finish-load', () => ctx.applyHotkey(true));
    }

    autolaunch.initAutoLaunchDefaultOnce(store);

    startDevReload(ctx);

    app.on('second-instance', () => showAppWindow());

    app.on('before-quit', () => {
      ctx.isQuitting = true;
      startupDelay.cancel();
      globalShortcut.unregisterAll();
      viewManager.destroyAll();
      appLock.stopIdleWatch();
      hibernationController.destroy();
      periodicReload.destroy();
      tray.destroy();
      stopUpdateChecks();
    });

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit();
    });
  });
}
