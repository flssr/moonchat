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

  const ASSET_META = {
    installer: {
      name: "MondChat 安装程序 (.exe)",
      size: "约 14 MB",
      releaseUrl: "https://github.com/flssr/moonchat/releases/tag/preview",
    },
    portable: {
      name: "MondChat 绿色压缩包 (.zip)",
      size: "约 16 MB",
      releaseUrl: "https://github.com/flssr/moonchat/releases/tag/preview",
    },
    manifest: {
      name: "MondChat 版本清单 (latest.json)",
      size: "JSON 文件",
      releaseUrl: "https://github.com/flssr/moonchat/releases/tag/preview",
    },
    jadekaninchenInstaller: {
      name: "玉兔（Jadekaninchen）安装程序 (.exe)",
      size: "约 42 MB",
      releaseUrl:
        "https://github.com/flssr/moonchat/releases/tag/jadekaninchen-latest",
    },
    jadekaninchenPortable: {
      name: "玉兔（Jadekaninchen）绿色压缩包 (.zip)",
      size: "约 61 MB",
      releaseUrl:
        "https://github.com/flssr/moonchat/releases/tag/jadekaninchen-latest",
    },
    jadekaninchenManifest: {
      name: "玉兔（Jadekaninchen）版本清单 (latest.json)",
      size: "JSON 文件",
      releaseUrl:
        "https://github.com/flssr/moonchat/releases/tag/jadekaninchen-latest",
    },
  };

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // Map every declarative download and manifest link from the single pointer table.
  document.querySelectorAll("a[data-release-asset]").forEach((link) => {
    const url = RELEASE_ASSETS[link.dataset.releaseAsset];
    if (url) link.href = url;
  });

  function isNonWindowsPlatform() {
    const ua = navigator.userAgent || "";
    const platform =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      "";
    if (/android|iphone|ipad|ipod|mobile/i.test(ua)) return true;
    if (/mac|linux|x11|cros/i.test(ua)) return true;
    if (/win/i.test(ua) || /win/i.test(platform)) return false;
    return true;
  }

  // Show a non-blocking platform notice on macOS, Linux, and mobile browsers.
  if (isNonWindowsPlatform()) {
    document.querySelectorAll("[data-platform-banner]").forEach((banner) => {
      banner.hidden = false;
    });
  }

  async function copySiteUrl(button) {
    const url =
      window.location.protocol === "http:" ||
      window.location.protocol === "https:"
        ? window.location.href.split("#")[0]
        : "https://mondchat.com/";
    let copied = false;
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        // Fallback below handles non-secure contexts or blocked clipboard permissions.
      }
    }
    if (!copied) {
      const input = document.createElement("textarea");
      input.value = url;
      input.setAttribute("readonly", "");
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.append(input);
      input.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      input.remove();
    }
    const defaultLabel =
      button.dataset.defaultLabel || button.textContent.trim();
    button.dataset.defaultLabel = defaultLabel;
    button.textContent = copied ? "已复制网址，可发送到 Windows 电脑" : url;
    window.setTimeout(() => {
      button.textContent = defaultLabel;
    }, 2600);
  }

  document.querySelectorAll("[data-copy-url]").forEach((button) => {
    button.addEventListener("click", () => {
      copySiteUrl(button);
    });
  });

  function renderDownloadFeedback(panel, assetKey) {
    if (!panel) return;
    const meta = ASSET_META[assetKey] || ASSET_META.installer;
    const status = panel.querySelector("[data-feedback-status]");
    const releaseLink = panel.querySelector("[data-feedback-release]");
    if (status) {
      status.textContent = `正在从 GitHub Releases 开始下载 ${meta.name}（${meta.size}）…`;
    }
    if (releaseLink) {
      releaseLink.href = meta.releaseUrl;
    }
    panel.hidden = false;
  }

  function triggerAssetDownload(assetKey) {
    const url = RELEASE_ASSETS[assetKey];
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
  }

  function isOutsideDialog(dialog, event) {
    const box = dialog.getBoundingClientRect();
    return (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    );
  }

  const downloadsSection = document.getElementById("downloads");
  const downloadsFeedback = document.getElementById("downloadsFeedback");
  if (downloadsSection && downloadsFeedback) {
    downloadsSection.addEventListener("click", (event) => {
      const link = event.target.closest("a[data-release-asset]");
      if (link) {
        renderDownloadFeedback(downloadsFeedback, link.dataset.releaseAsset);
        return;
      }
      if (event.target.closest("[data-feedback-close]")) {
        downloadsFeedback.hidden = true;
      }
    });
  }

  const gate = document.getElementById("getGate");
  const gateFeedback = document.getElementById("gateFeedback");
  // Hero CTA opens the quick-start dialog while card buttons download directly.
  document.querySelectorAll("[data-open-gate]").forEach((trigger) => {
    trigger.addEventListener("click", (event) => {
      // Fall back to direct download when native <dialog> is unavailable.
      if (typeof gate?.showModal !== "function") return;
      event.preventDefault();
      if (gateFeedback) gateFeedback.hidden = true;
      gate.showModal();
      // Focus the dialog itself so the first inline link does not get a stray focus ring.
      gate.focus({ preventScroll: true });
    });
  });

  if (gate) {
    gate.addEventListener("click", (event) => {
      const target = event.target;
      const confirmBtn = target.closest("[data-confirm]");
      if (confirmBtn) {
        const key = confirmBtn.dataset.downloadKey || "installer";
        renderDownloadFeedback(gateFeedback, key);
        triggerAssetDownload(key);
        return;
      }
      if (target.closest("[data-close]")) {
        gate.close();
        return;
      }
      const assetLink = target.closest("a[data-release-asset]");
      if (assetLink) {
        // Keep the dialog open so users see download status and next steps.
        renderDownloadFeedback(gateFeedback, assetLink.dataset.releaseAsset);
        return;
      }
      if (target === gate && isOutsideDialog(gate, event)) {
        gate.close();
      }
    });
  }

  const lightbox = document.getElementById("shotLightbox");
  if (lightbox) {
    const lightboxImg = lightbox.querySelector(".lightbox__img");
    const lightboxTitle = lightbox.querySelector("#lightboxTitle");
    const lightboxRaw = lightbox.querySelector("[data-lightbox-raw]");

    document.querySelectorAll("a.shot").forEach((shot) => {
      shot.addEventListener("click", (event) => {
        if (typeof lightbox.showModal !== "function") return;
        const img = shot.querySelector("img");
        if (!img || !lightboxImg) return;
        event.preventDefault();
        const href = shot.getAttribute("href") || img.getAttribute("src") || "";
        lightboxImg.src = href;
        lightboxImg.alt = img.alt || "";
        if (lightboxTitle) {
          lightboxTitle.textContent = shot.dataset.lightboxTitle || "查看原图";
        }
        if (lightboxRaw) {
          lightboxRaw.href = href;
        }
        lightbox.showModal();
        lightbox.focus({ preventScroll: true });
      });
    });

    lightbox.addEventListener("click", (event) => {
      if (
        event.target.closest("[data-lightbox-close]") ||
        (event.target === lightbox && isOutsideDialog(lightbox, event))
      ) {
        lightbox.close();
      }
    });
  }

  // Keep the accessible heading intact while splitting visual glyphs for entrance motion.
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
