import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { Field, Fields, Values } from "@sowuu/sdk";
import { X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { t } from "./i18n.ts";

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ");

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: "primary" | "plain" | "danger";
};

export function Button({ kind = "plain", className, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        "no-drag inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors disabled:opacity-45",
        kind === "primary" && "bg-accent text-on-accent enabled:hover:opacity-90",
        kind === "plain" && "border border-line bg-paper enabled:hover:bg-hover",
        kind === "danger" && "border border-line text-danger enabled:hover:bg-hover",
        className,
      )}
    />
  );
}

export function IconButton({ label, className, ...props }: ButtonProps & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cx(
        "no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-45",
        className,
      )}
    />
  );
}

export function Dialog(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <BaseDialog.Root open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 bg-black/25 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <BaseDialog.Popup
          className={cx(
            "fixed top-1/2 left-1/2 flex max-h-[85vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-line bg-paper shadow-2xl transition-[opacity,scale] duration-150 outline-none data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0",
            props.wide ? "w-[min(60rem,92vw)]" : "w-[min(28rem,92vw)]",
          )}
        >
          <header className="flex items-center justify-between gap-4 px-5 pt-4 pb-1">
            <BaseDialog.Title className="text-[15px] font-semibold">{props.title}</BaseDialog.Title>
            <BaseDialog.Close render={<IconButton label={t("Close")} className="-mr-2" />}>
              <X size={15} />
            </BaseDialog.Close>
          </header>
          <div className="min-h-0 overflow-y-auto px-5 pt-2 pb-5">{props.children}</div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** A button that asks before it does something that cannot be taken back. */
export function ConfirmButton(props: {
  label: string;
  question: string;
  consequence: string;
  onConfirm: () => void;
  kind?: ButtonProps["kind"];
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button kind={props.kind} onClick={() => setAsking(true)}>
        {props.label}
      </Button>
      <Dialog open={asking} onClose={() => setAsking(false)} title={props.question}>
        <p className="mb-5">{props.consequence}</p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setAsking(false)}>{t("Cancel")}</Button>
          <Button
            kind="danger"
            onClick={() => {
              setAsking(false);
              props.onConfirm();
            }}
          >
            {props.label}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

export interface MenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

export function Menu({ trigger, items }: { trigger: React.ReactElement; items: MenuItem[] }) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} align="end">
          <BaseMenu.Popup className="min-w-44 rounded-lg border border-line bg-paper p-1 shadow-xl outline-none">
            {items.map((item) => (
              <BaseMenu.Item
                key={item.label}
                onClick={item.onSelect}
                className={cx(
                  "flex h-7 items-center rounded-md px-2 outline-none data-highlighted:bg-hover",
                  item.danger && "text-danger",
                )}
              >
                {item.label}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export function Switch(props: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
}) {
  return (
    <BaseSwitch.Root
      checked={props.checked}
      onCheckedChange={props.onChange}
      aria-label={props.label}
      className="flex h-[18px] w-8 shrink-0 rounded-full bg-faint/50 p-0.5 transition-colors data-checked:bg-accent"
    >
      <BaseSwitch.Thumb className="size-3.5 rounded-full bg-white shadow-sm transition-transform data-checked:translate-x-3.5" />
    </BaseSwitch.Root>
  );
}

export const inputStyle =
  "w-full rounded-md border border-line bg-paper px-2.5 py-1.5 select-text outline-none placeholder:text-faint focus:border-accent";

export function Labeled(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block font-medium">{props.label}</span>
      {props.children}
      {props.hint && <span className="mt-1 block text-muted">{props.hint}</span>}
    </label>
  );
}

/** A form for inputs that an extension describes. */
export function FieldsForm(props: {
  fields: Fields;
  initial?: Values;
  submit: string;
  busy?: boolean;
  onSubmit: (values: Values) => void;
}) {
  const [values, setValues] = useState<Values>(() => ({
    ...Object.fromEntries(Object.entries(props.fields).map(([k, f]) => [k, f.default ?? ""])),
    ...props.initial,
  }));
  const set = (name: string, value: Values[string]) => setValues((v) => ({ ...v, [name]: value }));
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const known = Object.entries(values).filter(
          ([name, value]) => name in props.fields && (value !== "" || props.initial?.[name]),
        );
        props.onSubmit(Object.fromEntries(known.map(([k, v]) => [k, v === "" ? null : v])));
      }}
    >
      {Object.entries(props.fields).map(([name, field], index) => (
        <FieldInput
          key={name}
          name={name}
          field={field}
          value={values[name] ?? ""}
          autoFocus={index === 0}
          onChange={(value) => set(name, value)}
        />
      ))}
      <div className="flex justify-end pt-1">
        <Button kind="primary" type="submit" disabled={props.busy}>
          {props.submit}
        </Button>
      </div>
    </form>
  );
}

function FieldInput(props: {
  name: string;
  field: Field;
  value: Values[string];
  autoFocus: boolean;
  onChange: (value: Values[string]) => void;
}) {
  const { field, value, onChange, autoFocus } = props;
  const label = t(field.label ?? props.name);
  const text = Array.isArray(value) ? value.join(", ") : String(value as string | number | boolean);
  if (field.type === "boolean") {
    return (
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="font-medium">{label}</div>
          {field.description && <div className="text-muted">{t(field.description)}</div>}
        </div>
        <Switch checked={value === true} onChange={onChange} label={label} />
      </div>
    );
  }
  const common = { value: text, required: field.required, autoFocus, className: inputStyle };
  return (
    <Labeled label={label} hint={field.description && t(field.description)}>
      {field.type === "text" ? (
        <textarea {...common} rows={5} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === "enum" ? (
        <select {...common} onChange={(e) => onChange(e.target.value)}>
          {!field.required && <option value="" />}
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {t(option)}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          type={field.type === "number" ? "number" : "text"}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Labeled>
  );
}

// Short messages at the bottom of the window

interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
  undo?: () => void;
}
let toasts: Toast[] = [];
const watchers = new Set<() => void>();
const changeToasts = (next: Toast[]) => {
  toasts = next;
  for (const watcher of watchers) watcher();
};
let nextToast = 0;

const dismiss = (id: number) => changeToasts(toasts.filter((x) => x.id !== id));

export function toast(text: string, kind: Toast["kind"] = "info", undo?: () => void): void {
  const id = nextToast++;
  changeToasts([...toasts.slice(-2), { id, text, kind, undo }]);
  setTimeout(() => dismiss(id), kind === "error" || undo ? 8000 : 2500);
}

export function Toasts() {
  const list = useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => toasts,
  );
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex flex-col items-center gap-2"
    >
      {list.map((item) => (
        <div
          key={item.id}
          className={cx(
            "pointer-events-auto max-w-xl rounded-lg border border-line bg-paper px-3.5 py-2 whitespace-pre-line shadow-lg select-text",
            item.kind === "error" && "text-danger",
          )}
        >
          {item.text}
          {item.undo && (
            <button
              type="button"
              className="ml-3 font-medium text-accent hover:underline"
              onClick={() => {
                item.undo?.();
                dismiss(item.id);
              }}
            >
              {t("Undo")}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
