import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

export interface Tool {
  description: string;
  /** The names of its texts, and what they are for. Those with `?` at the end can be left away. */
  input: Record<string, string>;
  run: (input: Record<string, string>) => Promise<string>;
}

/** Gives an agent tools of its own, over MCP, for as long as `use` takes. */
export async function withTools<T>(
  tools: Record<string, Tool>,
  use: (url: string) => Promise<T>,
  order: "serial" | "parallel" = "serial",
): Promise<T> {
  const path = `/${randomUUID()}`;
  // One after the other, because a person does one thing at a time.
  let last: Promise<unknown> = Promise.resolve();
  const answer = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (method === "initialize") {
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "me", version: "1" },
      };
    }
    if (method === "tools/list") {
      return { tools: Object.entries(tools).map(([name, tool]) => describe(name, tool)) };
    }
    if (method === "tools/call") {
      const tool = tools[params.name as string];
      if (!tool) throw new Error(`There is no ${String(params.name)}`);
      const call = () => tool.run((params.arguments ?? {}) as Record<string, string>);
      const run = order === "serial" ? last.then(call) : call();
      if (order === "serial") last = run.catch(() => {});
      try {
        return { content: [{ type: "text", text: await run }] };
      } catch (error) {
        const message = (error as Error).message.split("\n")[0];
        return {
          content: [{ type: "text", text: `That did not work: ${message}` }],
          isError: true,
        };
      }
    }
    return {};
  };
  const server = createServer((request, response) => {
    void (async () => {
      if (request.url !== path || request.method !== "POST") return response.writeHead(405).end();
      const call = JSON.parse(await text(request)) as {
        id?: number;
        method: string;
        params?: Record<string, unknown>;
      };
      if (call.id === undefined) return response.writeHead(202).end();
      const body = await answer(call.method, call.params ?? {}).then(
        (result) => ({ result }),
        (error: Error) => ({ error: { code: -32_000, message: error.message } }),
      );
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, ...body }));
    })().catch(() => response.writeHead(400).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function describe(name: string, { description, input }: Tool): object {
  const names = Object.keys(input);
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        names.map((key) => [key.replace("?", ""), { type: "string", description: input[key] }]),
      ),
      required: names.filter((key) => !key.endsWith("?")),
      additionalProperties: false,
    },
  };
}
