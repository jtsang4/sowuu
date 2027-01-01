# Design system

## Idea

Early computers kept their memory in small magnetic rings, called cores. A core holds what it was
given when the power goes away. Sowuu does the same for a person: agents come and go, the context
stays. So one shape repeats everywhere: **a filled dot, the core, held by lines around it.**

- The logo is a core held by two arms, which together read as an S.
- Every icon for a kind of content holds a core in the colour of that kind.

Everything else stays quiet: cool greys, hairlines, much space, and one blue.

## Logo

The drawing lives in `packages/ui/src/logo.ts`, and `apps/desktop/scripts/icons.ts` makes every icon
file from it. On a 100 unit grid the arms are 13 units wide and the core has a radius of 12.

- Keep a margin of at least one core diameter around it.
- In text and small sizes use one ink colour with a blue core. The gradients belong to the app icon.
- Do not rotate, outline or recolour it. Only the welcome screen and the start screen move it.

## Colour

All values are custom properties in `packages/ui/src/styles.css`, defined once for light and dark
with `light-dark()`.

| Token                                      | Use                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `--frame`                                  | The window behind the sheet                                                                                               |
| `--paper`                                  | The sheet that holds content                                                                                              |
| `--raised`                                 | Cards, fields, menus and dialogs                                                                                          |
| `--sunken`                                 | Wells: code, quotes, columns                                                                                              |
| `--ink`, `--muted`, `--faint`              | Text, secondary text, labels. All reach a contrast of 4.5, also on `--frame` and `--sunken`. On `--select`, use `--muted` |
| `--line`, `--line-strong`                  | Hairlines, outlines of fields                                                                                             |
| `--hover`, `--select`                      | Backgrounds for what is pointed at and what is chosen                                                                     |
| `--accent`, `--accent-fill`, `--on-accent` | Blue text, blue surfaces, text on them                                                                                    |
| `--ok`, `--warn`, `--danger`               | States. Always together with words or a shape. `--warn-soft` and `--warn-line` are the surface and outline of a warning   |

Blue marks what the user can act on or has chosen. It is never decoration.

Kinds of content have fixed colours, `--series-1` to `--series-6`: conversations blue, tasks teal,
notes amber, projects magenta. Other kinds get one of the last two from their name, so a kind looks
the same on every device. The palette was checked for the common forms of colour vision deficiency
in both modes. Colour never carries meaning alone: there is a name or a shape next to it.

## Type

- **Mona Sans** for everything people wrote. Headings use its wide cut through the `wide` utility.
- **Geist Mono** for what machines share with people: numbers, addresses, times, commands (`data`).
- In a `<style>` block they are `var(--sans)`, which everything inherits, and `var(--mono)`.
- Chinese uses the system's own face, so that nothing has to load.

| Name      | Size and line | Use                                                 |
| --------- | ------------- | --------------------------------------------------- |
| `display` | 44 / 48       | One sentence on the overview and the welcome screen |
| `title`   | 26 / 32       | Title of a resource or page                         |
| `heading` | 19 / 27       | A title as long as a sentence                       |
| `lead`    | 15 / 23       | Introductions, section headings, long text          |
| `base`    | 13 / 19       | Interface                                           |
| `small`   | 12 / 17       | Labels and details                                  |
| `micro`   | 11 / 16       | Data in a narrow place                              |

## Space and shape

Distances are multiples of 4 px. Controls are 28 to 34 px high. Corners are 7 px on controls (`--radius`), 9 px on
cards, 12 px (`--radius-large`) on the sheet and other large surfaces, so that inner corners stay smaller than outer
ones. Depth comes from a hairline with a soft shadow (`--shadow-1`), and `--shadow-2` for what floats.

## Motion

Motion explains where something came from, and then it is over.

- Only `opacity` and `transform` move. Nothing moves while the user does nothing.
- `--quick` (120 ms) for hover, `--calm` (220 ms) for something that appears, both easing out.
- Lists, typing and navigation with the keyboard do not animate.
- With "reduce motion" in the system settings, everything appears at once.

## Performance

Beauty that delays reading is a fault.

- Rows and turns out of view use `content-visibility: auto`. Long conversations add their next turns
  shortly before they are seen.
- Dialogs, menus and tooltips are the browser's own (`<dialog>`, `popover`, anchor positioning).
- No component library and no icon font.

## Components

`@sowuu/ui` contains them. Their types describe the properties.

| Component               | Use                                                            |
| ----------------------- | -------------------------------------------------------------- |
| `Button`, `IconButton`  | Actions, with words or with only an icon                       |
| `ConfirmButton`         | Asks before it does something that cannot be taken back        |
| `Switch`                | On or off, at once                                             |
| `Tabs`                  | One of a few choices that change what is shown                 |
| `Menu`                  | More actions behind one button                                 |
| `Dialog`                | A question or a form above the page                            |
| `FieldsForm`, `Labeled` | A form for `input`, `params` or `settings`, one labelled field |
| `Section`               | A titled part of a page                                        |
| `Rows`, `Row`           | Settings or things that belong together, inside one frame      |
| `Problem`               | Why something failed, beside the form it belongs to            |
| `StatusMark`, `Glyph`   | How far something is, the icon of a kind of content            |
| `Markdown`              | The text of a resource, as the app shows it, also with links   |
| `Logo`                  | The mark of Sowuu                                              |

- One primary button for each decision. Destructive actions ask first, or offer to undo.
- What somebody typed is never thrown away without a question. A form shows why it failed beside its
  fields and keeps them. What is shown only once closes with its own button (`required`).
- Everything works from the keyboard, and the focus goes where the user goes.
- A message says what happened and what the user can do. No praise and no exclamation marks.
- The overview begins with what the person can do, and ends with what has changed. Its first sentence is true by itself.
- What is needed for an answer comes before its buttons, and pictures after them, small (`onlyText` of `Markdown` leaves them out).
- A button says what it does: "Show" goes to another page. A line that opens here says so with `aria-expanded`.
- A row has one visible action besides its switch. The others are in its `Menu`.
- `StatusMark` shows progress by shape: dashed, half, full.

## In an extension

The app compiles an extension's Svelte files with its own copy of Svelte and of `@sowuu/ui`, so a
page always fits the app it runs in.

```ts
import { defineUi } from "@sowuu/sdk/ui";
import { fromSvelte } from "@sowuu/ui";
import Board from "./Board.svelte";

export default defineUi((ctx) => {
  ctx.page({ id: "board", title: "Board", mount: fromSvelte(Board) });
});
```

Style a page with a `<style>` block and the tokens above. Tailwind classes work only inside this
repository. Pages without Svelte implement `Mount` from `@sowuu/sdk/ui` with plain DOM code.

## Words

| Action or thing                                           | English                       | Chinese                |
| --------------------------------------------------------- | ----------------------------- | ---------------------- |
| Pull content from a source                                | collect / collected           | 收集                   |
| AI agent                                                  | agent                         | Agent                  |
| What Sowuu runs by itself (sources, processors, routines) | Automatic / automatic runs    | 自动运行               |
| Sowuu's daemon on this computer                           | Background process            | 后台进程               |
| Agent runner used by automatic runs                       | Agent providers               | 后台 Agent             |
| Pause all automatic runs                                  | Pause automatic runs / Resume | 暂停自动运行 / 恢复    |
| Alerts from Sowuu to the user (computer or phone)         | Messages to you / reminders   | 提醒                   |
| End a dialog vs a feature vs reminders                    | Close / Turn off / Mute       | 关闭 / 停用 / 不再提醒 |
| View a page or folder vs launch it                        | Show / Open                   | 查看 / 打开            |
| Clear a notice or unneeded card                           | Dismiss                       | 忽略                   |
| Detach a source, device or extension vs delete content    | Remove / Delete               | 移除 / 删除            |
| Mirror sync mode                                          | Read-only copy                | 只读副本               |
| The directory holding your Sowuu files                    | Sowuu folder                  | Sowuu 文件夹           |
| A question for the user vs an error                       | Question / error              | 问题 / 出错            |
| A todo project vs a conversation's working folder         | Project / Folders             | 项目 / 文件夹          |
