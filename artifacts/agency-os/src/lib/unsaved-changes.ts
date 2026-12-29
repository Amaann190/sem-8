// The rules behind "Discard changes?" on form dialogs. The dialogs themselves use the `unsavedChanges` prop of
// ui/dialog and ui/sheet.

/** Whether a form holds unsaved work. A function is asked at the moment the dialog is about to close. */
export type UnsavedChanges = boolean | (() => boolean);

/** The ways a person closes a dialog without using the form's own buttons (Base UI's names for them). */
const DISMISSALS = new Set(["escape-key", "outside-press", "close-press", "focus-out", "close-watcher"]);

/** True when a dialog's open-change must first be confirmed by the person. */
export function mustConfirmClose(open: boolean, reason: string | undefined, unsaved: UnsavedChanges): boolean {
  if (open || !reason || !DISMISSALS.has(reason)) return false;
  return typeof unsaved === "function" ? unsaved() : unsaved;
}

/**
 * True when the form values differ from the ones the dialog opened with. Lists of ids are compared without regard to
 * order, so removing a person and adding them again is not a change.
 */
export function valuesChanged(initial: unknown, current: unknown): boolean {
  if (Object.is(initial, current)) return false;
  // A text area hands back line breaks as \n, whatever the saved text used.
  if (typeof initial === "string" && typeof current === "string") {
    return initial.replace(/\r\n?/g, "\n") !== current.replace(/\r\n?/g, "\n");
  }
  if (Array.isArray(initial) && Array.isArray(current)) {
    if (initial.length !== current.length) return true;
    const sorted = (list: unknown[]) => list.map((v) => JSON.stringify(v)).sort();
    const other = sorted(current);
    return sorted(initial).some((v, i) => v !== other[i]);
  }
  if (initial && current && typeof initial === "object" && typeof current === "object") {
    const a = initial as Record<string, unknown>;
    const b = current as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].some((key) => valuesChanged(a[key], b[key]));
  }
  return true;
}

/**
 * For forms whose text fields React does not control: true when a named text field no longer holds the value it was
 * given. Fields without a name (search boxes) and hidden fields are not typed work of the form and are skipped.
 */
export function typedTextChanged(form: HTMLFormElement | null): boolean {
  if (!form) return false;
  return Array.from(form.elements).some((el) => {
    if (el instanceof HTMLTextAreaElement) {
      // The browser reports line breaks as \n, whatever the saved text used.
      return !!el.name && el.value !== el.defaultValue.replace(/\r\n?/g, "\n");
    }
    if (!(el instanceof HTMLInputElement) || !el.name || ["hidden", "file", "checkbox", "radio"].includes(el.type)) return false;
    // One-line fields drop line breaks.
    return el.value !== el.defaultValue.replace(/[\r\n]/g, "");
  });
}
