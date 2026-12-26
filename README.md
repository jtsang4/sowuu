# Sowuu

Personal context for any AI agent: plain files on your disk, with history, synced between your devices.

- Every resource is a directory with an `index.md`. Any agent can read, search and edit it.
- Every change is kept. When two devices disagree, both versions stay until someone merges them.
- Sync is optional, runs through your own server, and is end-to-end encrypted.
- Machines without a screen take part like any other device.

Early development. [docs/design.md](docs/design.md) describes the design and current state (in Chinese).

## Try it

Needs Node.js 24.15 or newer and pnpm 10 or newer.

```sh
pnpm install && pnpm build && npm link ./packages/cli
sowuu init                                  # creates ~/Context
```

Sync between devices:

```sh
sowuu server --host 0.0.0.0                 # on a machine the others can reach; put HTTPS in front
sowuu connect https://sync.example.com --token <access token>   # first device
sowuu invite                                # first device: prints an invitation
sowuu join <invitation>                     # each further device
sowuu service install                       # keep it running after a restart
```

Agents work with the files in `~/Context` directly. Those that cannot reach the directory use MCP:

```sh
claude mcp add --scope user sowuu -- sowuu mcp
```

## Extensions

Everything that brings content in, or gives it behaviour, is an extension. Two come with Sowuu:
conversations with coding agents, and projects with tasks.

```sh
sowuu sub sources                           # what can be pulled
sowuu sub add agent-sessions/codex          # on all your devices, each its own sessions
sowuu act todo create title="Fix the login"
sowuu act sowuu://personal/todo/k3f9x2 claim
```

Install more from npm (with the registries and tokens in your `.npmrc`), from Git, or from a directory:

```sh
sowuu ext add @me/sowuu-crm
sowuu ext add "git:git@github.com:me/extensions.git:packages/telegram#v0.3.0"
sowuu ext add ./my-extension
```

An extension runs with your user's rights on each of your devices. Install only what you trust.
