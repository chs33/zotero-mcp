import type { ChatQuote } from "../chat-quote.ts";
import { t } from "../i18n.ts";
import { h, icon } from "./dom.ts";

/** A passage is plain text, even when it came from a rendered link or Markdown. */
export function quoteView(q: ChatQuote, jump: () => void, remove?: () => void): HTMLElement {
  const label = t(q.role === "user" ? "quote.user" : "quote.assistant");
  return h("div.chatquote", null,
    h("button.chatquote__source", { type: "button", title: t("quote.jump") + "\n" + q.text, onclick: jump },
      h("span.chatquote__by", null, icon("quote"), label),
      h("span.chatquote__text", null, q.text)),
    remove ? h("button.chip__btn.chatquote__remove", {
      type: "button", title: t("common.remove"), "aria-label": t("chip.remove", { label }), onclick: remove,
    }, icon("close")) : null);
}

/** Chrome scopes document ranges to the shadow host. Gecko also supports ordinary document selections. */
function selectedRange(feed: HTMLElement): { selection: Selection; range: Range } | null {
  const root = feed.getRootNode() as ShadowRoot & { getSelection?(): Selection | null };
  const selection = root.getSelection?.() ?? feed.ownerDocument.getSelection();
  if (!selection || selection.rangeCount !== 1) return null;
  let range = selection.getRangeAt(0);
  if (!feed.contains(range.commonAncestorContainer)) {
    const composed = selection.getComposedRanges?.({ shadowRoots: [root] })[0];
    if (!composed || !feed.contains(composed.startContainer) || !feed.contains(composed.endContainer)) return null;
    range = feed.ownerDocument.createRange();
    range.setStart(composed.startContainer, composed.startOffset);
    range.setEnd(composed.endContainer, composed.endOffset);
  }
  return range.collapsed ? null : { selection, range };
}

/** Only user prose or a single rendered answer block. Exclude controls, tool output and thinking. */
export function quotePopup(wrap: HTMLElement, feed: HTMLElement, attach: (q: ChatQuote) => void) {
  const button = h("button.btn.btn--sm.btn--solid.quote-popup", {
    type: "button", hidden: true, onmousedown: (e: MouseEvent) => e.preventDefault(),
  }, icon("quote"), t("quote.action"));
  wrap.appendChild(button);
  const hide = () => { button.hidden = true; button.onclick = null; };
  const show = () => {
    hide();
    const selected = selectedRange(feed);
    if (!selected) return;
    const { selection, range } = selected;
    const node = range.commonAncestorContainer;
    const container = node.nodeType === 1 ? node as Element : node.parentElement;
    const prose = container?.closest(".msg--user .ubub__text, .msg--assistant .parts > .md");
    const message = prose?.closest<HTMLElement>(".msg");
    const messageId = message?.dataset.messageId;
    if (!messageId || !message || container?.closest("button")) return;
    const text = selection.toString().trim();
    if (!text) return;
    const rect = range.getBoundingClientRect();
    const box = wrap.getBoundingClientRect();
    if (!rect.height || rect.bottom <= box.top || rect.top >= box.bottom) return;
    button.hidden = false;
    const { offsetWidth: w, offsetHeight: height } = button;
    const center = rect.left + rect.width / 2 - box.left;
    const above = rect.top - box.top - height - 5;
    button.style.left = Math.max(4, Math.min(center - w / 2, box.width - w - 4)) + "px";
    button.style.top = (above >= 4 ? above : Math.min(rect.bottom - box.top + 5, box.height - height - 4)) + "px";
    button.onclick = () => {
      hide();
      selection.removeAllRanges();
      attach({ messageId, role: message.classList.contains("msg--user") ? "user" : "assistant", text });
    };
  };
  feed.addEventListener("mouseup", show);
  feed.addEventListener("keyup", e => { if (e.shiftKey || e.key === "Shift") show(); });
  feed.addEventListener("scroll", hide, true);
  const outside = (e: Event) => { if (!button.hidden && !e.composedPath().includes(button)) hide(); };
  const escape = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
  const doc = feed.ownerDocument;
  doc.addEventListener("pointerdown", outside, true);
  doc.addEventListener("keydown", escape, true);
  return { hide, dispose() {
    doc.removeEventListener("pointerdown", outside, true);
    doc.removeEventListener("keydown", escape, true);
  } };
}
