// @vitest-environment jsdom
// A lead that is in Won without a client must never be stuck: its card offers the conversion, and saving a lead as Won
// opens the same dialog as dragging it there.
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { SortableLeadCard } from "../../artifacts/agency-os/src/components/sales/lead-card";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { isUnconvertedWin, shouldOfferConversion } from "../../artifacts/agency-os/src/components/sales/lead-logic";

afterEach(() => cleanup());

const lead = (over: Record<string, unknown> = {}) => ({ id: "l1", title: "Acme", stage: "WON", convertedClientId: null, ...over }) as any;

function renderCard(l: any, onConvert = vi.fn(), onDragStart = vi.fn()) {
  render(
    <ConfirmProvider>
      <DndContext onDragStart={onDragStart}>
        <SortableLeadCard lead={l} onConvert={onConvert} />
      </DndContext>
    </ConfirmProvider>,
  );
  return { onConvert, onDragStart };
}

describe("when a conversion is offered", () => {
  it("is offered only for Won leads without a client", () => {
    expect(isUnconvertedWin(lead())).toBe(true);
    expect(isUnconvertedWin(lead({ convertedClientId: "c1" }))).toBe(false);
    expect(isUnconvertedWin(lead({ stage: "NEGOTIATION" }))).toBe(false);
  });

  it("follows a save only when that save moved the lead into Won", () => {
    expect(shouldOfferConversion("NEGOTIATION", lead())).toBe(true);
    expect(shouldOfferConversion(null, lead())).toBe(true); // created directly in Won
    expect(shouldOfferConversion("WON", lead())).toBe(false); // editing a note on a won lead does not nag
    expect(shouldOfferConversion("NEGOTIATION", lead({ convertedClientId: "c1" }))).toBe(false);
    expect(shouldOfferConversion("LEAD", lead({ stage: "LOST" }))).toBe(false);
  });
});

describe("lead card convert button", () => {
  it("converts from the card without starting a drag, by mouse and by keyboard", () => {
    const l = lead();
    const { onConvert, onDragStart } = renderCard(l);
    const button = screen.getByRole("button", { name: "Convert Acme to client" });
    fireEvent.click(button);
    expect(onConvert).toHaveBeenCalledWith(l);
    fireEvent.keyDown(button, { key: "Enter", code: "Enter" });
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it("is absent once the lead has a client or is in another stage", () => {
    renderCard(lead({ convertedClientId: "c1" }));
    renderCard(lead({ id: "l2", stage: "DEMO_GIVEN" }));
    expect(screen.queryByRole("button", { name: /^Convert / })).toBeNull();
  });
});
