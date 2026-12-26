// The striped bar on top. It is not part of the design.
import { PROPOSED } from "mock/mode.js";

const JUMPS = [
  ["#/board", "Board"],
  ["#/issue/227", "Waiting"],
  ["#/issue/250", "Working"],
  ["#/issue/210", "In review"],
  ["#/issue/263", "Terminal"],
  ["#/issue/247", "Blocked"],
  ["#/issue/231", "Finished"],
  ["#/issue/383", "Not started, with images"],
];
const bar = document.createElement("nav");
bar.className = "mockbar";
bar.setAttribute("aria-label", "Mockup controls");
bar.innerHTML =
  '<b>MOCKUP</b><span class="mockbar-ui"></span><span class="mockbar-jumps"></span>';
for (const [on, ui, name] of [
  [!PROPOSED, "current", "Current"],
  [PROPOSED, "proposed", "Proposed"],
]) {
  const button = document.createElement("button");
  button.textContent = name;
  button.setAttribute("aria-pressed", String(on));
  button.onclick = () => {
    const url = new URL(location.href);
    url.searchParams.set("ui", ui);
    location.href = url.href;
  };
  bar.children[1].append(button);
}
for (const [href, name] of JUMPS) {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = name;
  bar.children[2].append(link);
}
const sync = () => {
  for (const link of bar.querySelectorAll("a"))
    link.toggleAttribute(
      "aria-current",
      link.getAttribute("href") === (location.hash || "#/board"),
    );
};
window.addEventListener("hashchange", sync);
sync();
document.body.prepend(bar);
