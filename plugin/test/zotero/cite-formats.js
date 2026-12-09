// Real native selectors and note-editor navigation for PDF, EPUB and HTML; no agent calls or library annotations.
async function main(ctx) {
  const { Zotero, win, PathUtils } = ctx;
  await ctx.waitFor(() => typeof win.ZoteroPane.collectionsView?._requireSingleSelection === "function", "collections view initialized");
  await Zotero.Libraries.userLibrary.waitForDataLoad("item");
  const host = ctx.plugin.panel().host;
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const fixtures = PathUtils.join(PathUtils.parent(PathUtils.parent(ctx.env("ZMC_TEST_SCRIPT"))), "fixtures");
  const parent = new Zotero.Item("book");
  parent.setField("title", "Native citation round trip");
  await parent.saveTx();
  const cases = [
    { name: "pdf", path: ctx.env("ZMC_TEST_PDF"), quote: "would increase pay in both groups, but the causal effects are about the same size", page: "1" },
    { name: "epub", path: PathUtils.join(fixtures, "citations.epub"), quote: "EPUB citations preserve precise passage ranges across inline elements and reopen from saved notes" },
    { name: "html", path: PathUtils.join(fixtures, "citations.html"), quote: "HTML citations preserve precise text offsets across inline elements and reopen from saved notes" },
  ];
  const currentReader = att => Zotero.Reader._readers.find(r => r.itemID === att.id && !r._isTabClosed);
  const viewOf = reader => reader._internalReader?._primaryView;
  const spotlight = (reader, name) => name === "pdf" ? viewOf(reader)?._highlightedPosition : viewOf(reader)?._spotlights?.get("Navigation");
  const result = {};
  for (const c of cases) {
    ctx.log("citation", c.name);
    c.att = await Zotero.Attachments.importFromFile({ file: Zotero.File.pathToFile(c.path), parentItemID: parent.id });
    ctx.log("imported", c.name);
    c.href = `zotero://${c.name === "pdf" ? "open-pdf" : "open"}/library/items/${c.att.key}?${new URLSearchParams({ ...(c.page ? { page: c.page } : {}), quote: c.quote })}`;
    await host.open(c.href);
    const reader = await ctx.waitFor(() => currentReader(c.att)?._internalReader && currentReader(c.att), c.name + " reader");
    const position = await ctx.waitFor(() => spotlight(reader, c.name), c.name + " passage highlight");
    c.position = JSON.parse(JSON.stringify(position));
    check(c.name === "pdf" ? position.rects?.length === 2 : position.type === (c.name === "epub" ? "FragmentSelector" : "CssSelector"), c.name + " native position");
    if (c.name !== "pdf") {
      const range = c.name === "epub" ? viewOf(reader).getRange(position.value).toRange() : viewOf(reader).toDisplayedRange(position);
      check(range.toString().replace(/\s+/g, " ") === c.quote, c.name + " exact quote, including inline markup");
    }
    check(!c.att.getAnnotations().length, "citation navigation must not create annotations");
    result[c.name] = c.position;
    await ctx.waitFor(() => !spotlight(reader, c.name), "temporary highlight cleared", 6000);
    if (c.name !== "pdf") {
      await host.open(c.href.replace(/quote=[^&]+/, "quote=" + encodeURIComponent("A repeated quotation should never pick the first occurrence")));
      check(!spotlight(reader, c.name), "ambiguous quote must not select an arbitrary passage");
    }
    // Ready-made targets from selection context take the same native navigation path.
    await host.open(`zotero://open/library/items/${c.att.key}?${new URLSearchParams({ position: JSON.stringify(c.position) })}`);
    const direct = await ctx.waitFor(() => spotlight(reader, c.name), c.name + " direct position");
    check(JSON.stringify(direct) === JSON.stringify(c.position), "explicit native position reaches the same passage");
    win.Zotero_Tabs.close(reader.tabID);
  }
  // Save before any reader is open: all positions must be resolved again, then temporary readers closed.
  win.Zotero_Tabs.select("zotero-pane");
  await win.ZoteroPane.selectItem(parent.id);
  const saved = await host.saveNote({ title: "Native citations", markdown: cases.map(c => `A passage from the ${c.name.toUpperCase()} document. [${c.name} source](${c.href})`).join("\n\n") });
  check(!cases.some(c => currentReader(c.att)), "saving cleans up temporary reader tabs");
  const note = Zotero.Items.getByLibraryAndKey(parent.libraryID, saved.noteKey);
  const stored = [...note.getNote().matchAll(/data-annotation="([^"]+)"/g)].map(m => JSON.parse(decodeURIComponent(m[1])));
  check(stored.length === 3, "all three positions are embedded in note HTML: " + note.getNote());
  for (let i = 0; i < cases.length; i++) {
    check(JSON.stringify(stored[i].position) === JSON.stringify(cases[i].position), "saved position matches chat position");
    check(stored[i].attachmentURI === Zotero.URI.getItemURI(cases[i].att), "stable attachment URI");
  }
  await win.ZoteroPane.selectItem(note.id);
  const editor = await ctx.waitFor(() => {
    const element = win.document.getElementById("zotero-note-editor");
    return element?._editorInstance?._item?.id === note.id && element._editorInstance;
  }, "native note editor");
  await editor._initPromise;
  const editorDoc = editor._iframeWindow.document;
  await ctx.waitFor(() => editorDoc.querySelectorAll(".ProseMirror .highlight").length === 3, "native editor preserves annotations");
  for (const mark of editorDoc.querySelectorAll(".ProseMirror .highlight")) {
    let leaf = mark;
    while (leaf.firstElementChild) leaf = leaf.firstElementChild;
    check(editor._iframeWindow.getComputedStyle(leaf).color === "rgb(5, 162, 239)", "citation blue survives native editor parsing");
    check(leaf.closest("u") || leaf.querySelector("u"), "citation underline survives native editor parsing");
  }
  await ctx.snapshot("citations-styled-in-note");
  // Dispatch the native editor's Show on Page action, without host.open or the plugin's resolver.
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    await editor._messageHandler({ source: editor._iframeWindow, data: { instanceID: editor.instanceID, message: { action: "openAnnotation", ...stored[i] } } });
    const reader = await ctx.waitFor(() => currentReader(c.att)?._internalReader && currentReader(c.att), "note opens " + c.name);
    const position = await ctx.waitFor(() => spotlight(reader, c.name), "native note highlights " + c.name);
    check(JSON.stringify(position) === JSON.stringify(c.position), "native note returns to the same passage");
    check(!c.att.getAnnotations().length, "saving must not create library annotations");
    win.Zotero_Tabs.close(reader.tabID);
  }
  return result;
}
