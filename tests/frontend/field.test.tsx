// @vitest-environment jsdom
// Field links a label, a hint and an error to one control (x-a11y-design#6).
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ComponentProps, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Field } from "../../artifacts/agency-os/src/components/ui/field";
import { Input } from "../../artifacts/agency-os/src/components/ui/input";
import { Label } from "../../artifacts/agency-os/src/components/ui/label";
import { Textarea } from "../../artifacts/agency-os/src/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../artifacts/agency-os/src/components/ui/select";
import { ConfirmProvider, useConfirm, usePromptText, type PromptOptions } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { MultiAssigneePicker } from "../../artifacts/agency-os/src/components/common/MultiAssigneePicker";

afterEach(cleanup);

const settle = () => new Promise((r) => setTimeout(r, 50));
const describedBy = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
const textsOf = (ids: string[]) => ids.map((id) => document.getElementById(id)?.textContent);

function StageSelect(props: ComponentProps<typeof SelectTrigger>) {
  return (
    <Select defaultValue="a">
      <SelectTrigger {...props}><SelectValue /></SelectTrigger>
      <SelectContent><SelectItem value="a">Alpha</SelectItem><SelectItem value="b">Beta</SelectItem></SelectContent>
    </Select>
  );
}

const controls: Array<[string, (props: Record<string, unknown>) => ReactNode]> = [
  ["Input", (p) => <Input {...p} />],
  ["Textarea", (p) => <Textarea {...p} />],
  ["SelectTrigger", (p) => <StageSelect {...p} />],
];

describe("a click on the label", () => {
  it.each(controls.slice(0, 2))("points at and focuses an %s", (_name, control) => {
    render(<Field label="Stage">{control({})}</Field>);
    const label = screen.getByText("Stage") as HTMLLabelElement;
    const field = screen.getByLabelText("Stage");
    expect(label.control).toBe(field);
    // jsdom clicks the control but does not move the focus the way a browser does, so the click is what is checked.
    const clicked = vi.fn();
    field.addEventListener("click", clicked);
    expect(fireEvent.click(label)).toBe(true); // not prevented: the browser's own focus still happens
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  const selects: Array<[string, () => ReactNode]> = [
    ["in a Field", () => <Field label="Stage"><StageSelect /></Field>],
    ["with a hand-written htmlFor", () => <><Label htmlFor="stage">Stage</Label><StageSelect id="stage" /></>],
  ];
  it.each(selects)("focuses a select %s and leaves its list closed", async (_how, ui) => {
    render(ui());
    fireEvent.click(screen.getByText("Stage"));
    await settle();
    const trigger = screen.getByRole("combobox", { name: "Stage" });
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("still opens the select when the select itself is clicked", async () => {
    render(<Field label="Stage"><StageSelect /></Field>);
    fireEvent.click(screen.getByRole("combobox"));
    await waitFor(() => expect(screen.getByRole("combobox", { hidden: true }).getAttribute("aria-expanded")).toBe("true"));
  });

  it("runs the caller's onClick first and does nothing more when that prevents the click", () => {
    const onClick = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(<><Label htmlFor="stage" onClick={onClick}>Stage</Label><StageSelect id="stage" /></>);
    fireEvent.click(screen.getByText("Stage"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(document.body);
  });
});

describe.each(controls)("messages on %s", (_name, control) => {
  function Host({ hint, props = {} }: { hint?: string; props?: Record<string, unknown> }) {
    const [error, setError] = useState<string | undefined>("Enter a title");
    return (
      <>
        <button onClick={() => setError(undefined)}>clear</button>
        <Field label="Title" error={error} hint={hint}>{control(props)}</Field>
      </>
    );
  }

  it("links the error, and lets go of it once it is cleared", () => {
    render(<Host />);
    const field = screen.getByLabelText("Title");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(textsOf(describedBy(field))).toEqual(["Enter a title"]);
    expect(screen.getByRole("alert").textContent).toBe("Enter a title");

    fireEvent.click(screen.getByText("clear"));
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(field.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the hint and the error, after the caller's own description", () => {
    render(<><p id="own">Own note</p><Host hint="Keep it short" props={{ "aria-describedby": "own" }} /></>);
    const field = screen.getByLabelText("Title");
    expect(textsOf(describedBy(field))).toEqual(["Own note", "Keep it short", "Enter a title"]);
    fireEvent.click(screen.getByText("clear"));
    expect(textsOf(describedBy(field))).toEqual(["Own note", "Keep it short"]);
  });

  it("is unchanged outside a Field", () => {
    render(<>{control({ "data-testid": "bare" })}</>);
    const field = screen.getByTestId("bare");
    for (const name of ["aria-describedby", "aria-invalid", "aria-required"]) expect(field.hasAttribute(name)).toBe(false);
  });
});

describe("ids", () => {
  it("uses the id given to the Field for the label, the control and the messages", () => {
    render(<Field id="email" label="Email" error="Enter an email"><Input /></Field>);
    const field = screen.getByLabelText("Email");
    expect(field.id).toBe("email");
    expect(describedBy(field)).toEqual(["email-error"]);
  });

  it("lets an id and an aria-invalid on the control win", () => {
    render(<Field label="Email" error="Enter an email"><Input id="mine" aria-invalid={false} data-testid="c" /></Field>);
    expect(screen.getByTestId("c").id).toBe("mine");
    expect(screen.getByTestId("c").getAttribute("aria-invalid")).toBe("false");
  });

  it("keeps two Fields apart", () => {
    render(<><Field label="First"><Input /></Field><Field label="Second"><Input /></Field></>);
    expect(screen.getByLabelText("First")).not.toBe(screen.getByLabelText("Second"));
  });
});

describe("a required Field", () => {
  it("is found by its label without the star, and leaves the browser's own check off", () => {
    render(<Field label="Title" required><Input /></Field>);
    const field = screen.getByLabelText("Title") as HTMLInputElement;
    expect(field.getAttribute("aria-required")).toBe("true");
    expect(field.required).toBe(false);
    expect(screen.getByText("*").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Title" })).toBe(field);
  });
});

describe("the shared dialogs and pickers", () => {
  function Ask({ options }: { options: PromptOptions }) {
    const promptText = usePromptText();
    const confirm = useConfirm();
    return (
      <>
        <button onClick={() => void promptText(options)}>ask</button>
        <button onClick={() => void confirm({ title: "Delete it?" })}>delete</button>
      </>
    );
  }

  it.each([["Reason", "Reason"], [undefined, "Details"]])("the prompt with inputLabel %s is named %s", async (inputLabel, name) => {
    render(<ConfirmProvider><Ask options={{ title: "Reject?", inputLabel }} /></ConfirmProvider>);
    fireEvent.click(screen.getByText("ask"));
    expect(await screen.findByRole("textbox", { name })).toBeTruthy();
  });

  it("the red confirm button uses the solid red", async () => {
    render(<ConfirmProvider><Ask options={{ title: "Reject?" }} /></ConfirmProvider>);
    fireEvent.click(screen.getByText("delete"));
    const classes = (await screen.findByRole("button", { name: "Delete" })).className.split(" ");
    expect(classes).toContain("bg-destructive-solid");
    expect(classes).toContain("text-white");
    expect(classes).not.toContain("bg-primary");
  });

  it("the assignee picker is named by its label and what is picked", () => {
    const users = [{ id: "u1", name: "Asha Rao" }];
    const { rerender } = render(<MultiAssigneePicker users={users} value={[]} onChange={() => {}} placeholder="Pick people" />);
    const trigger = screen.getByRole("button", { name: "Additional Assignees Pick people" });
    expect((screen.getByText("Additional Assignees") as HTMLLabelElement).control).toBe(trigger);
    rerender(<MultiAssigneePicker users={users} value={["u1"]} onChange={() => {}} placeholder="Pick people" />);
    expect(screen.getByRole("button", { name: /^Additional Assignees Asha/ })).toBe(trigger);
  });
});
