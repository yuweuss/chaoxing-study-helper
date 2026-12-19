// ==UserScript==
// @name         超星学习通学习助手（自动下一节 / 弹题提醒 / 进度面板 / 防切屏暂停）
// @namespace    cx-study-helper
// @version      1.9.2
// @description  任务点完成后自动进入下一节（支持后台标签页无缝跳课续播、闯关模式自动刷新解锁、先刷视频跳过测验）；视频自动开播、播完未绿重头补刷；阻止切屏/失焦自动暂停；挂机验证码/冻结弹窗/弹题多维循环提醒；真昼主题可拖拽贴边悬浮球与进度明细面板。
// @author       Mr.Rong
// @match        *://*.chaoxing.com/*
// @match        *://*.edu.cn/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_notification
// @license      MIT
// @homepageURL  https://github.com/yuweuss/chaoxing-study-helper
// @supportURL   https://github.com/yuweuss/chaoxing-study-helper/issues
// @downloadURL  https://update.greasyfork.org/scripts/609874/%E8%B6%85%E6%98%9F%E5%AD%A6%E4%B9%A0%E9%80%9A%E5%AD%A6%E4%B9%A0%E5%8A%A9%E6%89%8B%EF%BC%88%E8%87%AA%E5%8A%A8%E4%B8%8B%E4%B8%80%E8%8A%82%20%20%E5%BC%B9%E9%A2%98%E6%8F%90%E9%86%92%20%20%E8%BF%9B%E5%BA%A6%E9%9D%A2%E6%9D%BF%20%20%E9%98%B2%E5%88%87%E5%B1%8F%E6%9A%82%E5%81%9C%EF%BC%89.user.js
// @updateURL    https://update.greasyfork.org/scripts/609874/%E8%B6%85%E6%98%9F%E5%AD%A6%E4%B9%A0%E9%80%9A%E5%AD%A6%E4%B9%A0%E5%8A%A9%E6%89%8B%EF%BC%88%E8%87%AA%E5%8A%A8%E4%B8%8B%E4%B8%80%E8%8A%82%20%20%E5%BC%B9%E9%A2%98%E6%8F%90%E9%86%92%20%20%E8%BF%9B%E5%BA%A6%E9%9D%A2%E6%9D%BF%20%20%E9%98%B2%E5%88%87%E5%B1%8F%E6%9A%82%E5%81%9C%EF%BC%89.meta.js
// ==/UserScript==

(function () {
  'use strict';

  const TAG = '__cxh__';
  const path = location.pathname;
  const uw = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const isPreventPauseOn = () => GM_getValue('preventPause', true);
  const isMuteVideoOn = () => GM_getValue('muteVideo', true);
  // 最小化增强：视频以 1% 音量真实出声，让浏览器把页面当作“正在播放音频”，最小化/后台时不暂停视频、不限流
  const isBoostOn = () => GM_getValue('minimizeBoost', false);
  // 无论默认静音还是最小化增强，初始化与跨章起播阶段均先以静音启动以 100% 绕过无手势拦截，开播后再由 tryBoostUnmute 平滑切至 1% 有声
  const shouldStartMuted = () => isMuteVideoOn() || isBoostOn();

  // ---------------- 通用工具 ----------------
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const send = (target, type, data) => {
    try { target.postMessage(Object.assign({ [TAG]: type }, data || {}), '*'); } catch (e) { /* ignore */ }
  };
  function isVisIn(el, win) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    const s = (win || window).getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0.02;
  }
  const isVisible = (el) => isVisIn(el, window);

  function onReady(fn) {
    if (document.readyState !== 'loading' && document.body) fn();
    else window.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  // Web Worker 防后台限流心跳定时器：避免静音后台标签页 setInterval 被浏览器压制到 60s/次导致无法自动跳课
  // 双保险：Worker 心跳 + 普通 setInterval 同时运行并去重。
  // v1.9.0 只用 Worker，若页面 CSP 禁止 blob Worker，构造不会抛错但永远不触发，导致播放器循环完全停止（卡住的主因之一）
  function startLoop(fn, ms) {
    let last = 0;
    const run = () => {
      const now = Date.now();
      if (now - last < ms * 0.8) return;
      last = now;
      try { fn(); } catch (e) { /* ignore */ }
    };
    const id = setInterval(run, ms);
    let worker = null;
    let url = '';
    try {
      const blob = new Blob([`setInterval(function(){postMessage(1);},${ms});`], { type: 'text/javascript' });
      url = URL.createObjectURL(blob);
      worker = new Worker(url);
      worker.onmessage = run;
      worker.onerror = () => { try { worker.terminate(); } catch (e) { /* ignore */ } };
    } catch (e) { worker = null; }
    return () => {
      clearInterval(id);
      try { if (worker) worker.terminate(); if (url) URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
    };
  }

  function grantAutoplay(frame) {
    if (!frame) return;
    try {
      const cur = frame.getAttribute('allow') || '';
      if (!/autoplay/i.test(cur)) {
        frame.setAttribute('allow', (cur ? cur + '; ' : '') + 'autoplay; fullscreen; encrypted-media');
      }
    } catch (e) { /* ignore */ }
  }

  // ---------------- 全场景验证码 / 长时间挂机冻结弹窗只读检测（仅提醒用户返回填写，绝不触碰或绕过验证码） ----------------
  function findCaptcha(doc, win) {
    doc = doc || document;
    win = win || window;
    try {
      if (/\/edit\/validate|\/kaptcha-img\/|\/verifyCode\//i.test(win.location.pathname || '')) {
        return '页面进入验证码校验，请手动完成';
      }
    } catch (e) { /* ignore */ }
    const visBig = (sel) => [...doc.querySelectorAll(sel)].find((el) => {
      if (!isVisIn(el, win)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 16 && r.height >= 12;
    });
    if (visBig('#chapterVerificationCode, #chapterVerificationCodeTip, #validate, .vjs-captcha, .ans-video-captcha, .cx_captcha')) {
      return '学习通弹出验证码';
    }
    if (visBig('img#imgVerCode, img[name="chapterNumVerCode"], img[src*="kaptcha" i], img[src*="verifyCode" i], img[src*="vercode" i], img[src*="captcha" i]')) {
      return '学习通弹出图片验证码';
    }
    if (visBig('.yidun_popup, .yidun_modal, .geetest_panel, .geetest_wind, .geetest_holder, #tcaptcha_transform_dy, .nc-container')) {
      return '学习通弹出滑块/行为验证码';
    }
    const freeze = doc.querySelector('#freezePage2[isShow="true"], #freezePage[isShow="true"]')
      || visBig('#freezePage2, #freezePage');
    if (freeze) {
      const infoTxt = txt(doc.getElementById('freezePageInfo'));
      return infoTxt ? `挂机检测暂停（${infoTxt.slice(0, 22)}）` : '挂机时间过长已暂停，请返回点击继续';
    }
    const customMask = visBig('.customMaskDiv, .customMaskDiv2');
    if (customMask) {
      const pf = customMask.querySelector('iframe');
      const psrc = pf ? (pf.getAttribute('src') || '').trim() : '';
      if (!pf || (psrc && psrc !== 'about:blank')) return '学习通弹出安全验证窗口';
    }
    const genericCap = visBig('[id*="captcha" i], [class*="captcha" i], [id*="vercode" i], [class*="vercode" i]');
    if (genericCap && (!genericCap.closest || !genericCap.closest('#cxh-panel, #cxh-ball, #cxh-toast'))) {
      return '检测到验证码弹窗';
    }
    const pop = visBig('#workpop, #hintPop, .courseAlert');
    if (pop && /验证码|安全验证|行为验证|拖动滑块|点击验证|异常学习/.test(txt(pop))) {
      return '学习通弹出安全验证提示';
    }
    return '';
  }

  // ---------------- 清理其他旧脚本遗留的无用悬浮按钮（含旁边的橙色铃铛图标） ----------------
  function markLegacy(el, enabled) {
    el.dataset.cxhLegacy = '1';
    el.style.display = enabled ? 'none' : '';
  }
  function cleanLegacyButtons(enabled) {
    const isOurUI = (el) => !el || el.id === 'cxh-panel' || el.id === 'cxh-ball' || el.id === 'cxh-toast'
      || (el.closest && el.closest('#cxh-panel, #cxh-ball, #cxh-toast'));

    document.querySelectorAll('button, div, span, a').forEach((el) => {
      if (isOurUI(el)) return;
      const t = (el.textContent || '').replace(/\s+/g, '');
      if (t === '自动切换下集' || t === '阻止暂停播放') {
        let wrap = el;
        while (wrap.parentElement && wrap.parentElement !== document.body) {
          const s = getComputedStyle(wrap.parentElement);
          if (s.position === 'fixed' && wrap.parentElement.offsetWidth < 360 && wrap.parentElement.offsetHeight < 220) {
            wrap = wrap.parentElement;
            break;
          }
          if ((wrap.parentElement.textContent || '').replace(/\s+/g, '').length > 30) break;
          wrap = wrap.parentElement;
        }
        markLegacy(wrap, enabled);
        // 同时检查紧邻注入的无文字悬浮小图标（如旁边的橙色小铃铛按钮）
        let sib = wrap.previousElementSibling;
        for (let i = 0; i < 3 && sib; i++, sib = sib.previousElementSibling) {
          if (!isOurUI(sib) && getComputedStyle(sib).position === 'fixed' && sib.offsetWidth <= 80 && (sib.textContent || '').trim().length <= 2) {
            markLegacy(sib, enabled);
          }
        }
        sib = wrap.nextElementSibling;
        for (let i = 0; i < 3 && sib; i++, sib = sib.nextElementSibling) {
          if (!isOurUI(sib) && getComputedStyle(sib).position === 'fixed' && sib.offsetWidth <= 80 && (sib.textContent || '').trim().length <= 2) {
            markLegacy(sib, enabled);
          }
        }
      }
    });
    // 兜底识别左下角独立挂载的橙色渐变铃铛悬浮块
    document.querySelectorAll('body > div, body > button, body > span').forEach((el) => {
      if (isOurUI(el) || el.dataset.cxhLegacy === '1') return;
      const s = getComputedStyle(el);
      if (s.position !== 'fixed') return;
      const r = el.getBoundingClientRect();
      if (r.width >= 24 && r.width <= 64 && r.height >= 24 && r.height <= 64
        && r.left < 240 && (innerHeight - r.bottom) < 180
        && (el.textContent || '').trim() === '' && el.querySelector('svg')
        && /gradient/i.test(s.backgroundImage || '')) {
        markLegacy(el, enabled);
      }
    });
    if (!enabled) {
      document.querySelectorAll('[data-cxh-legacy="1"]').forEach((el) => { el.style.display = ''; });
    }
  }

  // 全局快捷键 Alt + H：即使焦点在视频或章节内容 iframe 内也能随时隐藏/呼出主面板
  window.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'h' || e.key === 'H')) {
      e.preventDefault();
      if (window.top === window) window.dispatchEvent(new CustomEvent('__cxh_toggle_hide__'));
      else send(window.top, 'toggle-hide');
    }
  });

  // ---------------- 阻止切屏 / 窗口失焦自动暂停（document-start 抢先注入，仅限学习与音视频页，不作用于考试页） ----------------
  function installAntiPause() {
    const blockEvent = (e) => {
      if (!isPreventPauseOn()) return;
      if ((e.type === 'mouseout' || e.type === 'mouseleave') && (e.relatedTarget != null || e.toElement != null)) {
        return; // 页面内部元素移动不拦截，仅拦截鼠标移出窗口
      }
      // v1.9.2：blur 在捕获阶段也会经过 window，旧版把输入框/按钮等元素自身的 blur 也一并吞掉，这里只拦截窗口级失焦
      if (e.type === 'blur' && e.target && e.target !== window && e.target !== uw && e.target !== document && e.target !== (uw && uw.document)) {
        return;
      }
      e.stopImmediatePropagation();
      e.stopPropagation();
    };
    [window, uw].forEach((w) => {
      if (!w || w.__cxhAntiPause) return;
      try { w.__cxhAntiPause = true; } catch (e) { /* ignore */ }
      ['blur', 'visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'freeze', 'mouseout', 'mouseleave'].forEach((evName) => {
        try { w.addEventListener(evName, blockEvent, true); } catch (e) { /* ignore */ }
        try { w.document.addEventListener(evName, blockEvent, true); } catch (e) { /* ignore */ }
      });
      try {
        const docProto = Object.getPrototypeOf(w.document) || Document.prototype;
        const origHidden = Object.getOwnPropertyDescriptor(docProto, 'hidden');
        const origWebkitHidden = Object.getOwnPropertyDescriptor(docProto, 'webkitHidden');
        const origState = Object.getOwnPropertyDescriptor(docProto, 'visibilityState');
        const origWebkitState = Object.getOwnPropertyDescriptor(docProto, 'webkitVisibilityState');
        Object.defineProperty(w.document, 'hidden', {
          configurable: true,
          get: () => (isPreventPauseOn() ? false : (origHidden && origHidden.get ? origHidden.get.call(w.document) : false)),
        });
        Object.defineProperty(w.document, 'webkitHidden', {
          configurable: true,
          get: () => (isPreventPauseOn() ? false : (origWebkitHidden && origWebkitHidden.get ? origWebkitHidden.get.call(w.document) : false)),
        });
        Object.defineProperty(w.document, 'visibilityState', {
          configurable: true,
          get: () => (isPreventPauseOn() ? 'visible' : (origState && origState.get ? origState.get.call(w.document) : 'visible')),
        });
        Object.defineProperty(w.document, 'webkitVisibilityState', {
          configurable: true,
          get: () => (isPreventPauseOn() ? 'visible' : (origWebkitState && origWebkitState.get ? origWebkitState.get.call(w.document) : 'visible')),
        });
        const origFocus = w.document.hasFocus ? w.document.hasFocus.bind(w.document) : () => true;
        w.document.hasFocus = () => (isPreventPauseOn() ? true : origFocus());
      } catch (e) { /* ignore */ }
    });
  }

  let currentVjsPlayer = null;
  let vjsInitialized = false;

  // ======================= v1.9.2 黑屏卡死根因修复 =======================
  // 学习通自带的 /ananas/video-js-7.2.2/video.min.js 在初始化末尾新增了多重反篡改保护：
  //   1) window.videojs = factory();
  //   2) Object.defineProperty(window, 'videojs', { configurable: false, writable: false });
  //   3) Object.freeze(window.videojs);
  //   4) Component.components_.Player 只读锁死，且 hooks('beforesetup'/'setup') 内部硬编码了 return; 使其静默失效。
  // v1.9.1 在 document-start 用 get/set 访问器劫持 window.videojs，会导致上面第 2 步 defineProperty 将访问器属性
  // 直接转成「value 为 undefined 的只读数据属性」，后续 videojs.registerPlugin 与播放器创建全部报错崩溃，视频区永久黑屏。
  // v1.9.2 绝不触碰 window.videojs 本体，改为在脚本加载后包装未冻结的 Player.prototype.studyControl 与 Player.prototype.ready。
  const pageFn = (fn) => {
    try { return typeof exportFunction === 'function' ? exportFunction(fn, uw) : fn; } catch (e) { return fn; }
  };

  function onPlayerSetup(player) {
    if (!player || typeof player !== 'object' || player.__cxhSetup) return;
    try { player.__cxhSetup = true; } catch (e) { /* ignore */ }
    currentVjsPlayer = player;
    vjsInitialized = true;
    try {
      if (isPreventPauseOn()) {
        try { uw.dispatchEvent(new Event('focus')); } catch (e) { /* ignore */ }
      }
      if (shouldStartMuted()) {
        if (typeof player.muted === 'function') player.muted(true);
      }
      const fireReady = () => window.dispatchEvent(new CustomEvent('__cxh_vjs_ready__'));
      // 不在 loadstart 抢播（此时清晰度切换插件还在切换 src），等 loadeddata / canplay 真正可播时再触发
      if (typeof player.on === 'function') {
        player.on('loadedmetadata', pageFn(fireReady));
        player.on('loadeddata', pageFn(fireReady));
        player.on('canplay', pageFn(fireReady));
      }
      setTimeout(fireReady, 220);
    } catch (e) { /* ignore */ }
  }

  function hookPlayerSwitchWindow() {
    try {
      const vjs = uw.videojs;
      if (typeof vjs !== 'function' || typeof vjs.getComponent !== 'function') return false;
      const Player = vjs.getComponent('Player');
      const proto = Player && Player.prototype;
      if (!proto) return false;

      if (typeof proto.ready === 'function' && !proto.ready.__cxhWrapped) {
        const origReady = proto.ready;
        const wrappedReady = pageFn(function () {
          onPlayerSetup(this);
          return origReady.apply(this, arguments);
        });
        try { wrappedReady.__cxhWrapped = true; } catch (e) { /* ignore */ }
        proto.ready = wrappedReady;
      }

      // videojs-ext.min.js 注册 studyControl 后会挂载到 Player.prototype.studyControl，拦截并强制开启允许切屏
      if (typeof proto.studyControl === 'function' && !proto.studyControl.__cxhWrapped) {
        const origSC = proto.studyControl;
        const wrappedSC = pageFn(function (opts) {
          try {
            if (isPreventPauseOn()) {
              if (opts && typeof opts === 'object') {
                opts.enableSwitchWindow = 1;
              } else {
                const patched = new uw.Object();
                patched.enableSwitchWindow = 1;
                onPlayerSetup(this);
                return origSC.call(this, patched);
              }
            }
          } catch (e) { /* ignore */ }
          onPlayerSetup(this);
          return origSC.apply(this, arguments);
        });
        try { wrappedSC.__cxhWrapped = true; } catch (e) { /* ignore */ }
        proto.studyControl = wrappedSC;
      }

      // 兜底：若钩子挂上之前播放器实例已存在，只读登记（绝不无参调用 videojs(el) 创建空实例）
      if (!currentVjsPlayer) {
        const map = (typeof vjs.getPlayers === 'function' ? vjs.getPlayers() : null) || vjs.players;
        if (map) Object.keys(map).map((k) => map[k]).filter(Boolean).forEach(onPlayerSetup);
      }
      return !!(proto.ready && proto.ready.__cxhWrapped && proto.studyControl && proto.studyControl.__cxhWrapped);
    } catch (e) { return false; }
  }

  // video.min.js 与 videojs-ext.min.js 在 <head> 依次同步加载，播放器等 /ananas/status AJAX 返回后才实例化，短轮询确保抢先挂好两个原型钩子
  function waitAndHookVideoJs() {
    if (hookPlayerSwitchWindow()) return;
    const t0 = Date.now();
    const id = setInterval(() => {
      if (hookPlayerSwitchWindow() || Date.now() - t0 > 60000) clearInterval(id);
    }, 25);
  }

  // ---------------- 路由：document-start 抢先安装防切屏与播放器钩子，DOM 就绪后挂载业务逻辑 ----------------
  onReady(() => {
    cleanLegacyButtons(true);
    setInterval(() => cleanLegacyButtons(true), 2500);
  });

  if (/\/ananas\/modules\/(video|audio)\//.test(path)) {
    installAntiPause();
    waitAndHookVideoJs();
    onReady(() => { hookPlayerSwitchWindow(); watchVideoQuiz(); });   // 视频/音频播放器 iframe：防切屏暂停 + 弹题/验证码检测 + 后台自动开播
  } else if (/\/knowledge\/cards/.test(path)) {
    installAntiPause();
    onReady(reportJobs);       // 章节内容 iframe（#iframe）：上报任务点与验证码状态
  } else if (/\/mycourse\/studentstudy/.test(path) && window.top === window) {
    installAntiPause();
    onReady(mainPage);         // 学习主页面：面板 + 后台保活 + 自动下一节 + 提醒
  }

  // =====================================================================
  // 1. 视频 iframe：检测弹题/验证码 + 防失焦暂停 + 后台自动开播 & 播完未绿重头补刷
  // =====================================================================
  function watchVideoQuiz() {
    let active = false;
    let captchaActive = false;
    let parentBlocked = false;
    let lastUserInteract = 0;
    let manualPause = false;
    let jobDone = null;      // 由父级 /knowledge/cards 实时同步：当前视频任务点是否已变绿
    let shouldPlay = false;  // 由父级同步：当前页是否轮到本视频播放（防止同页多视频同时抢播）
    let autoReplay = true;
    let muteVideo = isMuteVideoOn();
    let endedSince = 0;      // 播放到结尾但任务点仍未变绿的起始时间
    let lastPlayTry = 0;     // 节流自动点击播放，避免缓冲中重复触发
    let replayCount = 0;
    let boost = isBoostOn();
    let boostCooldown = 0;   // 有声播放被浏览器拒绝后，暂停尝试有声的截止时间
    let lastBoostTry = 0;
    let lastProgressPos = -1;
    let lastProgressAt = Date.now();
    let softKicked = false;
    const reloadStorageKey = '__cxh_vreload__:' + (location.search || location.pathname);

    const bootAt = Date.now();
    const applyMutePref = (media, p, forStart) => {
      if (!forStart && boost && Date.now() > boostCooldown) {
        // 最小化增强：播放中保持 1% 音量，取消静音由 tryBoostUnmute 在确认开播后完成
        try { if (p && typeof p.volume === 'function') p.volume(0.01); } catch (e) { /* ignore */ }
        try { if (media) media.volume = 0.01; } catch (e) { /* ignore */ }
        return;
      }
      if (!muteVideo && !boost) return;
      try { if (p && typeof p.muted === 'function') p.muted(true); } catch (e) { /* ignore */ }
      try { if (p && typeof p.volume === 'function') p.volume(0); } catch (e) { /* ignore */ }
      try {
        if (media) {
          media.defaultMuted = true;
          media.muted = true;
          media.volume = 0;
          media.setAttribute('muted', 'muted');
        }
      } catch (e) { /* ignore */ }
    };

    window.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || typeof d !== 'object' || d[TAG] !== 'job-state') return;
      const wasBlocked = parentBlocked;
      jobDone = !!d.done;
      shouldPlay = !!d.shouldPlay;
      autoReplay = d.autoReplay !== false;
      parentBlocked = !!d.blocked;
      if (wasBlocked && !parentBlocked) {
        manualPause = false; // 顶层验证码填写完毕后立即允许自动续播
      }
      if (typeof d.boost === 'boolean' && d.boost !== boost) {
        boost = d.boost;
        boostCooldown = 0;
        applyMutePref(getMedia(), getVjsPlayer());
      }
      if (typeof d.muteVideo === 'boolean') {
        muteVideo = d.muteVideo;
        if (muteVideo && !boost) applyMutePref(getMedia(), getVjsPlayer());
      }
    });
    // 主动向父级 /knowledge/cards 请求一次当前任务点状态，避免首次轮询等待
    send(window.parent, 'video-ready');

    const findQuiz = () => {
      const q = [...document.querySelectorAll('.ans-videoquiz')].find(isVisible);
      if (q) return q;
      // 兜底：播放器里出现了可见的单选/多选框（排除验证码弹窗），基本就是弹题
      const inp = [...document.querySelectorAll('input[type=radio], input[type=checkbox]')].find((i) => isVisible(i) || isVisible(i.parentElement));
      return inp ? (inp.closest('[class*="quiz"], [class*="Quiz"], form, ul') || inp.parentElement) : null;
    };
    const isPausedByOverlay = () => parentBlocked || !!findQuiz() || !!findCaptcha(document, window);

    const getMedia = () => document.querySelector('#video_html5_api, .video-js video, video, audio');
    // 注意：绝不能在学习通异步初始化前直接调用 uw.videojs(el)，否则会创建空实例破坏播放器配置！只做只读查询
    const getVjsPlayer = () => {
      if (currentVjsPlayer) return currentVjsPlayer;
      try {
        if (uw.videojs) {
          const map = (typeof uw.videojs.getPlayers === 'function' ? uw.videojs.getPlayers() : null) || uw.videojs.players;
          if (map) {
            const list = Object.values(map).filter(Boolean);
            if (list.length) return list[0];
          }
        }
      } catch (e) { /* ignore */ }
      const vjsRoot = document.querySelector('.video-js');
      if (vjsRoot && vjsRoot.player) return vjsRoot.player;
      return null;
    };

    // 判断播放器是否已完成异步初始化（防止在 /ananas/status 返回前对空 <video> 误调 play）
    // v1.9.2：旧版只要 DOM 里有 .video-js 就认为就绪，会对尚未挂源的空 <video> 提前调 play()，
    // 易与清晰度插件切换 src 冲突触发 AbortError 或陷入假播放。现在必须确认媒体源已挂载。
    const hasSrc = (m) => !!(m && (m.currentSrc || m.getAttribute('src') || m.srcObject));
    const isPlayerReady = (media, p) => {
      if (p && typeof p.currentSrc === 'function') {
        try { if (p.currentSrc() || (typeof p.src === 'function' && p.src())) return true; } catch (e) { /* ignore */ }
      }
      return hasSrc(media);
    };

    function clickPlayBtn(btn) {
      if (!btn) return;
      try {
        btn.click(); // v1.9.2：不再派发合成 mousedown，避免被误判为「用户手动暂停」
      } catch (e) { /* ignore */ }
    }

    function safePlay(media, fromStart) {
      if (isPausedByOverlay()) return;
      const p = getVjsPlayer();
      if (!isPlayerReady(media, p)) return;
      const bigBtn = document.querySelector('.vjs-big-play-button');
      if (!media && !p) return;
      lastPlayTry = Date.now();
      // 注意：v1.9.0 在此对 readyState=0 的视频调用 media.load()。学习通视频走 MSE/HLS（blob: 地址），
      // load() 会把播放器的 MediaSource 直接拆掉，造成视频区域永久黑屏卡住——这是本次卡死的主因，已删除。

      const muteAndForcePlay = () => {
        if (isPausedByOverlay()) return;
        const m = getMedia() || media;
        const pl = getVjsPlayer() || p;
        const btn = document.querySelector('.vjs-big-play-button');
        try { if (pl && typeof pl.muted === 'function') pl.muted(true); } catch (e) { /* ignore */ }
        try { if (pl && typeof pl.volume === 'function') pl.volume(0); } catch (e) { /* ignore */ }
        try {
          if (m) {
            m.muted = true;
            m.setAttribute('muted', 'muted');
          }
        } catch (e) { /* ignore */ }
        try { if (pl && typeof pl.play === 'function') pl.play(); } catch (e) { /* ignore */ }
        try {
          if (m && m.paused && hasSrc(m)) {
            const pr = m.play();
            if (pr && typeof pr.catch === 'function') pr.catch(() => { if (m.paused && btn) clickPlayBtn(btn); });
          }
        } catch (e) { /* ignore */ }
        setTimeout(() => {
          const m2 = getMedia();
          const b2 = document.querySelector('.vjs-big-play-button');
          if ((!m2 || m2.paused) && b2 && isVisible(b2) && !manualPause && !isPausedByOverlay()) clickPlayBtn(b2);
        }, 200);
      };

      try {
        // 起播前统一按静音启动（包括最小化增强模式），100% 绕过跨章/重播无手势拦截，随后由 tryBoostUnmute 平滑切至 1% 音量
        applyMutePref(media, p, true);
        if (fromStart) {
          if (p && typeof p.currentTime === 'function') {
            try { p.currentTime(0); } catch (e) { /* ignore */ }
          } else if (media) {
            try { media.currentTime = 0; } catch (e) { /* ignore */ }
          }
        }
        // 1) 优先尝试原音量启动（Video.js 5 的 p.play() 返回 player 对象而非 Promise，因此同步捕获原生 media.play() Promise）
        let handledCatch = false;
        if (p && typeof p.play === 'function') {
          const r = p.play();
          if (r && typeof r.catch === 'function') {
            handledCatch = true;
            r.catch(muteAndForcePlay);
          }
        } else if (bigBtn && isVisible(bigBtn)) {
          clickPlayBtn(bigBtn);
        }
        const mNow = getMedia() || media;
        if (!handledCatch && mNow && mNow.paused && (mNow.currentSrc || mNow.getAttribute('src'))) {
          const pr = mNow.play();
          if (pr && typeof pr.catch === 'function') pr.catch(muteAndForcePlay);
        }
        // 2) 380ms 后校验是否真的已在播放；若因浏览器无手势禁止有声自动播放而仍处于 paused，立即静音并强制开播！
        setTimeout(() => {
          const m = getMedia();
          if ((!m || m.paused) && !manualPause && !isPausedByOverlay()) {
            muteAndForcePlay();
          }
        }, 380);
      } catch (e) {
        muteAndForcePlay();
      }
    }

    // 最小化增强：视频已在静音播放时，尝试切到 1% 音量有声；若浏览器因此暂停则恢复静音并冷却 60 秒
    function tryBoostUnmute(media, p) {
      if (!boost || !media || media.paused || !media.muted) return;
      if (Date.now() < boostCooldown || Date.now() - lastBoostTry < 900) return;
      lastBoostTry = Date.now();
      try { if (p && typeof p.volume === 'function') p.volume(0.01); } catch (e) { /* ignore */ }
      try { media.volume = 0.01; } catch (e) { /* ignore */ }
      try { if (p && typeof p.muted === 'function') p.muted(false); } catch (e) { /* ignore */ }
      try {
        media.muted = false;
        media.defaultMuted = false;
        media.removeAttribute('muted');
        media.volume = 0.01;
      } catch (e) { /* ignore */ }
      setTimeout(() => {
        if (media.paused && !media.ended && !isPausedByOverlay()) {
          boostCooldown = Date.now() + 60000;
          try { if (p && typeof p.muted === 'function') p.muted(true); } catch (e) { /* ignore */ }
          try { media.muted = true; } catch (e) { /* ignore */ }
          safePlay(media, false);
        }
      }, 700);
    }

    // Video.js 异步初始化/挂源完成时自动开播（180ms 去抖，让清晰度与续播进度插件先执行完）
    let readyPlayTimer = 0;
    window.addEventListener('__cxh_vjs_ready__', () => {
      clearTimeout(readyPlayTimer);
      readyPlayTimer = setTimeout(() => {
        if (autoReplay && jobDone !== true && (shouldPlay || jobDone === null) && !manualPause && !isPausedByOverlay()) {
          const m = getMedia();
          if ((!m || m.paused) && Date.now() - lastPlayTry >= 350) safePlay(m, false);
        }
      }, 180);
    });

    // 仅在视频「正在播放中」且非点击弹题区域时记录用户操作，用以准确识别「用户主动点暂停」
    const markUserPauseIntent = (e) => {
      if (!e.isTrusted) return; // 脚本自身派发的点击不算用户操作
      if (e.target && e.target.closest && e.target.closest('.ans-videoquiz, [class*="captcha" i], [id*="captcha" i]')) return;
      const m = getMedia();
      if (m && !m.paused) lastUserInteract = Date.now();
    };
    window.addEventListener('mousedown', markUserPauseIntent, true);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' || e.key === ' ') markUserPauseIntent(e);
    }, true);
    document.addEventListener('play', (e) => {
      if (e.target && (e.target.tagName === 'VIDEO' || e.target.tagName === 'AUDIO')) {
        manualPause = false;
        endedSince = 0;
        if (boost && Date.now() > boostCooldown) {
          setTimeout(() => tryBoostUnmute(getMedia(), getVjsPlayer()), 260);
        }
      }
    }, true);
    document.addEventListener('ended', (e) => {
      if (e.target && (e.target.tagName === 'VIDEO' || e.target.tagName === 'AUDIO')) {
        manualPause = false;
        if (!endedSince) endedSince = Date.now();
      }
    }, true);
    document.addEventListener('pause', (e) => {
      const media = e.target;
      if (!media || (media.tagName !== 'VIDEO' && media.tagName !== 'AUDIO')) return;
      const atEnd = media.ended || (media.duration > 0 && media.currentTime >= media.duration - 0.8);
      if (atEnd) {
        manualPause = false;
        if (!endedSince) endedSince = Date.now();
        return;
      }
      if (Date.now() - lastUserInteract < 700) {
        manualPause = true;
        return;
      }
      if (!isPreventPauseOn() || manualPause || isPausedByOverlay()) return;
      // 延迟 250ms 确认不是因为弹题或验证码而暂停，再自动恢复播放
      setTimeout(() => {
        if (isPreventPauseOn() && !manualPause && !media.ended && media.paused && !isPausedByOverlay()) {
          safePlay(media, false);
        }
      }, 250);
    }, true);

    startLoop(() => {
      hookPlayerSwitchWindow();
      send(window.parent, 'video-alive');

      // 0) 播放器内嵌验证码只读检测（发现验证码立即通知顶层提醒用户，不强行抢播）
      const cap = findCaptcha(document, window);
      if (cap) {
        send(window.top, captchaActive ? 'captcha-ping' : 'captcha', { title: cap });
        captchaActive = true;
        return;
      }
      if (captchaActive) {
        captchaActive = false;
        manualPause = false;
        send(window.top, 'captcha-done');
      }
      if (parentBlocked) return;

      // 1) 弹题检测心跳
      const q = findQuiz();
      if (q) {
        const t = q.querySelector('.ans-videoquiz-title, [class*="title"]');
        send(window.top, active ? 'quiz-ping' : 'quiz', { title: txt(t || q).slice(0, 80) });
        active = true;
        return; // 弹题期间不自动重播或强行续播
      }
      if (active) {
        active = false;
        manualPause = false;
        send(window.top, 'quiz-done');
      }

      // 2) 自动开播 & 播完未变绿自动重头补刷轮询
      // 若父级消息超过 2s 仍未送达（如后台或跨域子域名延迟），结合同源 frameElement 兜底判断未完成状态
      let effectiveDone = jobDone;
      let effectiveShouldPlay = shouldPlay;
      if (effectiveDone === null && Date.now() - bootAt > 2000) {
        try {
          const fe = window.frameElement;
          effectiveDone = fe ? !!fe.closest('.ans-job-finished') : false;
        } catch (e) {
          effectiveDone = false;
        }
        effectiveShouldPlay = !effectiveDone;
      }
      if (!autoReplay || effectiveDone !== false || !effectiveShouldPlay) {
        endedSince = 0;
        lastProgressAt = Date.now();
        return;
      }
      const media = getMedia();
      const p = getVjsPlayer();
      const trySelfHealReload = (reason) => {
        try {
          const cnt = parseInt(sessionStorage.getItem(reloadStorageKey) || '0', 10) || 0;
          if (cnt >= 2) return;
          sessionStorage.setItem(reloadStorageKey, String(cnt + 1));
        } catch (e) { return; }
        send(window.top, 'video-heal', { reason });
        location.reload();
      };
      if (!isPlayerReady(media, p)) {
        // 超过 35 秒播放器仍未挂载（如 /ananas/status 超时导致黑框），自动重载本视频 iframe 自愈（最多 2 次）
        if (Date.now() - bootAt >= 35000 && !manualPause && !isPausedByOverlay()) {
          trySelfHealReload('播放器初始化超时黑屏');
        }
        return;
      }
      if (!media) return;
      const curPos = Number(media.currentTime) || 0;
      if (media.paused || media.ended || manualPause || Math.abs(curPos - lastProgressPos) >= 0.05) {
        if (Math.abs(curPos - lastProgressPos) >= 0.05 && curPos > 0.5) {
          try { sessionStorage.removeItem(reloadStorageKey); } catch (e) { /* ignore */ }
        }
        if (Math.abs(curPos - lastProgressPos) >= 0.05) softKicked = false;
        lastProgressPos = curPos;
        lastProgressAt = Date.now();
      } else if (Date.now() - lastProgressAt >= 12000 && !softKicked && !isPausedByOverlay()) {
        // v1.9.2：播放态但 12 秒无进度（假播放 / 缓冲挂起），先软恢复一次：暂停后重新起播，不直接重载页面
        softKicked = true;
        try { if (p && typeof p.pause === 'function') p.pause(); else media.pause(); } catch (e) { /* ignore */ }
        manualPause = false;
        setTimeout(() => { if (!isPausedByOverlay()) safePlay(getMedia(), false); }, 600);
      } else if (Date.now() - lastProgressAt >= 45000 && !isPausedByOverlay()) {
        // 处于播放态但进度条卡死超过 45 秒（CDN 断流或解码挂起），自动重载播放器自愈
        lastProgressAt = Date.now();
        trySelfHealReload('视频缓冲卡死超过45秒');
        return;
      }
      const atEnd = media.ended || (media.duration > 0 && media.currentTime >= media.duration - 0.8 && media.paused);
      if (atEnd) {
        if (!endedSince) endedSince = Date.now();
        // 播完后等 4 秒，给学习通正常上报 ended 日志变绿的时间；若 4 秒后仍未变绿，说明累计时长不够，重头补刷
        if (Date.now() - endedSince >= 4000) {
          endedSince = 0;
          manualPause = false;
          replayCount++;
          safePlay(media, true);
          send(window.top, 'replaying', { count: replayCount });
        }
      } else {
        endedSince = 0;
        applyMutePref(media, p);
        const isPaused = media.paused || (p && typeof p.paused === 'function' && p.paused());
        // 刚跳进新章节或验证码/答题结束后处于暂停，自动开播
        if (isPaused && !manualPause && Date.now() - lastPlayTry >= 1800) {
          safePlay(media, false);
        } else if (!isPaused) {
          tryBoostUnmute(media, p);
        }
      }
    }, 1000);
  }

  // =====================================================================
  // 2. 章节内容 iframe：上报本页任务点状态 & 验证码状态
  //    与学习通自己的 checkJob() 判断一致：.ans-job-icon 的父元素带 .ans-job-finished 即完成
  // =====================================================================
  function reportJobs() {
    const loadedAt = Date.now();
    let parentBlocked = false;
    let cardsCaptchaOn = false;
    const TYPES = [
      [/\/video\//, '视频'], [/\/audio\//, '音频'], [/\/work\//, '章节测验'],
      [/\/(ppt|pdf)\//, '文档'], [/\/innerbook\//, '读书'], [/\/live\//, '直播'],
    ];

    // 父页同源兜底：万一浏览器对三层嵌套动态 iframe 未及时注入脚本，由 /knowledge/cards 直接代管开播/重播/弹题/验证码检测
    function fallbackDriveFrame(frame, shouldPlay, autoReplay, muteVideo, blocked) {
      try {
        const fdoc = frame.contentDocument;
        const fwin = frame.contentWindow;
        if (!fdoc || !fwin) return;
        const fCap = findCaptcha(fdoc, fwin);
        if (fCap) {
          send(window.top, frame.__cxhCapOn ? 'captcha-ping' : 'captcha', { title: fCap });
          frame.__cxhCapOn = true;
          return;
        }
        if (frame.__cxhCapOn) {
          frame.__cxhCapOn = false;
          send(window.top, 'captcha-done');
        }
        if (blocked) return;

        const q = [...fdoc.querySelectorAll('.ans-videoquiz')].find((el) => isVisIn(el, fwin));
        if (q) {
          const t = q.querySelector('.ans-videoquiz-title, [class*="title"]');
          send(window.top, frame.__cxhQuizOn ? 'quiz-ping' : 'quiz', { title: txt(t || q).slice(0, 80) });
          frame.__cxhQuizOn = true;
          return;
        }
        if (frame.__cxhQuizOn) {
          frame.__cxhQuizOn = false;
          send(window.top, 'quiz-done');
        }
        if (!autoReplay || !shouldPlay) return;
        const media = fdoc.querySelector('#video_html5_api, .video-js video, video, audio');
        const btn = fdoc.querySelector('.vjs-big-play-button');
        const map = fwin.videojs && ((typeof fwin.videojs.getPlayers === 'function' && fwin.videojs.getPlayers()) || fwin.videojs.players);
        const pl = (map && Object.values(map).filter(Boolean)[0]) || (fdoc.querySelector('.video-js') && fdoc.querySelector('.video-js').player) || null;
        if (!pl && !btn && !(media && (media.currentSrc || media.getAttribute('src')))) return;
        if (!media || !(media.currentSrc || media.getAttribute('src'))) return; // v1.9.2：未挂源绝不触碰

        const atEnd = media.ended || (media.duration > 0 && media.currentTime >= media.duration - 0.8 && media.paused);
        if (atEnd) {
          frame.__cxhEndAt = frame.__cxhEndAt || Date.now();
          if (Date.now() - frame.__cxhEndAt >= 4000) {
            frame.__cxhEndAt = 0;
            frame.__cxhReplayCnt = (frame.__cxhReplayCnt || 0) + 1;
            try { if (pl && typeof pl.currentTime === 'function') pl.currentTime(0); } catch (e) { /* ignore */ }
            try { media.currentTime = 0; } catch (e) { /* ignore */ }
            try { if (pl && typeof pl.play === 'function') pl.play(); else media.play(); } catch (e) { /* ignore */ }
            send(window.top, 'replaying', { count: frame.__cxhReplayCnt });
          }
        } else {
          frame.__cxhEndAt = 0;
          if (muteVideo) {
            try { if (pl && typeof pl.muted === 'function') pl.muted(true); } catch (e) { /* ignore */ }
            try { media.defaultMuted = true; media.muted = true; media.volume = 0; } catch (e) { /* ignore */ }
          }
          if (media.paused) {
            try { if (pl && typeof pl.play === 'function') pl.play(); } catch (e) { /* ignore */ }
            try {
              const pr = media.play();
              if (pr && typeof pr.catch === 'function') pr.catch(() => {});
            } catch (e) { /* ignore */ }
            setTimeout(() => {
              if (media.paused) {
                try { if (pl && typeof pl.muted === 'function') pl.muted(true); } catch (e) { /* ignore */ }
                media.muted = true;
                try { if (pl && typeof pl.play === 'function') pl.play(); } catch (e) { /* ignore */ }
                try { media.play().catch(() => { if (btn) btn.click(); }); } catch (e) { if (btn) btn.click(); }
              }
            }, 350);
          }
        }
      } catch (e) { /* ignore cross-origin */ }
    }

    const tick = () => {
      const cardsCap = findCaptcha(document, window);
      if (cardsCap) {
        send(window.top, cardsCaptchaOn ? 'captcha-ping' : 'captcha', { title: cardsCap });
        cardsCaptchaOn = true;
      } else if (cardsCaptchaOn) {
        cardsCaptchaOn = false;
        send(window.top, 'captcha-done');
      }
      const isBlockedNow = parentBlocked || !!cardsCap;

      const autoReplay = GM_getValue('autoReplay', true);
      const boost = isBoostOn();
      const muteVideo = GM_getValue('muteVideo', true) && !boost;
      let assignedPlay = false; // 同一页若有多个未完音视频，按顺序逐个播放，防止同时抢播
      document.querySelectorAll('iframe').forEach(grantAutoplay);
      const jobs = [...document.querySelectorAll('.ans-job-icon')].map((icon) => {
        const box = icon.closest('.ans-attach-ct') || icon.parentElement;
        const frame = box ? box.querySelector('iframe') : null;
        if (frame) grantAutoplay(frame);
        const src = frame ? frame.getAttribute('src') || '' : '';
        let type = '任务';
        for (const [re, n] of TYPES) if (re.test(src)) { type = n; break; }
        let name = '';
        try {
          const d = JSON.parse(frame.getAttribute('data') || '{}');
          name = d.name || d.title || '';
        } catch (e) { /* ignore */ }
        const label = icon.getAttribute('aria-label') || icon.title || '';
        let done = box.classList.contains('ans-job-finished') || !!icon.closest('.ans-job-finished') || /已完成/.test(label);
        // 原始模式下提交章节测验后，若学习通已跳入批阅/查看页但未及时刷新绿标，同样视为已完成
        if (!done && type === '章节测验' && frame) {
          try {
            const fp = frame.contentWindow.location.pathname || '';
            if (/selectWorkQuestionYiPiYue|\/mooc2\/work\/view/i.test(fp)) done = true;
          } catch (e) { /* ignore */ }
        }
        if (frame && frame.contentWindow && (type === '视频' || type === '音频')) {
          const shouldPlay = !done && !assignedPlay;
          if (shouldPlay) assignedPlay = true;
          send(frame.contentWindow, 'job-state', { done, shouldPlay, autoReplay, muteVideo, boost, blocked: isBlockedNow });
          const childAlive = frame.__cxhAliveAt && (Date.now() - frame.__cxhAliveAt < 4500);
          if (!childAlive && Date.now() - loadedAt > 6000) {
            fallbackDriveFrame(frame, shouldPlay, autoReplay, muteVideo, isBlockedNow);
          }
        }
        return { type, name, done };
      });
      send(window.parent, 'jobs', { jobs, loadedAt });
    };
    window.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || typeof d !== 'object') return;
      if (d[TAG] === 'video-ready' || d[TAG] === 'video-alive') {
        document.querySelectorAll('iframe').forEach((f) => {
          if (f.contentWindow === ev.source) f.__cxhAliveAt = Date.now();
        });
        if (d[TAG] === 'video-ready') tick();
      } else if (d[TAG] === 'parent-block') {
        const nextB = !!d.blocked;
        if (parentBlocked !== nextB) {
          parentBlocked = nextB;
          tick();
        }
      }
    });
    tick();
    startLoop(tick, 2000);
  }

  // =====================================================================
  // 3. 学习主页面：进度面板 + 后台保活自动下一节 + 验证码/弹题循环提醒
  // =====================================================================
  function mainPage() {
    const DEFAULTS = {
      autoNext: true, autoReplay: true, muteVideo: true, minimizeBoost: false, bgKeepAlive: true, preventPause: true, skipQuiz: false, skipDone: true,
      todoFilter: 'todo', delay: 5, notify: true, sound: true,
      collapsed: false, hidden: false, dock: '', x: null, y: null, bx: null, by: null,
    };
    const cfg = {};
    for (const k in DEFAULTS) cfg[k] = GM_getValue(k, DEFAULTS[k]);
    const save = (k, v) => { cfg[k] = v; GM_setValue(k, v); };
    // 重要：保持学习通原生 videoAutoPlay = '0'，防止原生 playFirstVideo() 在 /ananas/status 返回前提前无参调用 videojs(el) 破坏播放器！
    try { uw.videoAutoPlay = '0'; } catch (e) { /* ignore */ }

    let jobsInfo = null;     // 最近一次上报的任务点信息
    let lastLoadedAt = 0;    // 当前卡片 iframe 加载时间戳
    let lastAction = 0;      // 上次执行跳转的时间
    let doneSince = 0;       // 本页任务全部完成的起始时间
    let quizAt = 0;          // 最近一次收到视频弹题心跳的时间
    let childCaptcha = { title: '', at: 0 }; // 子 iframe 上报的验证码状态
    let lastBlockType = '';  // 当前生效的阻塞/验证码类型
    let lastBlockAlertAt = 0;// 上次发送验证码提醒的时间（用于长挂每隔 45s 循环提醒）
    let replayCount = 0;     // 当前页视频因未变绿而重头补刷的次数
    let stopped = false;     // 课程已全部完成后停止自动跳转
    let jumping = false;     // 防止异步刷新目录期间并发触发 goNext
    let status = '初始化中…';
    let ctx = { items: [], tabs: [] };
    let lastJump = null;     // { from, to } 用于发现点了没反应的小节
    let quizFolded = false;  // 弹题或验证码出现时临时折叠面板避让遮挡
    const skipKeys = new Set();
    const notified = new Set();
    const completedInSession = new Set(); // 本次会话中已确认完成的小节（防止目录 DOM 未刷新导致重复回跳）
    const pendingTabs = {};  // 章节 -> 有未完成任务点的标签下标

    // 监听 #mainid 内动态插入的 #iframe，第一时间授予 autoplay 权限策略
    const mainBox = document.getElementById('mainid');
    if (mainBox && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        grantAutoplay(document.getElementById('iframe'));
      }).observe(mainBox, { childList: true, subtree: true });
    }
    grantAutoplay(document.getElementById('iframe'));

    // 章节任务明细缓存（跨页面持久化）：记录每节视频、章节测验的完成情况
    const courseKey = 'detail:' + ((document.getElementById('curCourseId')?.value)
      || (location.search.match(/course[Ii]d=(\d+)/) || [])[1]
      || location.host);
    let chDetail = {};
    try { chDetail = JSON.parse(GM_getValue(courseKey, '{}')) || {}; } catch (e) { chDetail = {}; }
    const saveDetail = () => { try { GM_setValue(courseKey, JSON.stringify(chDetail)); } catch (e) { /* ignore */ } };
    let scanning = false;

    function normKey(k) {
      return String(k || '').replace(/^cur/, '');
    }

    function summarizeEntry(entry, itemPending) {
      if (itemPending === 0) {
        if (!entry) return { known: true, vTotal: 0, vDone: 0, qTotal: 0, qDone: 0, oTotal: 0, oDone: 0, allDone: true };
      }
      if (!entry || !entry.cards) return { known: false };
      let vTotal = 0, vDone = 0, qTotal = 0, qDone = 0, oTotal = 0, oDone = 0;
      const cards = Object.values(entry.cards);
      cards.forEach((jobs) => {
        (jobs || []).forEach((j) => {
          if (j.type === '视频' || j.type === '音频') { vTotal++; if (j.done || itemPending === 0) vDone++; }
          else if (j.type === '章节测验') { qTotal++; if (j.done || itemPending === 0) qDone++; }
          else { oTotal++; if (j.done || itemPending === 0) oDone++; }
        });
      });
      const partial = entry.totalCards && cards.length < entry.totalCards;
      return { known: true, partial, vTotal, vDone, qTotal, qDone, oTotal, oDone, allDone: itemPending === 0 };
    }

    // 后台扫描所有未完成小节的卡片页，识别各节的【视频】与【章节测验】完成状态
    async function scanCourseDetails() {
      if (scanning) return;
      const items = getItems();
      const courseId = document.getElementById('curCourseId')?.value || (location.search.match(/course[Ii]d=(\d+)/) || [])[1] || '';
      const clazzId = document.getElementById('curClazzId')?.value || (location.search.match(/clazz[Ii]d=(\d+)/) || [])[1] || '';
      const cpi = document.getElementById('curCpi')?.value || (location.search.match(/cpi=(\d+)/) || [])[1] || '';
      const cp = (typeof window._HOST_CP2_ === 'string' ? window._HOST_CP2_ : '/mooc-ans');

      // 本地模拟环境或拿不到课程参数时，尝试从模拟全局变量 CH 读取，否则提示切换章节自动记录
      if (!courseId || !clazzId) {
        if (window.CH && typeof window.CH === 'object') {
          Object.keys(window.CH).forEach((id) => {
            const c = window.CH[id];
            const cards = {};
            (c.tabs || []).forEach((t, ti) => {
              cards[ti] = (t[1] || []).map((tp, ji) => ({
                type: tp === 'video' ? '视频' : (tp === 'work' ? '章节测验' : '任务'),
                done: !!c.done || localStorage.getItem(`job:${id}:${ti}:${ji}`) === '1',
              }));
            });
            chDetail[normKey(id)] = { totalCards: (c.tabs || []).length, cards, at: Date.now() };
          });
          saveDetail();
          tick();
        }
        return;
      }

      scanning = true;
      const btn = panel.querySelector('[data-act="scan"]');
      const targets = items.filter((it) => it.pending > 0 && !it.locked);
      const TYPES = [
        [/\/video\//, '视频'], [/\/audio\//, '音频'], [/\/work\//, '章节测验'],
        [/\/(ppt|pdf)\//, '文档'], [/\/innerbook\//, '读书'], [/\/live\//, '直播'],
      ];
      try {
        for (let idx = 0; idx < targets.length; idx++) {
          const it = targets[idx];
          const kid = normKey(it.key);
          if (!kid) continue;
          if (btn) btn.textContent = `扫描中 (${idx + 1}/${targets.length})…`;
          // 先请求 studentstudyAjax 看该节有几个标签卡
          let cardCount = 1;
          try {
            const u1 = `${cp}/mycourse/studentstudyAjax?courseId=${courseId}&clazzid=${clazzId}&chapterId=${kid}&cpi=${cpi}&mooc2=1`;
            const html1 = await fetch(u1, { credentials: 'include' }).then((r) => r.text());
            const doc1 = new DOMParser().parseFromString(html1, 'text/html');
            const cInput = doc1.getElementById('cardcount');
            const lis = doc1.querySelectorAll('.prev_ul li');
            cardCount = (cInput && parseInt(cInput.value, 10)) || lis.length || 1;
          } catch (e) { cardCount = 1; }

          const cards = {};
          for (let num = 0; num < cardCount; num++) {
            try {
              const u2 = `${cp}/knowledge/cards?clazzid=${clazzId}&courseid=${courseId}&knowledgeid=${kid}&num=${num}&ut=s&cpi=${cpi}&v=2025-0424-1038-4&mooc2=1`;
              const html2 = await fetch(u2, { credentials: 'include' }).then((r) => r.text());
              const doc2 = new DOMParser().parseFromString(html2, 'text/html');
              // 方法1：解析页面 DOM 里的 .ans-job-icon
              let jobs = [...doc2.querySelectorAll('.ans-job-icon')].map((icon) => {
                const box = icon.parentElement;
                const frame = box ? box.querySelector('iframe') : null;
                const src = frame ? (frame.getAttribute('src') || frame.getAttribute('module') || '') : '';
                let type = '任务';
                for (const [re, n] of TYPES) if (re.test(src)) { type = n; break; }
                if (type === '任务' && frame) {
                  const mod = frame.getAttribute('module') || '';
                  if (/video/i.test(mod)) type = '视频';
                  else if (/audio/i.test(mod)) type = '音频';
                  else if (/work/i.test(mod)) type = '章节测验';
                  else if (/pdf|ppt|doc/i.test(mod)) type = '文档';
                }
                const label = icon.getAttribute('aria-label') || icon.getAttribute('title') || '';
                const done = !!(box && box.classList.contains('ans-job-finished')) || /已完成/.test(label);
                return { type, done };
              });
              // 方法2：很多版本通过 mArg = {...attachments:[...]} 渲染任务点
              if (!jobs.length) {
                const m = html2.match(/mArg\s*=\s*(\{[\s\S]*?\});/);
                if (m) {
                  try {
                    const arg = JSON.parse(m[1]);
                    (arg.attachments || []).forEach((att) => {
                      if (!att.job && !att.jobid && att.isPassed !== true) return;
                      const t = att.type || '';
                      let type = '任务';
                      if (t === 'video') type = '视频';
                      else if (t === 'audio') type = '音频';
                      else if (t === 'workid' || t === 'work') type = '章节测验';
                      else if (t === 'document') type = '文档';
                      const done = att.isPassed === true || !att.job;
                      jobs.push({ type, done });
                    });
                  } catch (e2) { /* ignore */ }
                }
              }
              cards[num] = jobs;
            } catch (e) { /* ignore */ }
          }
          chDetail[kid] = { totalCards: cardCount, cards, at: Date.now() };
          saveDetail();
          render(getItems(), jobsInfo, ctx.tabs, ctx.tIdx);
          await new Promise((r) => setTimeout(r, 250));
        }
      } finally {
        scanning = false;
        if (btn) btn.textContent = '🔄 扫描明细';
        tick();
      }
    }

    // 主动刷新右侧 #coursetree 目录 HTML：解决真实学习通切换小节时不刷新目录导致「闯关模式新解锁小节仍带锁」或任务角标不更新的问题
    async function refreshCourseTree(activeKid) {
      const tree = document.getElementById('coursetree');
      const courseId = document.getElementById('curCourseId')?.value || (location.search.match(/course[Ii]d=(\d+)/) || [])[1] || '';
      const clazzId = document.getElementById('curClazzId')?.value || (location.search.match(/clazz[Ii]d=(\d+)/) || [])[1] || '';
      const cpi = document.getElementById('curCpi')?.value || (location.search.match(/cpi=(\d+)/) || [])[1] || '';
      const cp = (typeof uw._HOST_CP2_ === 'string' ? uw._HOST_CP2_ : '/mooc-ans');
      if (!tree) return false;
      if (!courseId || !clazzId) {
        if (typeof uw.renderTree === 'function') {
          try { uw.renderTree(); return true; } catch (e) { /* ignore */ }
        }
        return false;
      }
      try {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 2600) : null;
        const u = `${cp}/mycourse/studentstudycourselist?courseId=${courseId}&chapterId=${activeKid || ''}&clazzid=${clazzId}&cpi=${cpi}&mooc2=1&isMicroCourse=false`;
        const res = await fetch(u, { credentials: 'include', signal: ctrl ? ctrl.signal : undefined });
        if (timer) clearTimeout(timer);
        if (!res.ok) return false;
        const html = await res.text();
        if (html && /posCatalog|ncells/.test(html)) {
          tree.innerHTML = html;
          if (activeKid) {
            tree.querySelectorAll('.posCatalog_select').forEach((el) => el.classList.remove('posCatalog_active'));
            const curEl = document.getElementById('cur' + activeKid);
            if (curEl) curEl.classList.add('posCatalog_active');
          }
          return true;
        }
      } catch (e) { /* ignore */ }
      return false;
    }

    let tickScheduled = false;
    const scheduleTick = () => {
      if (tickScheduled) return;
      tickScheduled = true;
      setTimeout(() => {
        tickScheduled = false;
        tick();
      }, 40);
    };

    // ---------- 消息接收（事件驱动即时响应，不依赖后台被限流的定时器） ----------
    window.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || typeof d !== 'object' || !d[TAG]) return;
      if (d[TAG] === 'jobs') {
        const ifr = document.getElementById('iframe');
        if (ifr && ev.source !== ifr.contentWindow) return;
        // 跳转后忽略旧页面的消息（15 秒后兜底接受）
        if (d.loadedAt < lastAction && Date.now() - lastAction < 15000) return;
        if (d.loadedAt !== lastLoadedAt) {
          lastLoadedAt = d.loadedAt;
          quizAt = 0;
          childCaptcha = { title: '', at: 0 };
          replayCount = 0;
          if (!lastBlockType) stopFlash();
          if (quizFolded && !lastBlockType) { quizFolded = false; syncVisibility(); }
        }
        jobsInfo = { jobs: d.jobs || [], loadedAt: d.loadedAt, at: Date.now() };
        scheduleTick();
      } else if (d[TAG] === 'captcha' || d[TAG] === 'captcha-ping') {
        childCaptcha = { title: d.title || '学习通弹出验证码', at: Date.now() };
        scheduleTick();
      } else if (d[TAG] === 'captcha-done') {
        childCaptcha = { title: '', at: 0 };
        scheduleTick();
      } else if (d[TAG] === 'quiz') {
        quizAt = Date.now();
        // 仅当本页仍有未完成的视频/音频任务点时，才发通知并折叠避让（若视频已达 90% 完成则直接准备跳下一节）
        const hasUnfinishedMedia = !jobsInfo || jobsInfo.jobs.some((j) => !j.done && j.type !== '章节测验');
        if (hasUnfinishedMedia) {
          alertUser('视频弹出了题目，请作答', d.title || '请切回学习通作答', 'quiz');
          startFlash('【有弹题！】');
          if (!cfg.collapsed && !cfg.hidden) { quizFolded = true; syncVisibility(); }
        }
        scheduleTick();
      } else if (d[TAG] === 'quiz-ping') {
        quizAt = Date.now();
      } else if (d[TAG] === 'quiz-done') {
        quizAt = 0;
        if (!lastBlockType) {
          stopFlash();
          if (quizFolded) { quizFolded = false; syncVisibility(); }
        }
        scheduleTick();
      } else if (d[TAG] === 'replaying') {
        replayCount = d.count || (replayCount + 1);
        scheduleTick();
      } else if (d[TAG] === 'video-heal') {
        status = `🔄 ${d.reason || '播放器卡顿'}，正在自动刷新恢复…`;
        render(ctx.items, jobsInfo, ctx.tabs, ctx.tIdx);
      } else if (d[TAG] === 'toggle-hide') {
        toggleHidden();
      }
    });

    // ---------- 目录（新版 #coursetree .posCatalog_select，兼容闯关模式未解锁节点与旧版） ----------
    function pendingOf(el) {
      if (el && el.id && completedInSession.has(normKey(el.id))) return 0;
      const inputs = el.querySelectorAll('input.jobUnfinishCount');
      if (inputs.length) {
        let n = 0;
        inputs.forEach((i) => { n += parseInt(i.value, 10) || 0; });
        if (n > 0) return n;
      }
      const b = el.querySelector('.catalog_points_yi, .orangeNew, .orange01');
      return b ? parseInt(b.textContent, 10) || 1 : 0;
    }
    function getItems() {
      let list = [...document.querySelectorAll('#coursetree .posCatalog_select')].filter((el) => el.querySelector('.posCatalog_name'));
      if (list.length) {
        const findClickEl = (el) => el.querySelector('[onclick*="getTeacherAjax"], a[href*="getTeacherAjax"]')
          || (/getTeacherAjax/.test(el.getAttribute('onclick') || '') ? el : null);
        const isLockedEl = (el) => !!el.querySelector('.lock, .catalog_lock, .icon_lock, [onclick*="openlock" i]');
        if (list.some(findClickEl)) {
          // 保留可点击小节与闯关模式下带锁/带任务点角标的小节，仅排除纯章级目录标题
          list = list.filter((el) => findClickEl(el) || isLockedEl(el) || el.querySelector('input.jobUnfinishCount, .catalog_points_yi, .orangeNew, .orange01'));
        }
        return list.map((el) => {
          const nameEl = el.querySelector('.posCatalog_name');
          return {
            key: el.id,
            num: txt(el.querySelector('.posCatalog_sbar')),
            name: nameEl.getAttribute('title') || txt(nameEl),
            active: el.classList.contains('posCatalog_active'),
            pending: pendingOf(el),
            locked: isLockedEl(el),
            click: () => {
              const liveEl = document.getElementById(el.id) || el;
              const cEl = findClickEl(liveEl);
              if (cEl) { cEl.click(); return; }
              const kid = normKey(liveEl.id);
              const courseId = document.getElementById('curCourseId')?.value || (location.search.match(/course[Ii]d=(\d+)/) || [])[1] || '';
              const clazzId = document.getElementById('curClazzId')?.value || (location.search.match(/clazz[Ii]d=(\d+)/) || [])[1] || '';
              const cpi = document.getElementById('curCpi')?.value || (location.search.match(/cpi=(\d+)/) || [])[1] || '';
              if (typeof uw.getTeacherAjax === 'function' && courseId && clazzId && kid) {
                uw.getTeacherAjax(courseId, clazzId, kid, cpi);
              } else {
                (liveEl.querySelector('.posCatalog_name') || nameEl).click();
              }
            },
          };
        });
      }
      list = [...document.querySelectorAll('#coursetree .ncells')];
      return list.map((el) => {
        const h = el.querySelector('h4, h5') || el;
        const a = h.querySelector('a') || h;
        return {
          key: h.id,
          num: txt(h.querySelector('.chapterNumber')),
          name: txt(h.querySelector('.articlename')) || txt(h),
          active: h.classList.contains('currents'),
          pending: pendingOf(h),
          locked: !!h.querySelector('.lock'),
          click: () => a.click(),
        };
      });
    }
    const getTabs = () => [...document.querySelectorAll('#prev_tab .prev_ul li, .prev_ul li')]
      .filter((li, i, arr) => arr.indexOf(li) === i);
    const isQuizTab = (li) => /测验|测试|练习|作业/.test(txt(li)) || /测验|测试|练习|作业/.test(li?.getAttribute('title') || '');
    const clickTab = (li) => {
      if (!li) return;
      const target = (li.getAttribute('onclick') ? li : null) || li.querySelector('[onclick], a[href]') || li;
      target.click();
    };

    // 学习通自身的阻塞弹窗：全类型验证码 / 挂机检测冻结 / 人脸识别 / 每日上限 + 子 iframe 验证码汇总
    function blocker() {
      const cap = findCaptcha(document, window);
      if (cap) return cap;
      const vis = (sel) => [...document.querySelectorAll(sel)].some(isVisible);
      if (document.getElementById('chapterFaceState') || vis('[class*="faceRecognition"], [class*="faceCollect"], .chapterVideoFaceQrMaskDiv')) return '需要人脸识别';
      if (vis('.jobCountDiv')) return '今日任务点/观看时长已达上限';
      return '';
    }
    function activeBlocker() {
      return blocker() || ((Date.now() - childCaptcha.at < 5000) ? childCaptcha.title : '');
    }

    function notifyIframeBlocked(isBlocked) {
      const ifr = document.getElementById('iframe');
      if (ifr && ifr.contentWindow) send(ifr.contentWindow, 'parent-block', { blocked: !!isBlocked });
    }

    let lastCk = '';
    // ---------- 主循环 ----------
    function tick() {
      const now = Date.now();
      grantAutoplay(document.getElementById('iframe'));
      syncKeepAlive();

      const items = getItems();
      const cur = items.find((i) => i.active);
      const cidInput = document.getElementById('chapterIdid') || document.getElementById('curChapterId');
      const ck = (cidInput && cidInput.value) || (cur && cur.key) || 'unknown';
      const activeCur = cur || items.find((i) => normKey(i.key) === normKey(ck));
      if (lastCk && ck !== lastCk && (!lastJump || normKey(lastJump.to) !== normKey(ck))) {
        // 用户手动切换了章节，重置停止状态和临时跳过记录
        stopped = false;
        lastJump = null;
        skipKeys.clear();
        quizAt = 0;
        if (!lastBlockType) stopFlash();
      }
      lastCk = ck;
      const tabs = getTabs();
      const tIdx = tabs.findIndex((li) => li.classList.contains('active'));
      // 放宽状态新鲜度至 120s（以 loadedAt 区分页面），彻底消除后台标签页定时器降频超过 6s 导致死锁不跳课的问题
      const info = jobsInfo && now - jobsInfo.at < 120000 ? jobsInfo : null;
      const age = info ? now - info.loadedAt : 0;
      ctx = { items, cur: activeCur, ck, tabs, tIdx };

      // 记录本章哪些标签还有未完成任务点（开启跳过测验时，忽略章节测验任务点），并写入明细缓存
      if (info && age > 1500) {
        const set = pendingTabs[ck] || (pendingTabs[ck] = new Set());
        const relevantPending = info.jobs.some((j) => !j.done && !(cfg.skipQuiz && j.type === '章节测验'));
        if (relevantPending) set.add(tIdx); else set.delete(tIdx);

        const kid = normKey(ck);
        if (kid && kid !== 'unknown') {
          const cardIdx = tIdx >= 0 ? tIdx : 0;
          const entry = chDetail[kid] || { totalCards: Math.max(tabs.length, 1), cards: {} };
          entry.totalCards = Math.max(entry.totalCards || 1, tabs.length || 1);
          // 同时根据标签栏文字预判尚未点开的测验/视频标签
          tabs.forEach((li, idx) => {
            if (!entry.cards[idx]) {
              if (isQuizTab(li)) entry.cards[idx] = [{ type: '章节测验', done: false, inferred: true }];
              else if (/视频/.test(txt(li))) entry.cards[idx] = [{ type: '视频', done: false, inferred: true }];
            }
          });
          entry.cards[cardIdx] = info.jobs.map((j) => ({ type: j.type, done: !!j.done }));
          entry.at = Date.now();
          chDetail[kid] = entry;
          saveDetail();
        }
      }

      const rawQuizActive = (now - quizAt) < 4000;
      const block = activeBlocker();
      if (block) {
        status = '⚠ ' + block + '，请返回填写/处理';
        doneSince = 0;
        notifyIframeBlocked(true);
        const isRepeatTarget = /验证|挂机|暂停|人脸/.test(block);
        // 首次出现立即提醒；若长时间挂机未及时看到，每隔 45 秒再次响铃+通知提醒用户回来填验证码
        if (block !== lastBlockType || (isRepeatTarget && now - lastBlockAlertAt >= 45000)) {
          lastBlockType = block;
          lastBlockAlertAt = now;
          alertUser(
            '⚠️ ' + block,
            '学习通已卡住暂停，请切回学习通填写验证码/点击继续，完成后将自动恢复刷课！',
            'captcha'
          );
        }
        startFlash(/验证/.test(block) ? '【⚠️需填验证码！】' : '【⚠️挂机暂停！】');
        if (!cfg.collapsed && !cfg.hidden && !quizFolded) {
          quizFolded = true;
          syncVisibility();
        }
      } else {
        if (lastBlockType) {
          lastBlockType = '';
          lastBlockAlertAt = 0;
          notifyIframeBlocked(false);
          if (!rawQuizActive) {
            stopFlash();
            if (quizFolded) { quizFolded = false; syncVisibility(); }
          }
        }
        if (stopped) {
          status = '🎉 没有待完成的小节了';
        } else if (!cfg.autoNext) {
          status = '自动下一节：已关闭';
          doneSince = 0;
        } else if (jumping || now - lastAction < 3200) {
          // 刚跳转或正在刷新解锁目录，等待新页面加载
        } else if (!info || age < 2500) {
          status = rawQuizActive ? '视频弹题中，请先作答' : '等待页面加载…';
          doneSince = 0;
        } else {
          const pending = info.jobs.filter((j) => !j.done && !(cfg.skipQuiz && j.type === '章节测验'));
          const skippedQuizzes = cfg.skipQuiz ? info.jobs.filter((j) => !j.done && j.type === '章节测验').length : 0;
          if (pending.length) {
            doneSince = 0;
            if (rawQuizActive && pending.some((j) => j.type !== '章节测验')) {
              status = '视频弹题中，请先作答';
            } else {
              const replayTip = replayCount > 0 ? `（🔄 播完未绿，第 ${replayCount} 次重头补刷中）` : '';
              status = '等待完成：' + pending.map((j) => j.type).join('、') + replayTip + (skippedQuizzes && !replayTip ? '（将跳过测验）' : '');
              if (pending.some((j) => j.type === '章节测验')) {
                const k = 'work:' + ck + '#' + tIdx;
                if (!notified.has(k)) {
                  notified.add(k);
                  alertUser('本节有章节测验待完成', '请手动作答并提交，完成后会自动进入下一节', 'quiz');
                }
              }
            }
          } else {
            // 本页所需任务点已全部完成（即使视频达到 90% 完成条件后画面仍有残留弹题，也直接倒计时跳下一节）
            if (rawQuizActive) {
              stopFlash();
              if (quizFolded) { quizFolded = false; syncVisibility(); }
            }
            if (!doneSince) doneSince = now;
            const left = Math.ceil((cfg.delay * 1000 - (now - doneSince)) / 1000);
            if (left > 0) {
              const msg = skippedQuizzes
                ? (info.jobs.length > skippedQuizzes ? '本页视频等已完成（跳过测验）' : '已跳过本页章节测验')
                : (info.jobs.length ? '本页任务点已完成' : '本页没有任务点');
              status = `${msg}，${left} 秒后跳转`;
            } else {
              doneSince = 0;
              goNext();
            }
          }
        }
      }
      render(items, info, tabs, tIdx);
    }

    async function goNext() {
      if (jumping) return;
      const { items: oldItems, ck, tabs, tIdx } = ctx;
      if (!oldItems.length) return; // 目录正在 AJAX 刷新时暂不动作，等待下一次轮询
      jumping = true;
      try {
        // 上次点击的小节没切换过去（未开放/点了没反应），以后跳过它
        if (lastJump && lastJump.from === ck) skipKeys.add(lastJump.to);
        lastJump = null;
        lastAction = Date.now();
        const prevInfo = jobsInfo;
        jobsInfo = null;
        quizAt = 0;
        replayCount = 0;
        if (!lastBlockType) stopFlash();
        if (quizFolded && !lastBlockType) { quizFolded = false; syncVisibility(); }

        // 1) 同一节内还有下一个标签（如开启跳过测验，则直接略过名字含「测验/测试/练习/作业」的标签）
        if (tIdx >= 0 && tIdx < tabs.length - 1) {
          let nextTabIdx = -1;
          for (let i = tIdx + 1; i < tabs.length; i++) {
            if (cfg.skipQuiz && isQuizTab(tabs[i])) continue;
            nextTabIdx = i;
            break;
          }
          if (nextTabIdx !== -1) {
            status = '切换到下一个标签：' + txt(tabs[nextTabIdx]);
            clickTab(tabs[nextTabIdx]);
            return;
          }
        }
        // 2) 本节之前的标签还有没完成的，先回去
        const back = [...(pendingTabs[ck] || [])].filter((i) => i !== tIdx && tabs[i] && !(cfg.skipQuiz && isQuizTab(tabs[i])));
        if (back.length) {
          status = '本节还有未完成的标签，返回：' + txt(tabs[back[0]]);
          clickTab(tabs[back[0]]);
          return;
        }

        // 本小节在当前模式下已走完：若未跳过任何测验，记入会话已完成集合，防止目录未刷新导致回跳
        const kidNow = normKey(ck);
        const sumNow = summarizeEntry(chDetail[kidNow], 1);
        const hasUnfinishedQuizHere = (prevInfo && prevInfo.jobs.some((j) => !j.done))
          || (sumNow.known && sumNow.qDone < sumNow.qTotal);
        if (kidNow && !hasUnfinishedQuizHere) {
          completedInSession.add(kidNow);
        }

        // 3) 刷新右侧目录树（实时同步已完成角标，并在「闯关模式」下解锁下一小节！）
        await refreshCourseTree(kidNow);
        const items = getItems();
        const cur = items.find((i) => i.active) || items.find((i) => normKey(i.key) === kidNow);
        const curIdx = cur ? items.indexOf(cur) : -1;
        const afterAll = items.slice(curIdx >= 0 ? curIdx + 1 : 0).filter((i) => !skipKeys.has(i.key));
        const after = afterAll.filter((i) => !i.locked);
        const before = curIdx > 0 ? items.slice(0, curIdx).filter((i) => !i.locked && !skipKeys.has(i.key)) : [];
        const needVisit = (i) => {
          if (!i.pending) return false;
          if (cfg.skipQuiz) {
            const s = summarizeEntry(chDetail[normKey(i.key)], i.pending);
            if (s.known && !s.partial && s.vTotal + s.oTotal > 0 && s.vDone === s.vTotal && s.oDone === s.oTotal && s.qDone < s.qTotal) {
              return false; // 视频/其他已全部完成，只剩测验未做
            }
            if (s.known && !s.partial && s.vTotal + s.oTotal === 0 && s.qTotal > 0) {
              return false; // 纯测验小节
            }
          }
          return true;
        };
        const target = cfg.skipDone ? (after.find(needVisit) || before.find(needVisit)) : after[0];
        if (target) {
          status = '进入下一节：' + target.num + ' ' + target.name;
          lastJump = { from: ck, to: target.key };
          target.click();
        } else if (afterAll.some((i) => i.locked) && document.querySelector('.next, #right1, [onclick*="PCount.next"]')) {
          // 闯关模式兜底：若目录节点仍带锁标但存在原生「下一章」按钮，尝试调用原生翻章接口解锁
          const nextEl = document.querySelector('[onclick*="PCount.next"], .next, #right1');
          status = '尝试解锁进入下一节…';
          lastJump = { from: ck, to: afterAll[0].key };
          nextEl.click();
        } else {
          stopped = true;
          syncKeepAlive();
          alertUser('没有待完成的小节了', cfg.skipQuiz ? '视频已全部刷完！可关闭「仅刷视频模式」继续完成章节测验' : '如目录仍显示未完成，请检查被锁定或需要手动完成的任务', 'done');
        }
      } finally {
        jumping = false;
      }
    }

    // ---------- 后台音频微流保活（防止后台标签页被 Chrome/Edge 冻结或拦截新章节 <video> 加载） + 提示音 ----------
    let actx = null;
    let keepAliveNodes = null;
    const ensureAudioCtx = () => {
      try {
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        if (actx.state === 'suspended') actx.resume().catch(() => {});
      } catch (e) { /* ignore */ }
      return actx;
    };

    function syncKeepAlive() {
      const want = !!(cfg.bgKeepAlive && cfg.autoNext && !stopped);
      if (!want) {
        if (keepAliveNodes) {
          try { keepAliveNodes.osc.stop(); keepAliveNodes.osc.disconnect(); keepAliveNodes.gain.disconnect(); } catch (e) { /* ignore */ }
          keepAliveNodes = null;
        }
        return;
      }
      // 最小化增强模式下提高保活音频音量（约 -48dB），确保浏览器判定页面“正在发声”；系统静音不影响该判定
      const wantGain = cfg.minimizeBoost ? 0.004 : 0.00002;
      if (keepAliveNodes) {
        try { keepAliveNodes.gain.gain.value = wantGain; } catch (e) { /* ignore */ }
      }
      if (keepAliveNodes && actx && actx.state === 'running') return;
      try {
        const ctxAudio = ensureAudioCtx();
        if (!ctxAudio || ctxAudio.state !== 'running') return;
        if (!keepAliveNodes) {
          // 1Hz 极低频 + 0.00002 增益（约 -94dB，人耳与扬声器完全零底噪，CPU 占用趋近 0，但保持浏览器活跃音频轨免休眠且允许后台新视频自动解码播放）
          const osc = ctxAudio.createOscillator();
          const gain = ctxAudio.createGain();
          osc.type = 'sine';
          osc.frequency.value = 1;
          gain.gain.value = wantGain;
          osc.connect(gain);
          gain.connect(ctxAudio.destination);
          osc.start();
          keepAliveNodes = { osc, gain };
        }
      } catch (e) { /* ignore */ }
    }

    const unlockAudio = () => {
      ensureAudioCtx();
      syncKeepAlive();
    };
    document.addEventListener('click', unlockAudio, true);
    document.addEventListener('keydown', unlockAudio, true);

    function beep(kind) {
      try {
        const ctxAudio = ensureAudioCtx();
        if (!ctxAudio) return;
        // 验证码告警采用更醒目的双频急促提示音（880Hz -> 1175Hz），普通弹题/完成采用标准三声提示音
        const notes = kind === 'captcha'
          ? [[0, 988], [0.22, 1318], [0.5, 988], [0.72, 1318]]
          : [[0, 880], [0.35, 880], [0.7, 880]];
        notes.forEach(([t, freq]) => {
          const o = ctxAudio.createOscillator();
          const g = ctxAudio.createGain();
          o.frequency.value = freq;
          o.connect(g);
          g.connect(ctxAudio.destination);
          const s = ctxAudio.currentTime + t;
          g.gain.setValueAtTime(0.26, s);
          g.gain.exponentialRampToValueAtTime(0.001, s + 0.2);
          o.start(s);
          o.stop(s + 0.24);
        });
      } catch (e) { /* ignore */ }
    }

    function alertUser(title, text, kind) {
      if (cfg.notify) {
        try {
          GM_notification({ title: '学习通助手：' + title, text: text || title, timeout: kind === 'captcha' ? 30000 : 15000, onclick: () => window.focus() });
        } catch (e) {
          try { if (Notification.permission === 'granted') new Notification('学习通助手：' + title, { body: text }); } catch (e2) { /* ignore */ }
        }
      }
      if (kind === 'captcha' || kind === 'quiz') {
        try { showToast(`${title} — ${text || '请返回页面处理'}`); } catch (e) { /* ignore */ }
      }
      if (cfg.sound) beep(kind);
    }

    let stopFlashLoop = null;
    let flashBase = '';
    let flashLabel = '【有弹题！】';
    function startFlash(label) {
      if (label) flashLabel = label;
      if (stopFlashLoop) return;
      flashBase = document.title.replace(/^【.*?】/, '');
      let on = false;
      stopFlashLoop = startLoop(() => {
        on = !on;
        document.title = on ? flashLabel + flashBase : flashBase;
      }, 800);
    }
    function stopFlash() {
      if (!stopFlashLoop) return;
      stopFlashLoop();
      stopFlashLoop = null;
      if (flashBase) document.title = flashBase;
    }

    // ---------- 面板 + 真昼（Mahiru）主题可拖动/贴边悬浮球 ----------
    const MAHIRU_IMG = 'data:image/webp;base64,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';
    const style = document.createElement('style');
    style.textContent = `
      #cxh-panel,#cxh-panel *{box-sizing:border-box;}
      #cxh-panel{position:fixed;z-index:2147483000;width:326px;background:#fffcf8;border:1px solid #f2d7bc;border-radius:16px;
        box-shadow:0 12px 34px rgba(120,78,42,.18), 0 2px 8px rgba(120,78,42,.08);
        font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
        color:#332b28;text-align:left;overflow:hidden;transition:opacity .18s ease, transform .18s ease;}
      #cxh-panel.cxh-hide{display:none!important;}
      /* 右下角轻柔真昼插画水印 */
      #cxh-panel::after{content:"";position:absolute;right:4px;bottom:4px;width:148px;height:136px;
        background:url("${MAHIRU_IMG}") no-repeat right bottom/contain;opacity:.18;mix-blend-mode:multiply;
        pointer-events:none;z-index:0;}
      #cxh-panel .cxh-head{position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center;gap:6px;
        padding:9px 10px 9px 12px;background:linear-gradient(135deg,#fff6eb 0%,#fde5c8 54%,#fadadd 100%);
        border-bottom:1px solid #f2d2b6;color:#3b2e2a;cursor:move;user-select:none;}
      #cxh-panel .cxh-brand{display:flex;align-items:center;gap:8px;min-width:0;flex:1;}
      #cxh-panel .cxh-avatar-wrap{width:40px;height:40px;border-radius:50%;overflow:hidden;border:2px solid #fff;
        box-shadow:0 2px 8px rgba(168,104,54,.25);background:#fff;flex-shrink:0;pointer-events:none;}
      #cxh-panel .cxh-avatar{width:100%;height:100%;object-fit:cover;object-position:center 22%;
        transform:scale(1.12);transform-origin:center 28%;display:block;}
      #cxh-panel .cxh-brand-txt{display:flex;flex-direction:column;line-height:1.22;min-width:0;}
      #cxh-panel .cxh-brand-txt b{font-size:13.5px;color:#362925;letter-spacing:.2px;white-space:nowrap;}
      #cxh-panel .cxh-brand-txt small{font-size:10px;color:#8c654c;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      #cxh-panel .cxh-head-btns{display:inline-flex;gap:4px;align-items:center;flex-shrink:0;}
      #cxh-panel .cxh-ibtn{cursor:pointer;padding:2px 6px;border-radius:7px;font-size:11.5px;line-height:18px;
        background:rgba(255,255,255,.76);border:1px solid rgba(217,158,107,.36);color:#6e4b36;font-weight:500;transition:all .15s;white-space:nowrap;}
      #cxh-panel .cxh-ibtn:hover{background:#fff;color:#c2593f;border-color:#e4a97b;}

      #cxh-panel .cxh-body{position:relative;z-index:1;padding:11px 12px 12px;max-height:74vh;overflow-y:auto;overflow-x:hidden;}
      #cxh-panel .cxh-body::-webkit-scrollbar,#cxh-panel .cxh-todo::-webkit-scrollbar{width:5px;}
      #cxh-panel .cxh-body::-webkit-scrollbar-track,#cxh-panel .cxh-todo::-webkit-scrollbar-track{background:transparent;}
      #cxh-panel .cxh-body::-webkit-scrollbar-thumb,#cxh-panel .cxh-todo::-webkit-scrollbar-thumb{background:#e5cbb3;border-radius:99px;}
      #cxh-panel .cxh-body::-webkit-scrollbar-thumb:hover,#cxh-panel .cxh-todo::-webkit-scrollbar-thumb:hover{background:#d4ad8a;}

      /* 真昼对话气泡状态栏 */
      #cxh-panel .cxh-status{position:relative;background:linear-gradient(135deg,#fff8ef,#ffefe0);border:1px solid #f3cfa8;
        border-radius:10px;padding:6px 10px;margin-bottom:9px;color:#9a4e1c;font-weight:600;font-size:12.5px;
        box-shadow:0 2px 6px rgba(217,146,76,.08);}
      #cxh-panel .cxh-status::before{content:"";position:absolute;left:18px;top:-5px;width:8px;height:8px;
        background:#fff8ef;border-left:1px solid #f3cfa8;border-top:1px solid #f3cfa8;transform:rotate(45deg);}

      #cxh-panel .cxh-t{font-weight:600;margin:9px 0 5px;color:#3b2e2a;font-size:12.5px;}
      #cxh-panel .cxh-bar{height:8px;background:#f1e4d6;border-radius:99px;overflow:hidden;margin-bottom:4px;}
      #cxh-panel .cxh-bar i{display:block;height:100%;background:linear-gradient(90deg,#f59e0b,#10b981);border-radius:99px;transition:width .3s;}
      #cxh-panel .cxh-prog{font-size:12px;color:#645147;}
      #cxh-panel ul{list-style:none;margin:0;padding:0;}
      #cxh-panel li{padding:2px 0;font-size:12.5px;}
      #cxh-panel .cxh-todo li{cursor:pointer;color:#4a5068;display:flex;align-items:center;justify-content:space-between;gap:4px;padding:4px 2px;border-bottom:1px dashed #f0e3d6;}
      #cxh-panel .cxh-todo li .cxh-item-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;}
      #cxh-panel .cxh-todo li:hover .cxh-item-title{color:#c25e2e;text-decoration:underline;}
      #cxh-panel .cxh-tags{display:inline-flex;gap:3px;flex-shrink:0;font-size:11px;}
      #cxh-panel .cxh-tag{padding:0 5px;border-radius:4px;background:#f5eee6;color:#786356;}
      #cxh-panel .cxh-tag.ok{background:#dcfce7;color:#166534;}
      #cxh-panel .cxh-tag.wait{background:#fef3c7;color:#b45309;}
      #cxh-panel .cxh-filter-row{display:flex;gap:5px;align-items:center;margin:5px 0 6px;}
      #cxh-panel select.cxh-filter{flex:1;padding:4px 6px;border:1px solid #e5cbb3!important;border-radius:7px;font-size:12px;background:rgba(255,255,255,.88)!important;color:#332b28;outline:none;}
      #cxh-panel button.cxh-mini{margin:0;padding:4px 8px;font-size:12px;white-space:nowrap;border:1px solid #dfa06b;background:#fff7ed;color:#b45309;border-radius:7px;cursor:pointer;transition:all .15s;}
      #cxh-panel button.cxh-mini:hover{background:#ea8d42;border-color:#ea8d42;color:#fff;}
      #cxh-panel .cxh-badge{display:inline-block;min-width:17px;padding:0 4px;margin-right:5px;border-radius:99px;background:#e59247;color:#fff;text-align:center;font-size:11px;line-height:16px;}

      /* 模式分段切换器（配色取自真昼校服藏青与领结玫瑰红/焦糖金） */
      #cxh-panel .cxh-seg{display:flex;width:100%;overflow:hidden;background:rgba(246,236,225,.88);padding:3px;border-radius:10px;border:1px solid #ecd5be;margin:4px 0 8px;gap:3px;}
      #cxh-panel .cxh-seg-btn{flex:1 1 0%;min-width:0;border:0!important;background:transparent;color:#786255;padding:6px 4px;border-radius:7px;
        font-size:12px;font-weight:500;cursor:pointer;transition:all .18s;text-align:center;margin:0!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      #cxh-panel .cxh-seg-btn:hover{color:#362925;}
      #cxh-panel .cxh-seg-btn.active-full{background:#fff;color:#4a5068;font-weight:600;box-shadow:0 1px 4px rgba(120,78,42,.1);}
      #cxh-panel .cxh-seg-btn.active-video{background:linear-gradient(135deg,#d97757,#b85664);color:#fff;font-weight:600;box-shadow:0 2px 6px rgba(184,86,100,.3);}

      /* 现代化半透明暖白开关卡片 */
      #cxh-panel .cxh-card{background:rgba(255,250,244,.78);border:1px solid #f0dcc6;border-radius:11px;padding:3px 10px;margin-bottom:8px;}
      #cxh-panel .cxh-sw-row{display:flex!important;align-items:center;justify-content:space-between;padding:6px 0;margin:0;
        border-bottom:1px solid rgba(238,220,202,.65);cursor:pointer;user-select:none;font-size:12.5px;color:#453832;}
      #cxh-panel .cxh-sw-row:last-child{border-bottom:0;}
      #cxh-panel .cxh-sw-row:hover{color:#1c1411;}
      #cxh-panel .cxh-sw-row input[type=checkbox]{position:absolute;opacity:0;width:0;height:0;pointer-events:none;}
      #cxh-panel .cxh-sw{position:relative;display:inline-block;width:34px;height:19px;background:#dccab8;border-radius:99px;
        flex-shrink:0;transition:background .2s;}
      #cxh-panel .cxh-sw::after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;background:#fff;
        border-radius:50%;box-shadow:0 1px 3px rgba(0,0,0,.2);transition:transform .2s;}
      #cxh-panel .cxh-sw-row input:checked + .cxh-sw{background:linear-gradient(135deg,#eea054,#d97706);}
      #cxh-panel .cxh-sw-row input:checked + .cxh-sw::after{transform:translateX(15px);}

      /* 跳转等待时间：步进器 + 滑块 + 快捷预设胶囊 */
      #cxh-panel .cxh-delay-card{background:rgba(255,250,244,.78);border:1px solid #f0dcc6;border-radius:11px;padding:8px 10px;margin-bottom:9px;}
      #cxh-panel .cxh-delay-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:12.5px;color:#453832;}
      #cxh-panel .cxh-stepper{display:inline-flex;align-items:center;background:#fff;border:1px solid #e2c6aa;border-radius:7px;overflow:hidden;}
      #cxh-panel .cxh-step-btn{border:0!important;background:#fff;color:#5c4538;width:24px;height:22px;margin:0!important;padding:0!important;
        font-size:14px;line-height:22px;cursor:pointer;transition:background .15s;text-align:center;}
      #cxh-panel .cxh-step-btn:hover{background:#fff3e4;color:#c25e2e;}
      #cxh-panel .cxh-delay-badge{min-width:44px;text-align:center;font-weight:600;font-size:12px;color:#b45309;
        border-left:1px solid #f0dcc6;border-right:1px solid #f0dcc6;padding:0 6px;line-height:22px;background:#fffaf4;}
      #cxh-panel input.cxh-slider{-webkit-appearance:none;appearance:none;width:100%!important;height:6px!important;border-radius:99px;
        background:#eadACA;outline:none!important;border:0!important;padding:0!important;margin:4px 0 8px!important;cursor:pointer;display:block;}
      #cxh-panel input.cxh-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:16px;height:16px;border-radius:50%;
        background:#e58b3c;border:2px solid #fff;box-shadow:0 1px 4px rgba(180,83,9,.42);cursor:pointer;transition:transform .12s;}
      #cxh-panel input.cxh-slider::-webkit-slider-thumb:hover{transform:scale(1.15);}
      #cxh-panel .cxh-presets{display:flex;gap:5px;justify-content:space-between;}
      #cxh-panel .cxh-preset{flex:1;margin:0!important;padding:2px 0!important;font-size:11px;border-radius:6px;
        border:1px solid #e8d2bc!important;background:rgba(255,255,255,.85);color:#786255;cursor:pointer;text-align:center;transition:all .15s;}
      #cxh-panel .cxh-preset:hover{border-color:#e59a59!important;color:#b45309;}
      #cxh-panel .cxh-preset.active{background:linear-gradient(135deg,#eea054,#d97706);border-color:#d97706!important;color:#fff;font-weight:600;}

      /* 底部操作按钮组 */
      #cxh-panel .cxh-actions{display:flex;gap:8px;margin-top:2px;}
      #cxh-panel .cxh-btn{flex:1;margin:0!important;padding:6px 10px;border-radius:8px;font-size:12.5px;font-weight:500;
        cursor:pointer;transition:all .15s;text-align:center;}
      #cxh-panel .cxh-btn-ghost{border:1px solid #e2c6aa;background:rgba(255,255,255,.85);color:#5c4538;}
      #cxh-panel .cxh-btn-ghost:hover{border-color:#e59247;color:#b45309;background:#fff7ed;}
      #cxh-panel .cxh-btn-primary{border:1px solid #434961;background:linear-gradient(135deg,#5b617a,#3f4459);color:#fff;
        box-shadow:0 2px 6px rgba(63,68,89,.25);}
      #cxh-panel .cxh-btn-primary:hover{filter:brightness(1.08);}
      #cxh-panel .cxh-diag{color:#9c8778;font-size:11px;margin-top:7px;line-height:1.4;}

      /* 真昼头像悬浮球模式 */
      #cxh-ball{position:fixed;z-index:2147483000;width:54px;height:54px;border-radius:50%;
        background:#fff6eb;border:2.5px solid #fff;
        box-shadow:0 5px 18px rgba(168,104,54,.38), 0 0 0 2px #efb069;
        display:flex;align-items:center;justify-content:center;cursor:grab;user-select:none;
        font:11px/1 -apple-system,"Microsoft YaHei",sans-serif;
        transition:transform .22s ease, opacity .22s ease, box-shadow .22s ease;}
      #cxh-ball.cxh-hide{display:none!important;}
      #cxh-ball .cxh-b-inner{width:100%;height:100%;border-radius:50%;overflow:hidden;}
      #cxh-ball .cxh-b-avatar{width:100%;height:100%;object-fit:cover;object-position:center 22%;
        transform:scale(1.12);transform-origin:center 28%;pointer-events:none;display:block;}
      #cxh-ball .cxh-b-txt{position:absolute;bottom:-6px;left:50%;transform:translateX(-50%);
        background:linear-gradient(135deg,#5b617a,#3d4257);color:#fff;font-size:10px;font-weight:700;
        padding:2px 6px;border-radius:99px;border:1.5px solid #fff;white-space:nowrap;box-shadow:0 2px 5px rgba(0,0,0,.2);}
      #cxh-ball.dragging{transition:none!important;cursor:grabbing;opacity:1!important;transform:scale(1.06)!important;}
      #cxh-ball:hover{opacity:1!important;transform:translateX(0) scale(1.07)!important;
        box-shadow:0 7px 22px rgba(168,104,54,.52), 0 0 0 2.5px #e58b3c;}
      #cxh-ball.idle{opacity:.88;}
      #cxh-ball.dock-left{transform:translateX(-32px);opacity:.68;}
      #cxh-ball.dock-right{transform:translateX(32px);opacity:.68;}
      #cxh-ball.alert{box-shadow:0 4px 20px rgba(220,38,38,.6), 0 0 0 2.5px #ef4444!important;
        opacity:1!important;transform:translateX(0)!important;animation:cxh-pulse .95s infinite alternate;}
      #cxh-ball.alert .cxh-b-txt{background:linear-gradient(135deg,#ef4444,#b91c1c);}
      #cxh-ball.done{box-shadow:0 4px 18px rgba(16,185,129,.45), 0 0 0 2px #10b981;}
      #cxh-ball.done .cxh-b-txt{background:linear-gradient(135deg,#10b981,#059669);}
      @keyframes cxh-pulse{from{transform:scale(1);}to{transform:scale(1.1);}}

      /* 隐藏提示气泡 */
      #cxh-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483001;
        background:rgba(54,41,37,.92);color:#fff6eb;padding:8px 16px;border-radius:20px;font:13px/1.4 -apple-system,"Microsoft YaHei",sans-serif;
        box-shadow:0 4px 16px rgba(0,0,0,.25);pointer-events:none;opacity:0;transition:opacity .25s;}
      #cxh-toast.show{opacity:1;}
    `;
    document.head.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'cxh-panel';
    panel.innerHTML = `
      <div class="cxh-head" title="按住可自由拖动面板">
        <div class="cxh-brand">
          <span class="cxh-avatar-wrap"><img class="cxh-avatar" src="${MAHIRU_IMG}" alt="Mahiru" draggable="false"></span>
          <div class="cxh-brand-txt">
            <b>学习助手</b>
            <small>Mahiru Edition · by Mr.Rong</small>
          </div>
        </div>
        <span class="cxh-head-btns">
          <span class="cxh-ibtn" data-act="dock" title="收缩为真昼悬浮球并贴边半隐藏（鼠标移上去自动探头滑出）">贴边</span>
          <span class="cxh-ibtn" data-act="collapse" title="收缩为真昼头像悬浮球">悬浮球</span>
          <span class="cxh-ibtn" data-act="hide" title="完全隐藏界面（按 Alt+H 随时呼出）">✕</span>
        </span>
      </div>
      <div class="cxh-body">
        <div class="cxh-status"></div>
        <div class="cxh-t">课程进度</div>
        <div class="cxh-bar"><i></i></div>
        <div class="cxh-prog"></div>
        <div class="cxh-t">当前页任务点</div>
        <ul class="cxh-jobs"></ul>
        <details open><summary class="cxh-t cxh-todo-title">章节视频 / 测验完成情况</summary>
          <div class="cxh-filter-row">
            <select class="cxh-filter" data-k="todoFilter" title="按视频或章节测验完成情况筛选">
              <option value="todo">全部未完成小节</option>
              <option value="video_todo">🎬 视频未完成</option>
              <option value="quiz_todo">📝 章节测验未完成</option>
              <option value="video_done_quiz_todo">✅ 视频已完 · 仅剩测验</option>
              <option value="done">🎉 已全部完成</option>
              <option value="all">📋 全部小节明细</option>
            </select>
            <button data-act="scan" class="cxh-mini" title="后台扫描各小节的视频与章节测验完成状态">🔄 扫描明细</button>
          </div>
          <ul class="cxh-todo" style="max-height:175px;overflow-y:auto;"></ul>
        </details>
        <div class="cxh-t">刷课模式与设置</div>
        <div class="cxh-seg" role="group" aria-label="刷课模式切换">
          <button type="button" class="cxh-seg-btn" data-act="modeFull" title="依次完成视频与章节测验">📝 完整学习 (含测验)</button>
          <button type="button" class="cxh-seg-btn" data-act="modeVideo" title="先刷完全部视频，自动跳过章节测验">🎬 仅刷视频 (跳测验)</button>
        </div>
        <div class="cxh-card">
          <label class="cxh-sw-row"><span>⏭️ 任务完成自动下一节</span><input type="checkbox" data-k="autoNext"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row"><span>🔄 自动开播 & 未绿重播</span><input type="checkbox" data-k="autoReplay"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row"><span>🔇 默认静音播放（防拦截）</span><input type="checkbox" data-k="muteVideo"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row" title="视频以 1% 音量真实出声，浏览器会把页面当作正在播放音频，最小化到任务栏也不会暂停。开启后会覆盖默认静音，请自行关闭电脑声音。首次需在页面任意点一下。"><span>🔈 最小化增强（1% 音量防暂停）</span><input type="checkbox" data-k="minimizeBoost"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row" title="输出人耳不可闻微音频流 + Web Worker 心跳，防止浏览器冻结后台标签页或拦截下一课视频加载"><span>🌙 后台保活防休眠（防切走停播）</span><input type="checkbox" data-k="bgKeepAlive"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row"><span>🛡️ 阻止切屏 / 失焦暂停</span><input type="checkbox" data-k="preventPause"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row"><span>⚡ 跳过已完成 / 无任务节</span><input type="checkbox" data-k="skipDone"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row"><span>🔔 验证码 / 弹题 / 测验通知</span><input type="checkbox" data-k="notify"><i class="cxh-sw"></i></label>
          <label class="cxh-sw-row"><span>🔊 提醒时播放提示音</span><input type="checkbox" data-k="sound"><i class="cxh-sw"></i></label>
        </div>
        <div class="cxh-delay-card">
          <div class="cxh-delay-top">
            <span>⏱️ 完成后跳转等待</span>
            <span class="cxh-stepper">
              <button type="button" class="cxh-step-btn" data-act="delayDec" title="减少 1 秒">−</button>
              <span class="cxh-delay-badge">5 秒</span>
              <button type="button" class="cxh-step-btn" data-act="delayInc" title="增加 1 秒">+</button>
            </span>
          </div>
          <input type="range" class="cxh-slider" min="1" max="30" step="1" data-k="delay">
          <div class="cxh-presets">
            <button type="button" class="cxh-preset" data-delay="2">2秒</button>
            <button type="button" class="cxh-preset" data-delay="5">5秒</button>
            <button type="button" class="cxh-preset" data-delay="10">10秒</button>
            <button type="button" class="cxh-preset" data-delay="15">15秒</button>
            <button type="button" class="cxh-preset" data-delay="30">30秒</button>
          </div>
        </div>
        <div class="cxh-actions">
          <button type="button" class="cxh-btn cxh-btn-ghost" data-act="test">🔔 测试提醒</button>
          <button type="button" class="cxh-btn cxh-btn-primary" data-act="next">⏭️ 立即下一节</button>
        </div>
        <div class="cxh-diag"></div>
        <div class="cxh-diag" style="margin-top:2px;">提示：悬浮球拖到左右边缘可自动贴边探头；按 <b>Alt+H</b> 完全隐藏/呼出</div>
      </div>`;
    document.body.appendChild(panel);

    const ball = document.createElement('div');
    ball.id = 'cxh-ball';
    ball.innerHTML = `<span class="cxh-b-inner"><img class="cxh-b-avatar" src="${MAHIRU_IMG}" alt="Mahiru" draggable="false"></span><span class="cxh-b-txt">--</span>`;
    document.body.appendChild(ball);

    const toast = document.createElement('div');
    toast.id = 'cxh-toast';
    document.body.appendChild(toast);
    let toastTimer = null;
    function showToast(msg) {
      toast.textContent = msg;
      toast.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
    }

    const $ = (s) => panel.querySelector(s);

    // ---------- 位置计算、悬浮球贴边与显示切换 ----------
    const BALL_SIZE = 54;
    const EDGE_SNAP = 24;

    function placePanel() {
      const pw = panel.offsetWidth || 326;
      const ph = panel.offsetHeight || 420;
      const maxX = Math.max(4, innerWidth - pw - 8);
      const maxY = Math.max(4, innerHeight - ph - 8);
      if (cfg.x != null && cfg.y != null) {
        panel.style.right = panel.style.bottom = 'auto';
        panel.style.left = Math.min(Math.max(4, cfg.x), maxX) + 'px';
        panel.style.top = Math.min(Math.max(4, cfg.y), maxY) + 'px';
      } else {
        panel.style.left = '16px';
        panel.style.top = Math.max(8, innerHeight - ph - 16) + 'px';
      }
    }

    function placeBall() {
      let bx = cfg.bx != null ? cfg.bx : (cfg.x != null ? cfg.x : 16);
      let by = cfg.by != null ? cfg.by : (cfg.y != null ? cfg.y : Math.max(60, innerHeight - 140));
      by = Math.min(Math.max(8, by), Math.max(8, innerHeight - BALL_SIZE - 8));
      if (cfg.dock === 'left') bx = 0;
      else if (cfg.dock === 'right') bx = Math.max(0, innerWidth - BALL_SIZE);
      else bx = Math.min(Math.max(4, bx), Math.max(4, innerWidth - BALL_SIZE - 4));
      ball.style.left = bx + 'px';
      ball.style.top = by + 'px';
      ball.classList.toggle('dock-left', cfg.dock === 'left');
      ball.classList.toggle('dock-right', cfg.dock === 'right');
      ball.classList.toggle('idle', !cfg.dock);
    }

    function syncVisibility() {
      if (cfg.hidden) {
        panel.classList.add('cxh-hide');
        ball.classList.add('cxh-hide');
        return;
      }
      const asBall = !!cfg.collapsed || quizFolded;
      panel.classList.toggle('cxh-hide', asBall);
      ball.classList.toggle('cxh-hide', !asBall);
      if (asBall) placeBall(); else placePanel();
    }

    function collapseToBall(forceDock) {
      const r = panel.getBoundingClientRect();
      if (r.width > 0) {
        const nearRight = (r.left + r.width / 2) > innerWidth / 2;
        if (forceDock) {
          save('dock', nearRight ? 'right' : 'left');
          save('bx', nearRight ? innerWidth - BALL_SIZE : 0);
        } else {
          save('dock', '');
          if (cfg.bx == null || cfg.bx <= 0 || cfg.bx >= innerWidth - BALL_SIZE) {
            const bx = nearRight ? Math.min(innerWidth - BALL_SIZE - 12, r.right - BALL_SIZE) : Math.max(12, r.left);
            save('bx', Math.round(bx));
          }
        }
        if (cfg.by == null || forceDock) {
          save('by', Math.round(Math.min(Math.max(12, r.top + 12), innerHeight - BALL_SIZE - 12)));
        }
      } else if (forceDock) {
        save('dock', 'left');
        save('bx', 0);
      }
      save('collapsed', true);
      syncVisibility();
    }

    function expandFromBall() {
      const br = ball.getBoundingClientRect();
      quizFolded = false;
      save('collapsed', false);
      panel.classList.remove('cxh-hide');
      ball.classList.add('cxh-hide');
      const pw = panel.offsetWidth || 326;
      const ph = panel.offsetHeight || 480;
      if (br.width > 0) {
        const nx = (cfg.dock === 'right' || br.left > innerWidth / 2)
          ? Math.max(8, Math.min(br.right - pw, innerWidth - pw - 8))
          : Math.max(8, Math.min(br.left, innerWidth - pw - 8));
        const ny = Math.max(8, Math.min(br.top, Math.max(8, innerHeight - ph - 8)));
        save('x', Math.round(nx));
        save('y', Math.round(ny));
      }
      placePanel();
    }

    function toggleHidden() {
      save('hidden', !cfg.hidden);
      syncVisibility();
      showToast(cfg.hidden ? '已隐藏学习助手，按 Alt+H 可重新呼出' : '学习助手已显示');
    }

    window.addEventListener('resize', () => syncVisibility());
    window.addEventListener('__cxh_toggle_hide__', toggleHidden);

    syncVisibility();

    // 设置项、模式分段器与跳转等待时间滑块同步
    const syncQuizUI = () => {
      const fullBtn = panel.querySelector('[data-act="modeFull"]');
      const vidBtn = panel.querySelector('[data-act="modeVideo"]');
      if (fullBtn) fullBtn.classList.toggle('active-full', !cfg.skipQuiz);
      if (vidBtn) vidBtn.classList.toggle('active-video', !!cfg.skipQuiz);
    };
    const syncDelayUI = (val) => {
      const v = Math.min(120, Math.max(1, parseInt(val, 10) || DEFAULTS.delay));
      const badge = $('.cxh-delay-badge');
      const slider = $('.cxh-slider');
      if (badge) badge.textContent = `${v} 秒`;
      if (slider) {
        const sv = Math.min(30, v);
        slider.value = sv;
        const pct = (((sv - 1) / 29) * 100).toFixed(1);
        slider.style.background = `linear-gradient(90deg, #e58b3c ${pct}%, #eadaca ${pct}%)`;
      }
      panel.querySelectorAll('.cxh-preset').forEach((b) => {
        b.classList.toggle('active', parseInt(b.dataset.delay, 10) === v);
      });
    };
    const setDelay = (val) => {
      const v = Math.min(120, Math.max(1, parseInt(val, 10) || DEFAULTS.delay));
      save('delay', v);
      syncDelayUI(v);
      tick();
    };

    panel.querySelectorAll('[data-k]').forEach((inp) => {
      const k = inp.dataset.k;
      if (inp.type === 'checkbox') inp.checked = !!cfg[k];
      else inp.value = cfg[k];
      if (inp.type === 'range') {
        inp.addEventListener('input', () => setDelay(inp.value));
      } else {
        inp.addEventListener('change', () => {
          if (inp.type === 'checkbox') save(k, inp.checked);
          else if (inp.tagName === 'SELECT') save(k, inp.value);
          else setDelay(inp.value);
          if (k === 'autoNext' && inp.checked) stopped = false;
          if (k === 'bgKeepAlive' || k === 'autoNext' || k === 'minimizeBoost') syncKeepAlive();
          if (k === 'minimizeBoost' && inp.checked) showToast('已开启最小化增强：视频以 1% 音量播放，请自行关闭电脑声音；如未生效请在页面内点一下');
          if (k === 'notify' && inp.checked) {
            try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* ignore */ }
          }
          tick();
        });
      }
    });
    syncQuizUI();
    syncDelayUI(cfg.delay);

    // 面板按钮 & 小节跳转
    panel.addEventListener('click', (e) => {
      const btnEl = e.target.closest('[data-act], [data-delay]');
      const act = btnEl && btnEl.dataset.act;
      if (btnEl && btnEl.dataset.delay) {
        setDelay(btnEl.dataset.delay);
        return;
      }
      if (act === 'collapse') {
        collapseToBall(false);
      } else if (act === 'dock') {
        collapseToBall(true);
        showToast('已贴边半隐藏，鼠标移到边缘悬浮球即可滑出，点击展开');
      } else if (act === 'hide') {
        save('hidden', true);
        syncVisibility();
        showToast('已完全隐藏学习助手，按 Alt+H 可随时重新呼出');
      } else if (act === 'delayDec') {
        setDelay((cfg.delay || 5) - 1);
      } else if (act === 'delayInc') {
        setDelay((cfg.delay || 5) + 1);
      } else if (act === 'modeFull' || act === 'modeVideo') {
        const nextSkip = act === 'modeVideo';
        if (cfg.skipQuiz !== nextSkip) {
          save('skipQuiz', nextSkip);
          stopped = false;
          doneSince = 0;
          syncQuizUI();
          tick();
        }
      } else if (act === 'toggleQuiz') {
        save('skipQuiz', !cfg.skipQuiz);
        stopped = false;
        doneSince = 0;
        syncQuizUI();
        tick();
      } else if (act === 'test') {
        try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (err) { /* ignore */ }
        alertUser('测试提醒', '如果你看到了这条通知、听到了提示音，说明提醒功能正常');
      } else if (act === 'scan') {
        scanCourseDetails();
      } else if (act === 'next') {
        stopped = false;
        goNext();
        render(ctx.items, null, ctx.tabs, ctx.tIdx);
      }
      const li = e.target.closest('.cxh-todo li[data-idx]');
      if (li) {
        const item = getItems()[+li.dataset.idx];
        if (item) {
          lastAction = Date.now();
          lastJump = null;
          skipKeys.clear();
          jobsInfo = null;
          stopped = false;
          status = '跳转到：' + item.num + ' ' + item.name;
          item.click();
        }
      }
    });

    // 面板头部拖动
    $('.cxh-head').addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.dataset.act) return;
      const r = panel.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const move = (ev) => {
        const nx = Math.min(Math.max(0, ev.clientX - dx), Math.max(0, innerWidth - panel.offsetWidth));
        const ny = Math.min(Math.max(0, ev.clientY - dy), Math.max(0, innerHeight - 44));
        panel.style.right = panel.style.bottom = 'auto';
        panel.style.left = nx + 'px';
        panel.style.top = ny + 'px';
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        const rr = panel.getBoundingClientRect();
        save('x', Math.round(rr.left));
        save('y', Math.round(rr.top));
        // 同步更新悬浮球默认锚点，使收缩时就近出现
        const nearRight = (rr.left + rr.width / 2) > innerWidth / 2;
        const bx = nearRight ? Math.min(innerWidth - BALL_SIZE, rr.right - BALL_SIZE) : Math.max(0, rr.left);
        save('bx', Math.round(bx));
        save('by', Math.round(Math.min(Math.max(8, rr.top), innerHeight - BALL_SIZE - 8)));
        save('dock', bx <= EDGE_SNAP ? 'left' : (bx >= innerWidth - BALL_SIZE - EDGE_SNAP ? 'right' : ''));
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
      e.preventDefault();
    });

    // 悬浮球拖动 + 点击展开 + 靠近左右边缘自动贴边半隐藏
    ball.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const r = ball.getBoundingClientRect();
      // 若处于贴边半隐藏状态，按下时以视觉中心还是实际 left 为准：直接取当前 style.left
      const origX = parseFloat(ball.style.left) || r.left;
      const origY = parseFloat(ball.style.top) || r.top;
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      ball.classList.add('dragging');
      ball.classList.remove('dock-left', 'dock-right');

      const move = (ev) => {
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) moved = true;
        if (!moved) return;
        const nx = Math.min(Math.max(0, origX + (ev.clientX - startX)), Math.max(0, innerWidth - BALL_SIZE));
        const ny = Math.min(Math.max(0, origY + (ev.clientY - startY)), Math.max(0, innerHeight - BALL_SIZE));
        ball.style.left = nx + 'px';
        ball.style.top = ny + 'px';
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        ball.classList.remove('dragging');
        if (!moved) {
          expandFromBall();
          return;
        }
        const curX = parseFloat(ball.style.left) || 0;
        const curY = parseFloat(ball.style.top) || 0;
        let dock = '';
        if (curX <= EDGE_SNAP) dock = 'left';
        else if (curX >= innerWidth - BALL_SIZE - EDGE_SNAP) dock = 'right';
        save('dock', dock);
        save('bx', dock === 'left' ? 0 : (dock === 'right' ? innerWidth - BALL_SIZE : Math.round(curX)));
        save('by', Math.round(curY));
        placeBall();
        if (dock) showToast('悬浮球已贴边半隐藏，鼠标移近自动滑出');
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
      e.preventDefault();
    });

    const setHTML = (el, html) => { if (el.innerHTML !== html) el.innerHTML = html; };

    function render(items, info, tabs, tIdx) {
      setHTML($('.cxh-status'), esc(status));

      const total = items.length;
      const todo = items.map((it, idx) => ({ it, idx })).filter((x) => x.it.pending);
      const points = todo.reduce((s, x) => s + x.it.pending, 0);
      const done = total - todo.length;
      $('.cxh-bar i').style.width = (total ? (done / total) * 100 : 0).toFixed(1) + '%';
      setHTML($('.cxh-prog'), total
        ? `共 <b>${total}</b> 节，已完成 <b>${done}</b> 节，剩余 <b style="color:#ff7a00">${todo.length}</b> 节（${points} 个任务点）`
        : '未读取到课程目录');

      let jobsHTML;
      if (!info) jobsHTML = '<li>加载中…</li>';
      else if (!info.jobs.length) jobsHTML = '<li>本页没有任务点</li>';
      else jobsHTML = info.jobs.map((j) => {
        const skipped = !j.done && cfg.skipQuiz && j.type === '章节测验';
        const icon = j.done ? '✅' : (skipped ? '⏭️' : '⏳');
        return `<li>${icon} ${esc(j.type)}${j.name ? '：' + esc(j.name) : ''}${skipped ? ' <span style="color:#999">(跳过)</span>' : ''}</li>`;
      }).join('');
      setHTML($('.cxh-jobs'), jobsHTML);

      // 汇总各节视频与测验情况 + 下拉筛选渲染
      const enriched = items.map((it, idx) => ({
        it, idx, sum: summarizeEntry(chDetail[normKey(it.key)], it.pending),
      }));
      const matchFilter = (x) => {
        const { it, sum } = x;
        const f = cfg.todoFilter || 'todo';
        if (f === 'all') return true;
        if (f === 'done') return it.pending === 0;
        if (f === 'todo') return it.pending > 0;
        if (it.pending === 0) return false;
        if (!sum.known) return true; // 未扫描的暂保留显示，方便看到或点击扫描
        if (f === 'video_todo') return (sum.vTotal - sum.vDone) > 0 || (sum.oTotal - sum.oDone) > 0;
        if (f === 'quiz_todo') return (sum.qTotal - sum.qDone) > 0;
        if (f === 'video_done_quiz_todo') return (sum.vTotal - sum.vDone) === 0 && (sum.oTotal - sum.oDone) === 0 && (sum.qTotal - sum.qDone) > 0;
        return true;
      };
      const filtered = enriched.filter(matchFilter);
      const knownTodo = enriched.filter((x) => x.it.pending > 0 && x.sum.known);
      const vLeft = knownTodo.reduce((s, x) => s + (x.sum.vTotal - x.sum.vDone), 0);
      const qLeft = knownTodo.reduce((s, x) => s + (x.sum.qTotal - x.sum.qDone), 0);
      const unknownCnt = todo.length - knownTodo.length;
      const summaryExtra = knownTodo.length
        ? `（已识别：视频待完 ${vLeft} · 测验待完 ${qLeft}${unknownCnt > 0 ? ` · ${unknownCnt}节待扫描` : ''}）`
        : (todo.length ? '（点「扫描明细」查看视频/测验分布）' : '');

      setHTML($('.cxh-todo-title'), `章节完成明细（显示 ${filtered.length}/${total}）<span style="font-weight:normal;font-size:11px;color:#666;display:block">${esc(summaryExtra)}</span>`);

      const renderTags = (x) => {
        const { it, sum } = x;
        if (it.pending === 0 && (!sum.known || (sum.vTotal + sum.qTotal + sum.oTotal === 0))) {
          return '<span class="cxh-tags"><span class="cxh-tag ok">✅ 已完</span></span>';
        }
        if (!sum.known) {
          return `<span class="cxh-tags"><span class="cxh-tag wait">待完 ${it.pending}</span></span>`;
        }
        const tags = [];
        if (sum.vTotal > 0) {
          const ok = sum.vDone >= sum.vTotal;
          tags.push(`<span class="cxh-tag ${ok ? 'ok' : 'wait'}">🎬${ok ? '✓' : `${sum.vDone}/${sum.vTotal}`}</span>`);
        }
        if (sum.qTotal > 0) {
          const ok = sum.qDone >= sum.qTotal;
          tags.push(`<span class="cxh-tag ${ok ? 'ok' : 'wait'}">📝${ok ? '✓' : `${sum.qDone}/${sum.qTotal}`}</span>`);
        }
        if (sum.oTotal > 0) {
          const ok = sum.oDone >= sum.oTotal;
          tags.push(`<span class="cxh-tag ${ok ? 'ok' : 'wait'}">📄${ok ? '✓' : `${sum.oDone}/${sum.oTotal}`}</span>`);
        }
        if (!tags.length) {
          tags.push(it.pending ? `<span class="cxh-tag wait">待完 ${it.pending}</span>` : '<span class="cxh-tag ok">无任务</span>');
        }
        return `<span class="cxh-tags">${tags.join('')}</span>`;
      };

      setHTML($('.cxh-todo'), filtered.length
        ? filtered.map((x) => `<li data-idx="${x.idx}" title="${esc(x.it.num + ' ' + x.it.name)}（点击跳转）">
            <span class="cxh-item-title"><span class="cxh-badge" style="background:${x.it.pending ? '#ff9f1a' : '#36b37e'}">${x.it.pending || '✓'}</span>${esc(x.it.num)} ${esc(x.it.name)}${x.it.locked ? ' 🔒' : ''}</span>
            ${renderTags(x)}
          </li>`).join('')
        : '<li style="cursor:default;color:#36b37e;justify-content:center">当前筛选下没有小节 🎉</li>');

      const cur = items.find((i) => i.active);
      setHTML($('.cxh-diag'), esc(`诊断：目录 ${total} 项 · 当前 ${cur ? cur.num || cur.name : '未识别'} · 标签 ${tIdx + 1}/${tabs.length} · 任务点 ${info ? info.jobs.length : '-'}`));

      // 更新真昼头像悬浮球状态（底部胶囊进度数字、验证码/弹题高亮告警）
      const needQuizAnswer = (Date.now() - quizAt) < 4000 && (!info || info.jobs.some((j) => !j.done && j.type !== '章节测验'));
      const curBlock = activeBlocker();
      const hasAlert = needQuizAnswer || !!curBlock;
      ball.classList.toggle('alert', hasAlert);
      ball.classList.toggle('done', !hasAlert && stopped);
      const alertLabel = curBlock ? (/上限/.test(curBlock) ? '❗上限' : '❗验证') : '❗弹题';
      const bTxt = hasAlert ? alertLabel : (stopped ? '🎉完成' : (total ? `${done}/${total}` : '--'));
      setHTML(ball.querySelector('.cxh-b-txt'), esc(bTxt));
      ball.title = `学习助手 · Mahiru Edition（点击展开 · 按住拖动）\n状态：${status}\n进度：${done}/${total} 节`;
    }

    tick();
    startLoop(tick, 2000);
  }
})();
