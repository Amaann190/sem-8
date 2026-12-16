// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Pagination } from "../../artifacts/agency-os/src/components/common/pagination";
import { TemporaryPasswordDialog } from "../../artifacts/agency-os/src/components/users/temporary-password-dialog";

afterEach(() => cleanup());

describe("Pagination", () => {
  it("renders nothing when everything fits on one page", () => {
    const { container } = render(<Pagination page={1} total={50} onPageChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("shows the range, moves between pages and disables the ends", () => {
    const onPageChange = vi.fn();
    const { rerender } = render(<Pagination page={1} total={120} onPageChange={onPageChange} noun="clients" />);
    expect(screen.getByText("Showing 1-50 of 120 clients")).toBeTruthy();
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPageChange).toHaveBeenCalledWith(2);

    rerender(<Pagination page={3} total={120} onPageChange={onPageChange} noun="clients" />);
    expect(screen.getByText("Showing 101-120 of 120 clients")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(2);
  });

  it("disables both buttons while the next page loads", () => {
    render(<Pagination page={2} total={120} onPageChange={() => {}} busy />);
    expect((screen.getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("TemporaryPasswordDialog", () => {
  it("stays closed without a password", () => {
    render(<TemporaryPasswordDialog userName="Asha" password={null} onClose={() => {}} />);
    expect(screen.queryByTestId("temporary-password-dialog")).toBeNull();
  });

  it("shows the password once, warns about it and copies it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const onClose = vi.fn();
    render(<TemporaryPasswordDialog userName="Asha" password="Tmp-Pass-123" onClose={onClose} />);

    expect(screen.getByTestId("temporary-password-value").textContent).toBe("Tmp-Pass-123");
    expect(screen.getByRole("alert").textContent).toMatch(/only once/i);
    expect(screen.getByRole("dialog").textContent).toContain("Asha");

    fireEvent.click(screen.getByTestId("copy-temporary-password"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Tmp-Pass-123"));

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });
});
