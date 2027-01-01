// The way from the commands of an invented person to the program that runs the story.
import { request } from "node:http";
import { fileURLToPath } from "node:url";

export const ask = (path, body) =>
  new Promise((resolve, reject) => {
    const socketPath = fileURLToPath(new URL("hub.sock", import.meta.url));
    const call = request({ socketPath, path, method: "POST" }, async (answer) => {
      let text = "";
      for await (const part of answer.setEncoding("utf8")) text += part;
      resolve(JSON.parse(text));
    });
    call.on("error", () => reject(new Error("No connection")));
    call.end(JSON.stringify(body));
  });
