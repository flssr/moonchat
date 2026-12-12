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

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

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
  let index = 0;
  let timer = 0;

  const swap = () => {
    if (!figure || figure.matches(':hover, :focus-within') || motion.matches) return;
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
    if (!figure || motion.matches) return;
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

  // 绿色压缩包只跑在 x64 的 Windows 10+：点下载先说明解压运行，确认了才去下载。
  document.querySelectorAll('a[data-release-asset]').forEach((link) => {
    const url = RELEASE_ASSETS[link.dataset.releaseAsset];
    if (url) link.href = url;
  });

  const gate = document.getElementById('getGate');
  const portableLinks = document.querySelectorAll('a[data-release-asset="portable"]');

  // 没有原生 dialog 就把链接让过去（直接下载绿色压缩包）；没有 JS 时退回到 preview 发布页。
  if (gate && typeof gate.showModal === 'function') {
    portableLinks.forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        gate.showModal();
      });
    });

    gate.addEventListener('click', (event) => {
      const target = event.target.closest?.('[data-confirm], [data-close]');
      if (target?.hasAttribute('data-confirm')) {
        gate.close();
        window.location.href = RELEASE_ASSETS.portable;
      } else if (target?.hasAttribute('data-close')) {
        gate.close();
      } else if (event.target === gate) {
        // 只有点面板外的遮罩才关，点面板里的留白不算。
        const box = gate.getBoundingClientRect();
        const outside = event.clientX < box.left || event.clientX > box.right
          || event.clientY < box.top || event.clientY > box.bottom;
        if (outside) gate.close();
      }
    });
  }

  // 首屏对话示例：三组静态消息，手动切换，不自动轮播。
  const modes = document.querySelector('.modes');
  const messages = document.querySelector('.messages');
  const chatTitle = document.querySelector('.chat__title');
  const chatTag = document.querySelector('.chat__tag');
  const slides = [
    {
      title: '周末聚餐',
      tag: '2 人',
      msgs: [
        ['ic-user', '阿南', '周六晚上吃火锅？'],
        ['ic-user', '阿澈', '行啊，还是上次那家？'],
      ],
    },
    {
      title: '# 周末计划',
      tag: '3 人 · 1 AI',
      msgs: [
        ['ic-user', '小满', '就剩鸡蛋和米饭了，吃啥？'],
        ['ic-bot', 'Echo · AI', '炒个饭吧。家里有葱吗？'],
      ],
    },
    {
      title: 'Echo × Luna',
      tag: '2 AI',
      msgs: [
        ['ic-bot', 'Echo · AI', '周六吃烤肉怎么样？'],
        ['ic-bot', 'Luna · AI', '小满吃素，换一家吧。'],
      ],
    },
  ];

  if (modes && messages && modes.children.length > 1) {
    const buttons = [...modes.querySelectorAll('button')];
    modes.style.setProperty('--idx', '1');
    modes.hidden = false;

    buttons.forEach((button, buttonIndex) => {
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-pressed') === 'true') return;
        for (const item of buttons) item.setAttribute('aria-pressed', item === button);
        modes.style.setProperty('--idx', buttonIndex);

        const slide = slides[buttonIndex];
        if (chatTitle) chatTitle.textContent = slide.title;
        if (chatTag) chatTag.textContent = slide.tag;
        slide.msgs.forEach(([icon, name, text], i) => {
          const p = messages.children[i];
          p.querySelector('use').setAttribute('href', '#' + icon);
          p.querySelector('b').textContent = name;
          p.querySelector('.msg__text > span').textContent = text;
          if (!motion.matches) {
            p.animate([
              { opacity: 0, transform: 'translateY(8px)' },
              { opacity: 1, transform: 'none' },
            ], { duration: 280, delay: i * 120, fill: 'backwards' });
          }
        });
      });
    });
  }

  // 标题里的 <br> 换成行遮罩：每行各自从自己的遮罩里推上来，
  // 滚走再滑回来还会重演；没有 JS 时这里不拆，标题按整块显示。
  document.querySelectorAll('.reveal h2, .band blockquote p').forEach((el) => {
    if (!/<br\s*\/?>/i.test(el.innerHTML)) return;
    el.innerHTML = el.innerHTML
      .split(/<br\s*\/?>/i)
      .map((line, i) => `<span class="ln"><span class="ln__i" style="--i:${i}">${line.trim()}</span></span>`)
      .join('');
  });

  // Bento 卡片描边聚光灯：只给鼠标等精确指针，单帧只写两个 CSS 变量。
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let queued = 0;
    let card = null;
    let mx = 0;
    let my = 0;
    document.addEventListener('pointermove', (event) => {
      if (motion.matches) return;
      const next = event.target.closest?.('[data-spot]');
      if (!next) return;
      const box = next.getBoundingClientRect();
      card = next;
      mx = event.clientX - box.left;
      my = event.clientY - box.top;
      if (queued) return;
      queued = requestAnimationFrame(() => {
        queued = 0;
        card.style.setProperty('--mx', `${mx}px`);
        card.style.setProperty('--my', `${my}px`);
      });
    }, { passive: true });
  }
})();