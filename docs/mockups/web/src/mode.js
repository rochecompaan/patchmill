/** `?ui=current` shows the client as it is; anything else shows the proposal. */
export const PROPOSED =
  new URLSearchParams(location.search).get("ui") !== "current";
document.documentElement.classList.toggle("proposed", PROPOSED);
export const data = JSON.parse(
  document.getElementById("mock-data").textContent,
);
/** One saved choice. Storage can be disabled. */
export function choice(key, fallback) {
  try {
    return localStorage.getItem("patchmill-mock-" + key) ?? fallback;
  } catch {
    return fallback;
  }
}
export function choose(key, value) {
  try {
    localStorage.setItem("patchmill-mock-" + key, value);
  } catch {
    /* Keep the choice for this page. */
  }
}
