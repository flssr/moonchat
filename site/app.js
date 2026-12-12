(() => {
  // Release preview 资产唯一出处：
  // - portable / manifest 由 CI 每次 main 构建覆盖，文件名固定（版本与 sha256 以 latest.json 为准）；
  // - kit 与旧版 installer 独立发版，换包只改这里；
  // index.html 上的 href 仅作无 JS 兜底，指向 preview 发布页。
  const RELEASE_BASE = 'https://github.com/flssr/moonchat/releases/download/preview/';
  const RELEASE_ASSETS = {
    portable: `${RELEASE_BASE}MondChat-win.zip`,
    manifest: `${RELEASE_BASE}latest.json`,
    kit: `${RELEASE_BASE}jadekaninchen-mondchat-kit-1.1.2.zip`,
    installer: `${RELEASE_BASE}MondChat-Setup-1.1.2.exe`,
  };

  const root = document.documentElement;
  const btn = document.getElementById('themeBtn');
  const store = {
    get() { try { return localStorage.getItem('mondchat-theme'); } catch { return null; } },
    set(v) { try { localStorage.setItem('mondchat-theme', v); } catch { /* file:// or private mode */ } },
  };
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;

  const apply = (theme) => {
    root.dataset.theme = theme;
  };

  apply(store.get() || (prefersDark ? 'dark' : 'light'));

  btn?.addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    apply(next);
    store.set(next);
  });

  // Hero quote: 人机共生——工具怎么塑造人、人怎么和会说话的机器待着。
  const quotes = [
    ['我们只能看到前方很短的一段，但那里已经有足够多的事情要做。', '艾伦·图灵'],
    ['计算机是人类心灵的自行车。', '史蒂夫·乔布斯'],
    ['我不害怕计算机，我害怕的是没有它们。', '艾萨克·阿西莫夫'],
    ['我们都是赛博格。', '唐娜·哈拉维'],
    ['我们的书写工具也在参与我们的思考。', '尼采'],
    ['我们最好确信，交给机器的目的，正是我们真正想要的目的。', '诺伯特·维纳'],
  ];
  const figure = document.getElementById('heroQuote');
  const quoteText = figure?.querySelector('blockquote p');
  const quoteBy = figure?.querySelector('figcaption');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let index = 0;
  let timer = 0;

  const swap = () => {
    if (figure.matches(':hover, :focus-within') || motion.matches) return;
    index = (index + 1) % quotes.length;
    const [text, author] = quotes[index];
    figure.classList.add('is-swapping');
    window.setTimeout(() => {
      quoteText.textContent = text;
      quoteBy.textContent = author;
      figure.classList.remove('is-swapping');
    }, 420);
  };

  const stop = () => {
    if (timer) window.clearInterval(timer);
    timer = 0;
  };
  const start = () => {
    stop();
    // 减少动态时不轮换，只留当前这一条。
    if (motion.matches) return;
    timer = window.setInterval(swap, 8000);
  };

  if (figure) {
    // 悬停、键盘聚焦都暂停；读屏用户把焦点放上去就不会被换内容。
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else start();
    });
    motion.addEventListener?.('change', start);
    start();
  }

  // 绿色压缩包只跑在 x64 的 Windows 10+：点「现在体验」先提醒解压运行，确认了才去下载。
  document.querySelectorAll('a[data-release-asset]').forEach((link) => {
    const url = RELEASE_ASSETS[link.dataset.releaseAsset];
    if (url) link.href = url;
  });

  const gate = document.getElementById('getGate');
  const download = document.querySelector('[data-release-asset=portable]');

  download.addEventListener('click', (event) => {
    // 没有原生 dialog 就把链接让过去（直接下载绿色压缩包）；没有 JS 时退回到 preview 发布页。
    if (typeof gate?.showModal !== 'function') return;
    event.preventDefault();
    gate.showModal();
  });

  if (gate) {
    gate.addEventListener('click', (event) => {
      const target = event.target;
      if (target.closest('[data-confirm]')) {
        gate.close();
        window.location.href = RELEASE_ASSETS.portable;
      } else if (target.closest('[data-close]')) {
        gate.close();
      } else if (target === gate) {
        // 只有点面板外的遮罩才关，点面板里的留白不算。
        const box = gate.getBoundingClientRect();
        const outside = event.clientX < box.left || event.clientX > box.right
          || event.clientY < box.top || event.clientY > box.bottom;
        if (outside) gate.close();
      }
    });
  }

  // 标题保留完整的无障碍名称，逐字动画只处理视觉层。
  const title = document.querySelector('.hero h1');
  title.setAttribute('aria-label', title.textContent);
  let order = 0;
  for (const line of [...title.childNodes]) {
    if (line.nodeType !== Node.TEXT_NODE) continue;
    const row = document.createElement('span');
    row.setAttribute('aria-hidden', 'true');
    for (const char of line.textContent.match(/[a-zA-Z]+|./gu)) {
      const glyph = document.createElement('span');
      glyph.style.setProperty('--i', order++);
      glyph.textContent = char;
      row.append(glyph);
    }
    line.replaceWith(row);
  }

  const modes = document.querySelector('.modes');
  const messages = document.querySelector('.messages');
  const slides = [
    [['person', '阿南', '周六晚上吃火锅？'], ['person', '阿澈', '行啊，还是上次那家？']],
    [...messages.children].map(p => [
      p.querySelector('use').getAttribute('href').slice(1),
      p.querySelector('b').textContent,
      p.querySelector('span span').textContent,
    ]),
    [['bot', 'Luna · AI', '周六吃烤肉怎么样？'], ['bot', 'Echo · AI', '小满吃素，换一家吧。']],
  ];
  modes.hidden = false;
  [...modes.children].forEach((button, index) => {
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      for (const item of modes.children) item.setAttribute('aria-pressed', item === button);
      slides[index].forEach(([icon, name, text], i) => {
        const p = messages.children[i];
        p.querySelector('use').setAttribute('href', '#' + icon);
        p.querySelector('b').textContent = name;
        p.querySelector('span span').textContent = text;
        if (!motion.matches) p.animate([
          { opacity: 0, transform: 'translateY(12px)' },
          { opacity: 1, transform: 'none' },
        ], { duration: 400, delay: i * 220, fill: 'backwards' });
      });
    });
  });

  // 标题和引言里的 <br> 换成行遮罩：每行各自从自己的遮罩里推上来，
  // 滚走再滑回来还会重演；没有 JS 时这里不拆，标题按整块淡入。
  document.querySelectorAll('.reveal h2, .band blockquote p').forEach((el) => {
    if (!/<br\s*\/?>/i.test(el.innerHTML)) return;
    el.innerHTML = el.innerHTML
      .split(/<br\s*\/?>/i)
      .map((line, i) => `<span class="ln"><span class="ln__i" style="--i:${i}">${line.trim()}</span></span>`)
      .join('');
  });
})();
