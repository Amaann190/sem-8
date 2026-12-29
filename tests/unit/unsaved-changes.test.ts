// When a form dialog asks "Discard changes?" and what counts as a change (x-a11y-design#0).
import { describe, expect, it, vi } from "vitest";
import { mustConfirmClose, valuesChanged } from "../../artifacts/agency-os/src/lib/unsaved-changes";

describe("mustConfirmClose", () => {
  it.each(["escape-key", "outside-press", "close-press"])("asks on %s only while there is unsaved work", (reason) => {
    expect(mustConfirmClose(false, reason, true)).toBe(true);
    expect(mustConfirmClose(false, reason, () => true)).toBe(true);
    expect(mustConfirmClose(false, reason, false)).toBe(false);
    expect(mustConfirmClose(false, reason, () => false)).toBe(false);
  });

  it("never asks when opening, or when the code itself closes the dialog", () => {
    const unsaved = vi.fn(() => true);
    expect(mustConfirmClose(true, "trigger-press", unsaved)).toBe(false);
    expect(mustConfirmClose(false, "imperative-action", unsaved)).toBe(false);
    expect(mustConfirmClose(false, undefined, unsaved)).toBe(false);
    expect(unsaved).not.toHaveBeenCalled();
  });
});

describe("valuesChanged", () => {
  const start = { title: "A", team: ["u1", "u2"], shoot: { notes: "" } };
  it("is false for the values the form opened with, and after a change is undone", () => {
    expect(valuesChanged(start, { title: "A", team: ["u1", "u2"], shoot: { notes: "" } })).toBe(false);
    expect(valuesChanged("a\r\nb", "a\nb")).toBe(false);
    expect(valuesChanged(start, { ...start, team: ["u2", "u1"] })).toBe(false);
  });
  it("notices text, list and nested changes", () => {
    expect(valuesChanged(start, { ...start, title: "A " })).toBe(true);
    expect(valuesChanged(start, { ...start, team: ["u1"] })).toBe(true);
    expect(valuesChanged(start, { ...start, team: ["u1", "u3"] })).toBe(true);
    expect(valuesChanged(start, { ...start, shoot: { notes: "x" } })).toBe(true);
    expect(valuesChanged(["a", "a", "b"], ["a", "b", "b"])).toBe(true);
    expect(valuesChanged(null, "")).toBe(true);
  });
});
