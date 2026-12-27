import type { MarkdownRequest, SavedMarkdown } from "../types.ts";
import { cleanTitle } from "../chat-title.ts";
import { t } from "../i18n.ts";
import { scopedTarget } from "./note.ts";
import { uriFor } from "./open.ts";

/** Import a new stored attachment so Zotero owns the file and its sync lifecycle.
 * Never infer the destination from the active tab after looking up citations. */
export async function saveMarkdown(win: any, req: MarkdownRequest): Promise<SavedMarkdown> {
  const { parent, libraryID } = scopedTarget(req.scope);
  const library = Zotero.Libraries.get(libraryID);
  if (!library?.editable) throw new Error(t("note.readOnly"));
  if (!library.filesEditable) throw new Error(t("markdown.noFiles"));
  const title = cleanTitle(req.title || req.markdown.split("\n", 1)[0] || "", 70)
    .replace(/\.md$/i, "").replace(/[\ud800-\udbff]…$/, "…");
  const base = Zotero.File.getValidFileName(title || "Zotero Agent").replace(/^[.\s]+/, "").trim();
  const filename = (base || "Zotero Agent") + ".md";
  const dir = PathUtils.join(Zotero.getTempDirectory().path, win.crypto.randomUUID());
  const file = PathUtils.join(dir, filename);
  await IOUtils.makeDirectory(dir, { ignoreExisting: false });
  try {
    await IOUtils.writeUTF8(file, req.markdown);
    const attachment = await Zotero.Attachments.importFromFile({
      file, title: filename, contentType: "text/markdown", charset: "utf-8",
      ...(parent ? { parentItemID: parent.id } : { libraryID }),
    });
    return {
      attachmentKey: attachment.key, ...(parent ? { itemKey: parent.key } : {}),
      uri: uriFor({ libraryID, attachmentKey: attachment.key }),
    };
  } finally {
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true }).catch((e: unknown) => Zotero.logError(e));
  }
}
