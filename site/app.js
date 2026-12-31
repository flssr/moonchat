(() => {
  // Stable pointer asset URLs updated automatically by tag release workflows;
  // index.html hrefs remain fallback links to GitHub Releases when JS is disabled.
  const MONDCHAT_RELEASE_BASE =
    "https://github.com/flssr/moonchat/releases/download/preview/";
  const JADEKANINCHEN_RELEASE_BASE =
    "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/";
  const RELEASE_ASSETS = {
    installer: `${MONDCHAT_RELEASE_BASE}MondChat-Setup.exe`,
    portable: `${MONDCHAT_RELEASE_BASE}MondChat-win.zip`,
    manifest: `${MONDCHAT_RELEASE_BASE}latest.json`,
    jadekaninchenInstaller: `${JADEKANINCHEN_RELEASE_BASE}Jadekaninchen-Setup.exe`,
    jadekaninchenPortable: `${JADEKANINCHEN_RELEASE_BASE}Jadekaninchen-win.zip`,
    jadekaninchenManifest: `${JADEKANINCHEN_RELEASE_BASE}latest.json`,
  };

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // Map every declarative download and manifest link from the single pointer table.
  document.querySelectorAll("a[data-release-asset]").forEach((link) => {
    const url = RELEASE_ASSETS[link.dataset.releaseAsset];
    if (url) link.href = url;
  });

  const gate = document.getElementById("getGate");
  // Hero CTA opens the two-product dialog while card buttons download directly.
  document.querySelectorAll("[data-open-gate]").forEach((trigger) => {
    trigger.addEventListener("click", (event) => {
      // Fall back to direct download when native <dialog> is unavailable.
      if (typeof gate?.showModal !== "function") return;
      event.preventDefault();
      gate.showModal();
    });
  });

  if (gate) {
    gate.addEventListener("click", (event) => {
      const target = event.target;
      if (target.closest("[data-confirm]")) {
        gate.close();
        window.location.href = RELEASE_ASSETS.installer;
      } else if (target.closest("[data-close]")) {
        gate.close();
      } else if (target.closest("a[data-release-asset]")) {
        gate.close();
      } else if (target === gate) {
        // Close only when clicking outside the dialog bounds.
        const box = gate.getBoundingClientRect();
        const outside =
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom;
        if (outside) gate.close();
      }
    });
  }

  // 标题保留完整的无障碍名称，逐字动画只处理视觉层。
  const title = document.querySelector(".hero h1");
  title.setAttribute("aria-label", title.textContent);
  let order = 0;
  for (const line of [...title.childNodes]) {
    if (line.nodeType !== Node.TEXT_NODE) continue;
    const row = document.createElement("span");
    row.setAttribute("aria-hidden", "true");
    for (const char of line.textContent.match(/[a-zA-Z]+|./gu)) {
      const glyph = document.createElement("span");
      glyph.style.setProperty("--i", order++);
      glyph.textContent = char;
      row.append(glyph);
    }
    line.replaceWith(row);
  }

  const modes = document.querySelector(".modes");
  const messages = document.querySelector(".messages");
  const slides = [
    [
      ["person", "阿南", "嗨，好久不见！"],
      ["person", "阿澈", "好久不见，最近好吗？"],
    ],
    [...messages.children].map((p) => [
      p.querySelector("use").getAttribute("href").slice(1),
      p.querySelector("b").textContent,
      p.querySelector("span span").textContent,
    ]),
    [
      ["bot", "Luna · AI", "你好，我是 Luna。"],
      ["bot", "Echo · AI", "你好呀，叫我 Echo 就好。"],
    ],
  ];
  modes.hidden = false;
  [...modes.children].forEach((button, index) => {
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      for (const item of modes.children)
        item.setAttribute("aria-pressed", item === button);
      slides[index].forEach(([icon, name, text], i) => {
        const p = messages.children[i];
        p.querySelector("use").setAttribute("href", "#" + icon);
        p.querySelector("b").textContent = name;
        p.querySelector("span span").textContent = text;
        if (!motion.matches)
          p.animate(
            [
              { opacity: 0, transform: "translateY(12px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: 400, delay: i * 220, fill: "backwards" },
          );
      });
    });
  });
})();
