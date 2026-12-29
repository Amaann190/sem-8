// The answer of GET /api/dashboard/setup, built from six yes/no facts. No database.
import { describe, expect, it } from "vitest";
import { buildSetupSteps, type SetupFacts } from "../../artifacts/api-server/src/services/setupChecklistService";

const ORDER = ["company", "team", "salary", "holidays", "client", "quotation"] as const;
const facts = (done: readonly string[]) => Object.fromEntries(ORDER.map((id) => [id, done.includes(id)])) as SetupFacts;

describe("buildSetupSteps", () => {
  it("reports nothing done", () => {
    expect(buildSetupSteps(facts([]))).toEqual({
      steps: ORDER.map((id) => ({ id, done: false })), doneCount: 0, total: 6, complete: false,
    });
  });

  it("is complete only when all six are done", () => {
    expect(buildSetupSteps(facts(ORDER))).toEqual({
      steps: ORDER.map((id) => ({ id, done: true })), doneCount: 6, total: 6, complete: true,
    });
    expect(buildSetupSteps(facts(ORDER.slice(1)))).toMatchObject({ doneCount: 5, complete: false });
  });

  it.each(ORDER)("marks only %s when only that is done", (only) => {
    const result = buildSetupSteps(facts([only]));
    expect(result.steps.filter((s) => s.done).map((s) => s.id)).toEqual([only]);
    expect(result).toMatchObject({ doneCount: 1, total: 6, complete: false });
  });

  it("keeps the fixed order whatever order the facts come in", () => {
    const reversed = Object.fromEntries(Object.entries(facts(["team"])).reverse()) as SetupFacts;
    expect(buildSetupSteps(reversed).steps.map((s) => s.id)).toEqual([...ORDER]);
  });
});
