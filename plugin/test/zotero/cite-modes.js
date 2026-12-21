// Navigation through the real PDF and Reading Mode views, using only the dev library.
async function main(ctx) {
  const { Zotero, win } = ctx;
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  await Zotero.Libraries.userLibrary.waitForDataLoad("item");
  const host = ctx.plugin.panel().host;
  const att = await Zotero.Attachments.importFromFile({ file: Zotero.File.pathToFile(ctx.env("ZMC_TEST_PDF")), libraryID: Zotero.Libraries.userLibraryID });
  const href = `zotero://open-pdf/library/items/${att.key}?`;
  await host.open(href + "page=1");
  const reader = await ctx.waitFor(() => Zotero.Reader._readers.find(r => r.itemID === att.id && r._internalReader), "PDF reader");
  await reader._initPromise;
  const internal = reader._internalReader;
  const pdf = internal._primaryView;
  await pdf.initializedPromise;
  await pdf._pageLabelsPromise;
  // Printed labels intentionally disagree with physical pages. Only this
  // throwaway reader's in-memory labels change; no PDF or library is rewritten.
  const labels = ["i", "1", "2", "3"];
  pdf._pageLabels = new pdf._iframeWindow.Array(...labels);
  const quote = "would increase pay in both groups, but the causal effects are about the same size";
  await host.open(href + new URLSearchParams({ page: "3", quote }));
  const native = await ctx.waitFor(() => pdf._highlightedPosition?.pageIndex === 2 && pdf._highlightedPosition, "native quote position");
  const position = JSON.parse(JSON.stringify(native));
  await ctx.waitFor(() => !pdf._highlightedPosition, "initial spotlight clears", 6000);
  const result = {};
  for (const reading of [false, true]) {
    await internal._setReadingMode(true, reading);
    const view = internal._lastView;
    await view.initializedPromise;
    if (reading) {
      check(view !== pdf, "Reading Mode is the active navigation target");
      view._structure.catalog.pages.forEach((page, index) => { page.label = labels[index]; });
    }
    const currentPage = () => reading ? view._getVisiblePageIndex() : pdf._iframeWindow.PDFViewerApplication.pdfViewer.currentPageNumber - 1;
    await host.open(href + "page=3");
    ctx.log("navigation", reading ? "reading" : "pdf", "page", currentPage(), "pages", reading ? JSON.stringify(view._structure.catalog.pages) : "4");
    await ctx.waitFor(() => currentPage() === 2, "physical page 3 in " + (reading ? "Reading Mode" : "PDF"));
    await host.open(href + "page=i");
    await ctx.waitFor(() => currentPage() === 0, "printed label i");
    // Native positions keep their precedence over a conflicting page parameter.
    const spotlight = () => reading ? view._spotlights?.get("Navigation") : pdf._highlightedPosition;
    await host.open(href + new URLSearchParams({ page: "1", position: JSON.stringify(position) }));
    await ctx.waitFor(() => spotlight()?.pageIndex === 2, "native position spotlight in active mode");
    await host.open(href + new URLSearchParams({ page: "2", quote }));
    await ctx.waitFor(() => spotlight()?.pageIndex === 1, "resolved quote spotlight in active mode");
    if (reading) {
      // Exact passage navigation is centered: the nearest page start can be
      // on the previous page, so verify the mapped passage itself is visible.
      const range = view.toDisplayedRange(spotlight());
      check(range?.toString().replace(/\s+/g, " ").includes("would increase pay"), "Reading Mode maps the native quote");
      await ctx.waitFor(() => {
        const rect = range.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < view._iframeWindow.innerHeight;
      }, "mapped quote is visible");
    }
    check(!att.getAnnotations().length, "navigation creates no library annotations");
    result[reading ? "reading" : "pdf"] = "physical pages, labels, native positions and quotes passed";
  }
  win.Zotero_Tabs.close(reader.tabID);
  return result;
}
