export function isVisibleElement(element) {
  if (!element?.isConnected) return false;
  const modal = element.closest(
    '[role="dialog"][aria-modal="true"],dialog[open]',
  );
  const ownStyle = window.getComputedStyle(element);
  if (["hidden", "collapse"].includes(ownStyle.visibility)) return false;
  for (let node = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (
      style.display === "none" ||
      Number(style.opacity) <= 0 ||
      (node.getAttribute("aria-hidden") === "true" &&
        !(modal && node !== modal && node.contains(modal)))
    ) {
      return false;
    }
  }
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.top < window.innerHeight
  );
}

export function pageSnapshotExpression(includeControls, maxControls = 100) {
  return `(${snapshotPage.toString()})(${Boolean(includeControls)}, ${maxControls}, ${isVisibleElement.toString()})`;
}

function snapshotPage(includeControls, maxControls, isVisible) {
  const safeUrl = (raw) => {
    try {
      const url = new URL(raw, location.href);
      return ["http:", "https:"].includes(url.protocol)
        ? url.origin + url.pathname
        : "";
    } catch {
      return "";
    }
  };
  const selectorFor = (element) => {
    const unique = (selector) => {
      if (selector.length > 500) return false;
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === element;
    };
    if (element.id) {
      const selector = "#" + CSS.escape(element.id);
      if (unique(selector)) return selector;
    }
    for (const attribute of [
      "aria-label",
      "data-testid",
      "data-automation-id",
      "name",
      "title",
    ]) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      const selector =
        element.tagName.toLowerCase() +
        "[" +
        attribute +
        '="' +
        CSS.escape(value) +
        '"]';
      if (unique(selector)) return selector;
    }
    const parts = [];
    for (let node = element; node; node = node.parentElement) {
      const siblings = node.parentElement
        ? Array.from(node.parentElement.children).filter(
            (sibling) => sibling.tagName === node.tagName,
          )
        : [node];
      parts.unshift(
        node.tagName.toLowerCase() +
          ":nth-of-type(" +
          (siblings.indexOf(node) + 1) +
          ")",
      );
      const selector = parts.join(" > ");
      if (unique(selector)) return selector;
      if (node.parentElement?.id) {
        const anchored =
          "#" + CSS.escape(node.parentElement.id) + " > " + selector;
        if (unique(anchored)) return anchored;
      }
      if (selector.length > 500) break;
    }
    return null;
  };
  const candidates = includeControls
    ? Array.from(
        document.querySelectorAll(
          'a[href],button,input,textarea,select,[role="button"],[role="link"],' +
            '[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"],' +
            '[role="treeitem"],[role="option"],[role="tab"],[role="menuitem"],[tabindex]',
        ),
      )
        .filter((element) => {
          if (!isVisible(element)) return false;
          const nativeControl = element.matches(
            "a[href],button,input,textarea,select",
          );
          const role = element.getAttribute("role") || "";
          if (
            !nativeControl &&
            ([
              "group",
              "document",
              "grid",
              "row",
              "gridcell",
              "columnheader",
              "rowheader",
              "table",
            ].includes(role) ||
              (!role && element.getAttribute("tabindex") === "-1"))
          )
            return false;
          const type = (element.getAttribute("type") || "").toLowerCase();
          const autocomplete = (
            element.getAttribute("autocomplete") || ""
          ).toLowerCase();
          return (
            !["password", "hidden", "file"].includes(type) &&
            !/(password|one-time-code|cc-number|cc-csc|cc-exp)/.test(
              autocomplete,
            )
          );
        })
        .sort((left, right) => {
          const selection =
            '[role="treeitem"],[role="checkbox"],[role="radio"],[role="option"],[role="menuitem"]';
          return (
            Number(right.matches(selection)) - Number(left.matches(selection))
          );
        })
    : [];
  const controls = candidates.slice(0, maxControls).map((element) => {
    const formField = ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
    const labelledBy = (element.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.innerText || "")
      .join(" ")
      .trim();
    const label =
      element.getAttribute("aria-label") ||
      labelledBy ||
      element.getAttribute("placeholder") ||
      element.labels?.[0]?.innerText ||
      (!formField && (element.innerText || element.textContent)) ||
      element.getAttribute("title") ||
      "";
    const selector = selectorFor(element);
    const checked = element.getAttribute("aria-checked");
    const selected = element.getAttribute("aria-selected");
    const expanded = element.getAttribute("aria-expanded");
    return {
      selector,
      ...(selector
        ? {}
        : { selectorError: "No unique selector within 500 characters." }),
      tag: element.tagName.toLowerCase(),
      role: (element.getAttribute("role") || "").slice(0, 40),
      type: (element.getAttribute("type") || "").slice(0, 40),
      label: label.trim().slice(0, 240),
      href: element.tagName === "A" ? safeUrl(element.href).slice(0, 500) : "",
      disabled:
        element.disabled === true ||
        element.getAttribute("aria-disabled") === "true",
      ...(checked !== null
        ? { checked }
        : element.tagName === "INPUT" &&
            ["checkbox", "radio"].includes(element.type)
          ? {
              checked: element.indeterminate
                ? "mixed"
                : String(element.checked),
            }
          : {}),
      ...(selected !== null ? { selected } : {}),
      ...(expanded !== null ? { expanded } : {}),
    };
  });
  const pageText = document.body?.innerText || "";
  return {
    title: document.title.slice(0, 300),
    url: safeUrl(location.href),
    text: pageText.slice(0, 12_000),
    truncated: pageText.length > 12_000,
    controls,
    controlsTruncated: candidates.length > maxControls,
  };
}
