// Loaded by Electron before the app of Sowuu.
require("../../apps/desktop/test/unseen.cjs");
const { app, BrowserWindow, ipcMain, shell, dialog, session } = require("electron");
const child = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { join } = require("node:path");

for (const [name, dir] of [
  ["CLAUDE_CONFIG_DIR", ".claude"],
  ["CODEX_HOME", ".codex"],
  ["SOWUU_HOME", ".sowuu"],
]) {
  if (process.env[name] !== join(process.env.HOME, dir))
    throw new Error("The desktop environment is outside this story");
}

// A button in the window must not reach the real desktop or start an unsandboxed daemon.
shell.openExternal = async () => {};
shell.showItemInFolder = () => {};
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
app.on("ready", () => {
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: /^(https?|wss?|ftp):/i.test(details.url) });
  });
});
const execFile = child.execFile;
child.execFile = (command, args, options, callback) => {
  if (command !== process.execPath || !args[0]?.endsWith("/dist/main.mjs")) {
    throw new Error("Unexpected desktop command");
  }
  return execFile(
    "/usr/bin/sandbox-exec",
    ["-p", process.env.COMMAND_PROFILE, join(process.env.HOME, "../bin/sowuu"), ...args.slice(1)],
    options,
    callback,
  );
};
syncBuiltinESMExports();

// Loading the Overview can itself record a visit. Give the renderer its clock before the first page.
const clock = Promise.withResolvers();
globalThis.clockReady = clock.resolve;
const load = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = async function (...args) {
  await this.loadURL("data:text/html,<html></html>");
  await clock.promise;
  return load.apply(this, args);
};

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
