<!-- A form for inputs that an extension describes. -->
<script lang="ts">
  import type { Fields, Json, Setting, Values } from "@sowuu/sdk";
  import { getContext } from "svelte";
  import type { Snippet } from "svelte";
  import Button from "./Button.svelte";
  import { CONTENT } from "./content.ts";
  import type { Content } from "./content.ts";
  import Dialog from "./Dialog.svelte";
  import Self from "./FieldsForm.svelte";
  import { t } from "./i18n.svelte.ts";
  import Labeled from "./Labeled.svelte";
  import Problem from "./Problem.svelte";
  import ResourceChoice from "./ResourceChoice.svelte";
  import Switch from "./Switch.svelte";

  interface Props {
    /** Inputs of an action, parameters of a source, or settings of an extension. */
    fields: Fields | Record<string, Setting>;
    /** Present values when something is edited. Clearing one of them removes it. */
    initial?: Values;
    submit: string;
    busy?: boolean;
    /** Why the last attempt failed. */
    error?: string | null;
    onsubmit: (values: Values) => void;
    /** Inputs of the caller, below the others. */
    children?: Snippet;
  }
  const { fields, initial = {}, submit, busy = false, error, onsubmit, children }: Props = $props();

  /** Only what was typed here, because the caller can add fields while the form is open. */
  const entered: Values = $state({});
  // A switch always shows an answer, so a required one starts with what it shows.
  const start = (f: Setting) => f.default ?? (f.type === "boolean" && f.required ? false : "");
  const values = $derived<Values>({
    ...Object.fromEntries(Object.entries(fields).map(([name, f]) => [name, start(f)])),
    ...initial,
    ...entered,
  });
  const textOf = (value: Json | undefined) =>
    Array.isArray(value)
      ? value.map(String).join(", ")
      : typeof value === "object" || value === undefined
        ? ""
        : String(value);
  const isEmpty = (value: Json | undefined) =>
    value === undefined || value === null || value === "";
  const hintOf = ({ description, perDevice }: Setting) =>
    [description && t(description), perDevice && t("Only on this device")]
      .filter(Boolean)
      .join(" · ");
  const labelOf = (name: string, field: Setting) => t(field.label ?? name);

  const content = getContext<Content | undefined>(CONTENT);
  type Done = (uri?: string) => void;
  /** Something new that a field refers to. Its form is not inside this one, which HTML forbids. */
  let adding = $state<{ of: string; title: string; input: Fields; done: Done } | null>(null);
  let addingBusy = $state(false);
  let addingError = $state<string | null>(null);

  function creationOf(of: string | undefined) {
    const creation = of ? content?.creation?.(of) : undefined;
    if (!of || !creation) return undefined;
    const run = () =>
      new Promise<string | undefined>((done) => {
        addingError = null;
        adding = { of, ...creation, done };
      });
    return { label: t("New {type}…", { type: t(creation.title) }), run };
  }
  async function add(input: Values) {
    if (!adding || !content) return;
    addingBusy = true;
    addingError = null;
    try {
      const { uri } = await content.act(adding.of, "create", input);
      adding.done(uri);
      adding = null;
    } catch (error) {
      addingError = t((error as Error).message);
    } finally {
      addingBusy = false;
    }
  }

  function send(event: SubmitEvent) {
    event.preventDefault();
    const known = Object.entries($state.snapshot(values)).filter(
      ([name, value]) => name in fields && (value !== "" || !isEmpty(initial[name])),
    );
    onsubmit(Object.fromEntries(known.map(([name, v]) => [name, v === "" ? null : v])));
  }
</script>

<form class="space-y-4" onsubmit={send}>
  {#each Object.entries(fields) as [name, field], index (name)}
    {const label = $derived(labelOf(name, field))}
    {const hint = $derived(hintOf(field))}
    {#if field.type === "boolean"}
      <div class="flex items-start justify-between gap-4">
        <div>
          <div class="font-medium">{label}</div>
          {#if hint}<div class="text-small text-muted">{hint}</div>{/if}
        </div>
        <Switch checked={values[name] === true} onchange={(on) => (entered[name] = on)} {label} />
      </div>
    {:else}
      <Labeled {label} {hint}>
        {#if field.type === "text"}
          <textarea
            rows="5"
            class="field"
            required={field.required}
            value={textOf(values[name])}
            oninput={(event) => (entered[name] = event.currentTarget.value)}
          ></textarea>
        {:else if field.type === "enum"}
          <select
            class="field"
            required={field.required}
            value={textOf(values[name])}
            onchange={(event) => (entered[name] = event.currentTarget.value)}
          >
            {#if !field.required}<option value=""></option>{/if}
            {#each field.options ?? [] as option (option)}
              <option value={option}>{t(option)}</option>
            {/each}
          </select>
        {:else if field.type === "resource"}
          <ResourceChoice
            of={field.of}
            required={field.required}
            value={textOf(values[name])}
            onchange={(uri) => (entered[name] = uri)}
            create={creationOf(field.of)}
          />
        {:else}
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="field"
            type={field.type === "number" ? "number" : "text"}
            autofocus={index === 0}
            required={field.required}
            value={textOf(values[name])}
            oninput={(event) => (entered[name] = event.currentTarget.value)}
          />
        {/if}
      </Labeled>
    {/if}
  {/each}
  {@render children?.()}
  <Problem text={error} />
  <div class="flex justify-end pt-1">
    <Button kind="primary" type="submit" disabled={busy}>{submit}</Button>
  </div>
</form>
{#if adding}
  <Dialog
    title={t("New {type}", { type: t(adding.title) })}
    onclose={() => {
      adding?.done();
      adding = null;
    }}
  >
    <Self
      fields={adding.input}
      submit={t("Create")}
      busy={addingBusy}
      error={addingError}
      onsubmit={(input) => void add(input)}
    />
  </Dialog>
{/if}
