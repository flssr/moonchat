/* 夜空只在暗色主题出现：稀疏星点、缓慢明灭与偶尔一颗流星；白天只留月亮。 */
(() => {
  const stage = document.querySelector('.hero-wrap');
  const canvas = document.querySelector('.sky');
  if (!stage || !canvas) return;

  const ctx = canvas.getContext('2d');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const isNight = () => document.documentElement.dataset.theme === 'dark';

  // 这是锦上添花的一层：拿不到观察器就整层跳过，月亮仍在。
  if (!('IntersectionObserver' in window) || !('MutationObserver' in window)) return;

  const onReducedChange = (handler) => {
    if (typeof reduceMotion.addEventListener === 'function') reduceMotion.addEventListener('change', handler);
    else if (typeof reduceMotion.addListener === 'function') reduceMotion.addListener(handler);
  };

  let width = 0;
  let height = 0;
  let stars = [];
  const meteors = [];
  const MAX_METEORS = 3;
  let nextMeteorAt = 0;
  let frame = 0;
  let last = 0;
  let visible = true;

  const rand = (min, max) => min + Math.random() * (max - min);

  const ink = alpha => `rgba(205,225,255,${alpha})`;

  function buildStars() {
    const count = Math.max(14, Math.round((width * height) / 2800));
    stars = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: rand(0.35, 1.2),
      phase: rand(0, Math.PI * 2),
      speed: rand(0.25, 0.9),
      drift: rand(-0.5, 0.5),
    }));
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = stage.clientWidth;
    height = stage.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildStars();
  }

  function spawnMeteor(now) {
    const angle = rand(0.3, 0.46); // 与水平线的夹角：往下、往左
    const speed = rand(360, 550);
    const vx = -Math.cos(angle) * speed;
    const vy = Math.sin(angle) * speed;
    const x = rand(width * 0.55, width * 1.05);
    const y = rand(0, height * 0.1);
    // 只在上方那片空天里划完，不落到标题上。
    const maxLife = ((height * 0.3 - y) / vy) * 1000;
    if (maxLife < 120) {
      nextMeteorAt = now + 3000;
      return;
    }
    meteors.push({
      x,
      y,
      vx,
      vy,
      length: rand(130, 250),
      age: 0,
      life: Math.min(rand(950, 1450), maxLife),
      alpha: rand(0.8, 1),
    });
    nextMeteorAt = now + rand(1800, 3600);
  }

  function drawMeteor(meteor) {
    const len = Math.hypot(meteor.vx, meteor.vy) || 1;
    const tailX = meteor.x - (meteor.vx / len) * meteor.length;
    const tailY = meteor.y - (meteor.vy / len) * meteor.length;
    const fade = Math.sin(Math.PI * (meteor.age / meteor.life));
    const alpha = meteor.alpha * fade;

    const gradient = ctx.createLinearGradient(tailX, tailY, meteor.x, meteor.y);
    gradient.addColorStop(0, ink(0));
    gradient.addColorStop(0.8, `rgba(139,135,255,${alpha * .78})`);
    gradient.addColorStop(1, ink(alpha));

    ctx.save();
    ctx.shadowColor = '#87bcff';
    ctx.shadowBlur = 7;
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(meteor.x, meteor.y);
    ctx.stroke();

    ctx.fillStyle = ink(Math.min(alpha * 1.25, 1));
    ctx.beginPath();
    ctx.arc(meteor.x, meteor.y, 1.75, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function loop(now) {
    frame = 0;
    if (document.hidden || !visible) return;
    if (!isNight()) {
      ctx.clearRect(0, 0, width, height);
      return;
    }

    if (now - last < 30 && !reduceMotion.matches) {
      frame = requestAnimationFrame(loop);
      return;
    }
    const dt = Math.min(now - last, 50);
    last = now;
    const still = reduceMotion.matches;
    const parallax = Math.min(window.scrollY || 0, height) * 0.04;

    ctx.clearRect(0, 0, width, height);

    for (const star of stars) {
      const twinkle = 0.45 + 0.29 * Math.sin((now / 1000) * star.speed + star.phase);
      ctx.fillStyle = ink(still ? 0.5 : twinkle);
      ctx.beginPath();
      ctx.arc(star.x, star.y - parallax, star.r, 0, Math.PI * 2);
      ctx.fill();

      if (!still) {
        star.x += (star.drift * dt) / 1000;
        if (star.x < -2) star.x = width + 2;
        if (star.x > width + 2) star.x = -2;
      }
    }

    if (!still) {
      if (meteors.length >= MAX_METEORS) nextMeteorAt = now + rand(1500, 3000);
      else if (now > nextMeteorAt) spawnMeteor(now);
      for (let i = meteors.length - 1; i >= 0; i--) {
        const meteor = meteors[i];
        meteor.age += dt;
        if (meteor.age >= meteor.life) {
          meteors.splice(i, 1);
          continue;
        }
        meteor.x += (meteor.vx * dt) / 1000;
        meteor.y += (meteor.vy * dt) / 1000;
        drawMeteor(meteor);
      }
      frame = requestAnimationFrame(loop);
    }
  }

  function start() {
    if (frame) return;
    if (!isNight() || document.hidden || !visible) return;
    last = performance.now();
    if (!meteors.length && performance.now() > nextMeteorAt) nextMeteorAt = last + rand(300, 750);
    frame = requestAnimationFrame(loop);
  }

  function stop() {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) start();
    else stop();
  }, { threshold: 0 }).observe(stage);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      stop();
      resize();
      start();
    }, 120);
  });

  new MutationObserver(() => {
    if (isNight()) {
      resize();
      start();
    } else {
      stop();
      ctx.clearRect(0, 0, width, height);
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  onReducedChange(() => {
    stop();
    meteors.length = 0;
    start();
  });

  resize();
  start();
})();
