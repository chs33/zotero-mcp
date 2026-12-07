import assert from "node:assert/strict";
import { test } from "node:test";
import { cursorModels, splitCursorModel } from "../../src/agent/cursor-models.ts";

test("Cursor separates only advertised reasoning variants and preserves other parameters", () => {
  for (const key of ["effort", "reasoning", "reasoning_effort"]) {
    const raw = ["high", "low"].map(level => ({ id: `model[thinking=true,${key}=${level},context=1m,fast=false]`, name: `Model ${level}` }));
    const base = "model[thinking=true,context=1m,fast=false]";
    const result = cursorModels([...raw, { id: "model[fast=true]", name: "Model Fast" }]);
    assert.deepEqual(splitCursorModel(raw[0]!.id), { base, effort: "high" });
    assert.equal(result.models.length, 2);
    assert.deepEqual(result.models[0]!.efforts?.map(e => e.id), ["low", "high"]);
    assert.equal(result.models[0]!.defaultEffort, "high");
    assert.equal(result.wires.get(base)?.get("low"), raw[1]!.id);
    assert.deepEqual(result.models[1]!.efforts, []);
    assert.equal(splitCursorModel("auto-smart[optimize_for=balanced]"), undefined);
  }
});

