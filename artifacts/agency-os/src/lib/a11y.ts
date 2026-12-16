/**
 * Keyboard and screen-reader helpers (Phase 6, 5.7-3).
 *
 * `clickable(fn)` makes a non-button element (a card, a table row) behave like a button: it is focusable, it has
 * a role, and Enter or Space runs the same handler as a click. It ignores key presses that come from a control
 * nested inside (a real button, a select), so those keep working normally.
 * Prefer a real <button> or <a> when the element has no nested controls.
 */
import type { KeyboardEvent, SyntheticEvent } from "react";

export interface ClickableOptions {
  /** ARIA role. Use `undefined` for table rows, which must keep their row role. */
  role?: "button" | "link" | undefined;
  disabled?: boolean;
}

export function clickable<E extends SyntheticEvent = SyntheticEvent>(
  onActivate: (event: E) => void,
  options: ClickableOptions = { role: "button" },
) {
  const { role = options.role, disabled = false } = options;
  return {
    ...(role ? { role } : {}),
    tabIndex: disabled ? -1 : 0,
    onClick: onActivate as (event: never) => void,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (disabled || event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onActivate(event as unknown as E);
      }
    },
  };
}

/** `clickable` for a `<tr>`: keeps the row role, adds focus and Enter/Space. */
export function clickableRow(onActivate: () => void) {
  return clickable(onActivate, { role: undefined });
}
