// Issue text, comments and messages with images. Also the solid labels.
import { el, externalLink, person, renderBlocks } from "web/dom.js";
import { data } from "mock/mode.js";

/** White text when it is readable (4.5:1) on the colour, else black. */
function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) >= 4.5 ? "#fff" : "#000";
}
export function paintLabel(node, name) {
  const color = data.colors[name] ?? "#6e7681";
  node.classList.add("is-solid");
  node.style.setProperty("--label", color);
  node.style.setProperty("--label-ink", inkOn(color));
  return node;
}
export const label = (doc, name) =>
  paintLabel(el(doc, "span", "label", name), name);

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
