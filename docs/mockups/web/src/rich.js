// Text with images: messages, issue text and comments.
import { el, renderBlocks } from "web/dom.js";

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
