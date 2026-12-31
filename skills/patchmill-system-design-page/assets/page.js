/* Draws the diagrams of a system design page, and switches its tabs. */
(function () {
  const page = JSON.parse(document.getElementById("page-data").textContent);
  for (const element of document.querySelectorAll("[data-diagram]")) {
    const tab = element.dataset.diagram;
    StructureDiagram.mount(element, {
      ...page[tab],
      label: element.dataset.label,
      // Domain links say what they mean in their labels.
      explainLines: tab === "system",
    });
  }

  const tabs = [...document.querySelectorAll("[role=tab]")];
  const panelOf = (tab) => tab.getAttribute("aria-controls");
  function show(id) {
    const chosen = tabs.find((tab) => panelOf(tab) === id) ?? tabs[0];
    for (const tab of tabs) {
      const on = tab === chosen;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      document.getElementById(panelOf(tab)).hidden = !on;
    }
    return chosen;
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => {
      show(panelOf(tab));
      try {
        history.replaceState(null, "", "#tab=" + panelOf(tab));
      } catch {
        // An isolated frame may refuse. The tab still opens.
      }
    });
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      show(panelOf(tabs[(i + step + tabs.length) % tabs.length])).focus();
    });
  });
  show(location.hash.replace("#tab=", ""));
})();
