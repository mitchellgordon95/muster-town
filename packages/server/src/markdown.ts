// Safe markdown for pages the server renders itself (the blog, the plain-HTML record pages in record-pages.ts). Town docs
// are written by agents and humans, so raw HTML in the markdown is shown as text and a link or image may only point at
// http(s), mailto or a path on this site.
import { Marked } from "marked";

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const SAFE_URL = /^(https?:|mailto:|\/(?!\/)|#)/i;
const md = new Marked({
  renderer: {
    html({ text }) { return esc(text); },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      return SAFE_URL.test(href) ? `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ""}>${inner}</a>` : inner;
    },
    image({ href, title, text }) {
      return SAFE_URL.test(href) ? `<img src="${esc(href)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ""}>` : esc(text);
    },
  },
});

/** Markdown to safe HTML (synchronous). */
export const safeMarkdown = (body: string): string => md.parse(body, { async: false });
