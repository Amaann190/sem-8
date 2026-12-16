// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { Button } from "../../artifacts/agency-os/src/components/ui/button";
import { Badge } from "../../artifacts/agency-os/src/components/ui/badge";
import { Input } from "../../artifacts/agency-os/src/components/ui/input";
import { Card, CardContent, CardTitle } from "../../artifacts/agency-os/src/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../artifacts/agency-os/src/components/ui/table";

describe("Button", () => {
  it("renders its label and fires onClick", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Sign In</Button>);
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
  it("does not fire onClick when disabled", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Save
      </Button>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onClick).not.toHaveBeenCalled();
  });
  it("applies variant classes", () => {
    render(<Button variant="outline">Outline</Button>);
    expect(screen.getByRole("button", { name: "Outline" }).className).toContain("border");
  });
});

describe("Input", () => {
  it("is labelled, typeable and keeps the type", () => {
    const onChange = vi.fn();
    render(
      <div>
        <label htmlFor="email">Email</label>
        <Input id="email" type="email" placeholder="email@agency.com" onChange={onChange} />
      </div>,
    );
    const input = screen.getByLabelText("Email") as HTMLInputElement;
    expect(input.type).toBe("email");
    fireEvent.change(input, { target: { value: "a@b.co" } });
    expect(onChange).toHaveBeenCalled();
    expect(input.value).toBe("a@b.co");
  });
});

describe("Badge, Card and Table", () => {
  it("renders badge text", () => {
    render(<Badge>PAID</Badge>);
    expect(screen.getByText("PAID")).toBeTruthy();
  });
  it("renders a card with title and content", () => {
    render(
      <Card>
        <CardTitle>Revenue</CardTitle>
        <CardContent>Rs 5,500</CardContent>
      </Card>,
    );
    expect(screen.getByText("Revenue")).toBeTruthy();
    expect(screen.getByText("Rs 5,500")).toBeTruthy();
  });
  it("renders table rows under the right headers", () => {
    render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Description</TableHead>
            <TableHead>Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>UI/UX Design</TableCell>
            <TableCell>3000</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(screen.getByRole("cell", { name: "UI/UX Design" })).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });
});
