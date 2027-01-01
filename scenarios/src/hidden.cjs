// Loaded by Electron before the app of Sowuu. The window exists and draws, but nobody sees it, it never takes the
// focus, and there is no icon in the Dock.
const { app, BrowserWindow, ipcMain } = require("electron");

for (const name of ["show", "showInactive", "focus", "moveTop", "restore", "maximize"]) {
  BrowserWindow.prototype[name] = () => {};
}
app.focus = () => {};
app.setActivationPolicy?.("prohibited");
app.on("ready", () => app.dock?.hide());
app.on("browser-window-created", (_, window) => window.webContents.setBackgroundThrottling(false));

// How many questions of the page are open. On a busy computer it stands still for seconds while it waits for an answer,
// and somebody who looks would wait too.
globalThis.openQuestions = 0;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, answer) =>
  handle(channel, async (...args) => {
    globalThis.openQuestions++;
    try {
      return await answer(...args);
    } finally {
      globalThis.openQuestions--;
    }
  });
