// Loaded by Electron before the app of Sowuu. The window exists and draws, but nobody sees it, it never takes the
// focus, and there is no icon in the Dock.
const { app, BrowserWindow } = require("electron");

for (const name of ["show", "showInactive", "focus", "moveTop", "restore", "maximize"]) {
  BrowserWindow.prototype[name] = () => {};
}
app.focus = () => {};
app.setActivationPolicy?.("prohibited");
app.on("ready", () => app.dock?.hide());
app.on("browser-window-created", (_, window) => window.webContents.setBackgroundThrottling(false));
