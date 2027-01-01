// Loaded by Electron before the app. The window exists and draws, but nobody sees it, it never takes the focus, and
// there is no icon in the Dock. What a test copies stays out of the clipboard of whoever works at this computer.
const { app, BrowserWindow, clipboard } = require("electron");

for (const name of ["show", "showInactive", "focus", "moveTop", "restore", "maximize"]) {
  BrowserWindow.prototype[name] = () => {};
}
app.focus = () => {};
app.setActivationPolicy?.("prohibited");
app.on("ready", () => app.dock?.hide());
app.on("browser-window-created", (_, window) => window.webContents.setBackgroundThrottling(false));

let copied = "";
clipboard.writeText = (text) => void (copied = text);
clipboard.readText = () => copied;
// Pages and their frames write to the same clipboard by themselves, so they hand it over here instead.
const COPIED = "Copied by a test: ";
app.on("web-contents-created", (_, contents) => {
  contents.on("console-message", ({ message }) => {
    if (message.startsWith(COPIED)) copied = message.slice(COPIED.length);
  });
  contents.on("frame-created", (_, { frame }) => {
    frame?.on("dom-ready", () => {
      const write = `async (text) => console.debug(${JSON.stringify(COPIED)} + text)`;
      frame
        .executeJavaScript(`if (navigator.clipboard) navigator.clipboard.writeText = ${write}`)
        .catch(() => {});
    });
  });
});
