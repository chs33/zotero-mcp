// Native note preparation and the save status line shared by notes and Markdown files.
import type { NoteRequest, SavedMarkdown, SavedNote } from "../types.ts";
import { noteDiagrams } from "./note-html.ts";
import { clip, errMessage, h, icon } from "./dom.ts";
import { t } from "../i18n.ts";

/** An answer's markdown as a note request; diagram.ts is loaded only when the answer has a drawing. */
export async function answerNote(markdown: string, question?: string): Promise<NoteRequest> {
  const srcs = noteDiagrams(markdown);
  const images = srcs.length ? await import("./diagram.ts").then((d) => Promise.all(srcs.map((s) => d.pngOf(s.src, undefined, s.lang).catch(() => null)))) : null;
  return { markdown, ...(question?.trim() ? { title: clip(question, 100) } : {}), ...(images ? { images } : {}) };
}

export type NoteState = { ok: SavedNote | SavedMarkdown } | { err: string; markdown?: boolean };

/** Runs `save`, and hands back the state for the line. */
export async function trySave(save: () => Promise<SavedNote | SavedMarkdown>, markdown = false): Promise<NoteState> {
  try { return { ok: await save() }; } catch (e) { return { err: errMessage(e), markdown }; }
}

export function noteLine(s: NoteState, open: (uri: string) => void): HTMLElement {
  if ("err" in s) return h("div.noteline.noteline--err", { role: "alert" }, icon("warn"), h("span", null, t(s.markdown ? "markdown.saveFailed" : "note.saveFailed", { error: s.err })));
  const md = "attachmentKey" in s.ok;
  const uri = s.ok.uri;
  return h("div.noteline", { role: "status" }, icon("check"), h("span", null, t(md ? "markdown.saved" : "note.saved")),
    h("button.lnk", { type: "button", title: t(md ? "common.open" : "note.show"), onclick: () => open(uri) }, t("common.open")));
}
