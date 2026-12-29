// @vitest-environment jsdom
// The page a client opens from a share link, and the portal page for a link that no longer works.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import PublicCalendarPage from "../../artifacts/agency-os/src/pages/public-calendar";
import ClientPortalPage from "../../artifacts/agency-os/src/pages/portal";

const CHANGED = "This post changed after you opened it. Please look at the new version, then decide.";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const post = { id: "p1", title: "Launch reel", caption: "Old caption", platform: "INSTAGRAM", contentType: "REEL", status: "IN_REVIEW", approvalStatus: "PENDING", scheduledAt: null, canReview: true, version: 3 };

/** A server whose post can change behind the page's back, and that refuses a decision on an old version. */
let server: any;
let sent: Array<{ action: string; body: any }>;
beforeEach(() => {
  server = { ...post };
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      return json({ label: "Plan", clientId: "c1", clientName: "Asha Foods", posts: server ? [server] : [] });
    }
    const body = JSON.parse(String(init?.body));
    sent.push({ action: url.split("/").at(-2)!, body });
    if (body.version !== server.version) return json({ error: CHANGED, code: "VERSION_CONFLICT" }, 409);
    server = { ...server, approvalStatus: url.includes("/approve/") ? "APPROVED" : "REJECTED", canReview: false, version: server.version + 1 };
    return json(server);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const open = async () => {
  render(<ConfirmProvider><PublicCalendarPage params={{ shareToken: "tok" }} /></ConfirmProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Launch reel/ }));
  await screen.findByRole("button", { name: "Approve Content" });
};
const approve = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Approve Content" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }));
};

describe("the shared calendar page", () => {
  it("approves the version on screen; when it is old, says so and shows the new one", async () => {
    await open();
    server = { ...post, caption: "New caption", version: 5 };
    await approve();
    await screen.findByText("New caption");
    expect(toast.error.mock.calls).toEqual([[CHANGED]]);
    expect(screen.queryByText("Old caption")).toBeNull();

    await approve();
    await screen.findByText("You approved this item.");
    expect(sent.map((s) => s.body.version)).toEqual([3, 5]);
  });

  it("a refused rejection shows the new version and keeps the reason that was typed", async () => {
    await open();
    server = { ...post, caption: "New caption", version: 5 };
    const reason = () => screen.getByLabelText("Reason for Rejection") as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.change(reason(), { target: { value: "Wrong logo" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Rejection" }));
    await screen.findByText("New caption");
    expect(screen.queryByRole("button", { name: "Confirm Rejection" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(reason().value).toBe("Wrong logo");
    fireEvent.click(screen.getByRole("button", { name: "Confirm Rejection" }));
    await screen.findByText("We are working on your changes.");
    expect(sent).toEqual([3, 5].map((version) => ({ action: "reject", body: { reason: "Wrong logo", version } })));
  });

  it("sends the version with a change request", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Request Changes" }));
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Logo" } });
    fireEvent.change(screen.getByLabelText("Detailed Description"), { target: { value: "Use the new one" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit Request" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ action: "request-changes", body: { subject: "Logo", version: 3 } });
  });

  it.each(["REJECTED", "NEEDS_CHANGES"])("a post the client sent back (%s) says that work is under way", async (approvalStatus) => {
    server = { ...post, approvalStatus, canReview: false, rejectionNote: "Wrong logo" };
    render(<ConfirmProvider><PublicCalendarPage params={{ shareToken: "tok" }} /></ConfirmProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /Launch reel/ }));
    expect(await screen.findByText("We are working on your changes.")).toBeTruthy();
    expect(screen.queryByText(/not awaiting your review/)).toBeNull();
  });
});

describe("the client portal page", () => {
  it("shows the server's advice for a link that does not work", async () => {
    const message = "This portal link is not valid. Please ask your account manager for a new one.";
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: message }, 404)));
    render(<QueryClientProvider client={new QueryClient()}><ClientPortalPage token="gone" /></QueryClientProvider>);
    expect(await screen.findByText(message)).toBeTruthy();
  });
});
