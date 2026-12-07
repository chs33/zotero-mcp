import type { ModelOption } from "../types.ts";

/** Remove only Cursor's reasoning parameter; all other vendor parameters remain part of the model. */
export function splitCursorModel(id: string): { base: string; effort: string } | undefined {
  const match = /^(.*?)\[([^\]]+)\]$/.exec(id);
  if (!match) return;
  const params = match[2]!.split(",");
  const at = params.findIndex(p => /^(?:effort|reasoning|reasoning_effort)=/.test(p));
  if (at < 0) return;
  const effort = params.splice(at, 1)[0]!.split("=")[1]!;
  return { base: match[1]! + (params.length ? `[${params.join(",")}]` : ""), effort };
}

export function cursorModels(raw: ModelOption[]) {
  const models: ModelOption[] = [];
  const wires = new Map<string, Map<string, string>>();
  for (const model of raw) {
    const split = splitCursorModel(model.id);
    if (!split) { models.push({ ...model, efforts: [] }); continue; }
    let variants = wires.get(split.base);
    if (!variants) {
      variants = new Map(); wires.set(split.base, variants);
      models.push({ ...model, id: split.base, name: model.name.replace(/\b(?:Extra High|Xhigh|Minimal|Low|Medium|High|Max|None)\b/gi, "").replace(/\s+/g, " ").trim(), efforts: [], defaultEffort: split.effort });
    }
    variants.set(split.effort, model.id);
  }
  const order = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
  for (const model of models) {
    const variants = wires.get(model.id);
    if (variants) model.efforts = [...variants.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map(id => ({ id, name: id }));
  }
  return { models, wires };
}

