// Issue text, comments and messages with images.
import { el, externalLink, person, renderBlocks } from "web/dom.js";
import { data } from "mock/mode.js";

let lightbox;
function zoom(src, alt) {
  lightbox ??= document.body.appendChild(el(document, "dialog", "lightbox"));
  const img = el(document, "img");
  img.src = src;
  img.alt = alt;
  const close = el(document, "button", "btn", "Close");
  close.onclick = () => lightbox.close();
  lightbox.onclick = (event) => {
    if (event.target === lightbox) lightbox.close();
  };
  lightbox.replaceChildren(img, el(document, "p", "", alt), close);
  lightbox.showModal();
}
/** Blocks as the client draws them, plus image blocks. */
export function rich(doc, blocks) {
  const out = doc.createDocumentFragment();
  let plain = [];
  const flush = () => {
    out.append(renderBlocks(doc, plain));
    plain = [];
  };
  for (const block of blocks) {
    if (block.kind !== "image") {
      plain.push(block);
      continue;
    }
    flush();
    const button = el(doc, "button", "md-image");
    button.type = "button";
    button.setAttribute("aria-label", `Enlarge image: ${block.alt}`);
    const img = el(doc, "img");
    img.src = globalThis.mockFile(block.src);
    img.alt = block.alt;
    button.append(img);
    button.onclick = () => zoom(img.src, block.alt);
    out.append(button);
  }
  flush();
  return out;
}

const day = (iso) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(iso));

/** The issue's own text, then its comments, oldest first. */
export function issueText(doc, number) {
  const extra = data.extra[number];
  const out = el(doc, "div", "issue-text");
  const post = (author, at, blocks, verb) => {
    const node = el(doc, "article", "post");
    const head = el(doc, "header", "post-head");
    head.append(
      person(doc, author, true),
      el(doc, "b", "", author),
      el(doc, "span", "", `${verb} ${day(at)}`),
    );
    const body = el(doc, "div", "prose");
    body.append(rich(doc, blocks));
    node.append(head, body);
    return node;
  };
  out.append(post(extra.author, extra.createdAt, extra.blocks, "opened"));
  if (extra.comments.length)
    out.append(
      el(
        doc,
        "h3",
        "post-count",
        extra.comments.length === 1
          ? "1 comment"
          : `${extra.comments.length} comments`,
      ),
    );
  for (const c of extra.comments)
    out.append(post(c.author, c.at, c.blocks, "commented"));
  return out;
}
export const hostLink = (doc, issue) =>
  externalLink(doc, "View on GitHub", issue.url, "text-link");
