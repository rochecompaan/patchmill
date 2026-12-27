/** `?ui=current` shows the client as it is; anything else shows the proposal. */
export const PROPOSED =
  new URLSearchParams(location.search).get("ui") !== "current";
document.documentElement.classList.toggle("proposed", PROPOSED);
export const data = JSON.parse(
  document.getElementById("mock-data").textContent,
);
