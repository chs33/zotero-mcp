// Real native selectors, note-editor navigation and Markdown export for PDF, EPUB and HTML.
// For editor and preview clicks, put the updated MyToolkit XPI in the isolated
// .dev/profile/extensions/my-util@example.com.xpi and set ZMC_TEST_SCHOLAR_SKETCH=1.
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
    c.href = `zotero://open-pdf/library/items/${c.att.key}?${c.page ? "page=" + c.page + "&" : ""}quote=${encodeURIComponent(c.quote)}`;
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
    const hint = c.name === "epub" ? "cfi" : "sel";
    await host.open(c.name === "pdf" ? c.href : c.href + "&" + hint + "=" + encodeURIComponent(c.position.value));
    const direct = await ctx.waitFor(() => spotlight(reader, c.name), c.name + " verified hint");
    check(JSON.stringify(direct) === JSON.stringify(c.position), "native hint reaches the same passage");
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
  // Original links in a stored Markdown attachment, including when a different
  // item is selected. No editing or replacing the native note above.
  const library = { kind: "local", id: String(parent.libraryID) };
  const scope = { kind: "paper", library, itemKey: parent.key, label: "Citation test" };
  const markdown = "Sources\n\n" + cases.map(c => "[" + c.name + " source](" + c.href + ")").join("\n\n");
  const savedMd = await host.saveMarkdown({ title: "Résumé / notes?", markdown, scope });
  const md = Zotero.Items.getByLibraryAndKey(parent.libraryID, savedMd.attachmentKey);
  check(md.parentID === parent.id && md.attachmentContentType === "text/markdown", "stored Markdown on conversation parent");
  check(md.attachmentLinkMode === Zotero.Attachments.LINK_MODE_IMPORTED_FILE && md.attachmentFilename.endsWith(".md"), "Zotero owns the Markdown file");
  const source = await ctx.IOUtils.readUTF8(await md.getFilePathAsync());
  check(source === markdown, "export must preserve Copy answer text");
  const links = [...source.matchAll(/\]\((zotero:[^)]+)\)/g)].map(m => m[1]);
  check(links.length === cases.length, "each source is a Markdown link");
  for (const [i, c] of cases.entries()) {
    const params = new win.URLSearchParams(links[i].split("?")[1]);
    check(!params.has("position") && params.get("quote") === c.quote, "Markdown lost the " + c.name + " target");
    check(!c.att.getAnnotations().length && !currentReader(c.att), "no persistent highlights or temporary readers");
  }
  const standalone = await host.saveMarkdown({ scope: { kind: "library", library }, markdown: "Standalone **answer**" });
  check(!Zotero.Items.getByLibraryAndKey(parent.libraryID, standalone.attachmentKey).parentID, "library Markdown is standalone");
  ctx.log("stored Markdown", md.attachmentFilename);
  if (ctx.env("ZMC_TEST_SCHOLAR_SKETCH")) {
    await ctx.waitFor(() => Zotero.ScholarSketch?.data.initialized, "Scholar Sketch initialized");
    check(Zotero.MyUtil?.api?.passages, "passage service registered");
    const mdLink = standalone.uri + "?quote=Standalone%20answer";
    const mdNote = await host.saveNote({ scope, markdown: "[Markdown](" + mdLink + ")" });
    const mdHtml = Zotero.Items.getByLibraryAndKey(parent.libraryID, mdNote.noteKey).getNote();
    check(mdHtml.includes(mdLink) && !mdHtml.includes("data-annotation="), "Markdown remains an ordinary native-note hyperlink");
    await host.open(mdLink);
    const mdTab = await ctx.waitFor(() => win.document.querySelector(".zotero-markdown-tab-content"), "Markdown as source");
    const mdSpot = () => mdTab.querySelector("iframe")?.contentDocument?.querySelector(".zmd-passage-flash");
    await ctx.waitFor(mdSpot, "Agent jumps to formatted Markdown");
    check(Zotero.ScholarSketch.api.markdown.activePassage(win)?.item.key === standalone.attachmentKey, "correct active Markdown source");

    await ctx.waitFor(() => !mdSpot(), "Markdown clears flash", 5000);
    win.ZoteroPane.loadURI(mdLink);
    await ctx.waitFor(mdSpot, "Zotero protocol jumps to Markdown");
    mdTab.querySelector('[data-action="mode-toggle"]').click();
    (await ctx.waitFor(() => mdTab.querySelector('[data-mode="preview"]'), "Markdown reading mode")).click();
    await ctx.waitFor(() => mdTab.querySelector(".zotero-markdown-preview-inner strong"), "Markdown source rendered");
    await host.open(mdLink);
    await ctx.waitFor(() => mdTab.querySelector(".zmd-passage-overlay"), "preview highlights formatted Markdown");
    mdTab.querySelector('[data-action="mode-toggle"]').click();
    (await ctx.waitFor(() => mdTab.querySelector('[data-mode="live"]'), "restore Live mode")).click();
    win.Zotero_Tabs.close(win.Zotero_Tabs.selectedID);
    await ctx.waitFor(() => !mdTab.isConnected, "Markdown source tab closed");
    ctx.log("chat and protocol highlighted Markdown");

    const drawing = '```svg\n<svg viewBox="0 0 50 32"><path d="M1 2 H8" stroke="accent"/></svg>\n```';
    const pasted = await host.saveMarkdown({ scope, markdown: "Pasted link\n\n" + mdLink + "\n\n" + drawing });
    await host.open(pasted.uri);
    const pastedID = win.Zotero_Tabs.selectedID;
    const pastedTab = await ctx.waitFor(() => win.document.querySelector(".zotero-markdown-tab-content"), "pasted note");
    pastedTab.querySelector('[data-action="mode-toggle"]').click();
    (await ctx.waitFor(() => pastedTab.querySelector('[data-mode="live"]'), "Live mode")).click();
    const frame = () => pastedTab.querySelector(".zmd-codemirror-iframe")?.contentDocument;
    await ctx.waitFor(() => frame()?.querySelector(".zmd-lp-mermaid img")?.naturalWidth, "static SVG in Live mode");
    const plain = await ctx.waitFor(() => frame()?.querySelector("[data-zmd-link]"), "bare passage in Live mode");
    ctx.log("visible clipboard link", plain.textContent === mdLink);
    plain.scrollIntoView({ block: "center" });
    await ctx.sleep(300);
    const { left, top } = plain.getClientRects()[0];
    const doc = frame(), view = doc.defaultView;
    const click = { bubbles: true, cancelable: true, clientX: left + 4, clientY: top + 5, button: 0 };
    check(plain.contains(doc.elementFromPoint(click.clientX, click.clientY)), "visible passage link under pointer");
    for (const type of ["mousedown", "mouseup"]) {
      if (view.windowUtils) view.windowUtils.sendMouseEvent(type, click.clientX, click.clientY, 0, 1, 0);
      else doc.elementFromPoint(click.clientX, click.clientY).dispatchEvent(new view.MouseEvent(type, click));
      await ctx.sleep(70);
    }
    await ctx.waitFor(() => win.Zotero_Tabs.selectedID !== pastedID, "plain click changes tabs");
    const target = await ctx.waitFor(() => [...win.document.querySelectorAll(".zmd-codemirror-iframe")]
      .find(f => f.contentDocument?.querySelector(".zmd-passage-flash, .zmd-passage-overlay")) ||
      win.document.querySelector(".zmd-passage-overlay"), "plain click opens and highlights Markdown");
    check(target && Zotero.ScholarSketch.api.markdown.activePassage(win)?.item.key === standalone.attachmentKey, "plain click reached the correct Markdown tab");
    win.Zotero_Tabs.close(win.Zotero_Tabs.selectedID);
    win.Zotero_Tabs.close(pastedID);
    await ctx.waitFor(() => !pastedTab.isConnected, "pasted note closed");
    ctx.log("plain click highlighted Markdown");
    await host.open(savedMd.uri);
    const tab = await ctx.waitFor(() => win.document.querySelector(".zotero-markdown-tab-content"), "Markdown editor");
    const tabID = win.Zotero_Tabs.selectedID;
    const marker = await ctx.waitFor(() => {
      const doc = tab.querySelector(".zmd-codemirror-iframe")?.contentDocument;
      return [...doc?.querySelectorAll("[data-zmd-link]") ?? []].find(el => el.textContent.includes("html source"));
    }, "HTML source in live editor");
    const Mouse = marker.ownerDocument.defaultView.MouseEvent;
    marker.dispatchEvent(new Mouse("mousedown", { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true, button: 0 }));
    const html = cases.find(c => c.name === "html");
    const existing = await ctx.waitFor(() => currentReader(html.att), "Cmd-click opens snapshot");
    const highlight = await ctx.waitFor(() => spotlight(existing, "html"), "editor highlights snapshot");
    check(JSON.stringify(highlight) === JSON.stringify(html.position), "same text offsets from live editor");
    await ctx.waitFor(() => !spotlight(existing, "html"), "temporary editor highlight cleared", 6000);
    ctx.log("Cmd-click highlighted HTML");
    win.Zotero_Tabs.select(tabID);
    const toggle = await ctx.waitFor(() => tab.querySelector('[data-action="mode-toggle"]'), "mode menu");
    toggle.click();
    (await ctx.waitFor(() => tab.querySelector('[data-mode="preview"]'), "reading mode")).click();
    const anchors = await ctx.waitFor(() => {
      const a = tab.querySelectorAll('.zotero-markdown-preview-host a[href^="zotero:"]');
      return a.length === cases.length && a;
    }, "clickable citations in Scholar Sketch");
    for (const [i, c] of cases.entries()) {
      win.Zotero_Tabs.select(tabID);
      anchors[i].click();
      const reader = await ctx.waitFor(() => currentReader(c.att)?._internalReader && currentReader(c.att), "Markdown opens " + c.name);
      const pos = await ctx.waitFor(() => spotlight(reader, c.name), "Markdown highlights " + c.name);
      check(JSON.stringify(pos) === JSON.stringify(c.position), "same passage from Scholar Sketch");
      check(!c.att.getAnnotations().length, "no persistent annotation from Scholar Sketch");
      ctx.log("Scholar Sketch highlighted", c.name);
      win.Zotero_Tabs.close(reader.tabID);
    }
  }
  return result;
}
