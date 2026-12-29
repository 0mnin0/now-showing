// The stopped clock.
//
// This file runs inside the page, before any of the page's own scripts, in every frame.
// While the clock is frozen, nothing on the page moves on its own: performance.now, Date,
// requestAnimationFrame, timers, CSS and Web Animations, SVG animations and <video> all wait.
// `__ns.advance(ms)` and `__ns.frame()` move all of them forward by exactly the same amount.
//
// It is plain browser JavaScript, injected as text. It is not imported by Node.
(() => {
  if (window.__ns) return;
  const boot = window.__nsBoot || {};
  try { delete window.__nsBoot; } catch { /* the page may have locked it, nothing depends on it */ }

  // --- originals, kept before the page can touch them -------------------------------------
  const realNow = performance.now.bind(performance);
  const RealDate = Date;
  const realDateNow = Date.now.bind(Date);
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCaf = window.cancelAnimationFrame.bind(window);
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  const channel = new MessageChannel();
  const waiting = [];
  channel.port1.onmessage = () => { const next = waiting.shift(); if (next) next(); };
  // One turn of the event loop, so promises the page resolved in a callback can run.
  const channelTurn = () => new Promise((resolve) => { waiting.push(resolve); channel.port2.postMessage(0); });

  // --- state ------------------------------------------------------------------------------
  let frozen = false;
  let virtual = 0;        // what performance.now() returns while frozen
  let dateOffset = 0;     // Date.now() = dateOffset + virtual while frozen
  let lastId = 1e6;       // far away from the browser's own ids
  let nesting = 0;        // timer nesting level, for the 4 ms rule browsers apply
  const frames = new Map();
  const timers = new Map();
  const roots = new Set([document]);
  const notes = { workers: 0, offscreenCanvas: 0, liveStreams: 0, lateVideoSeeks: 0 };

  const now = () => (frozen ? virtual : realNow());
  const dateNow = () => (frozen ? Math.floor(dateOffset + virtual) : realDateNow());

  // --- time -------------------------------------------------------------------------------
  performance.now = now;
  window.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(target, args.length ? args : [dateNow()], newTarget === window.Date ? target : newTarget);
    },
    apply() { return new RealDate(dateNow()).toString(); },
    get(target, key) { return key === 'now' ? dateNow : Reflect.get(target, key); },
  });
  const stamp = Object.getOwnPropertyDescriptor(Event.prototype, 'timeStamp');
  Object.defineProperty(Event.prototype, 'timeStamp', {
    ...stamp, get() { return frozen ? virtual : stamp.get.call(this); },
  });

  // --- requestAnimationFrame --------------------------------------------------------------
  const armFrame = (id) => {
    const entry = frames.get(id);
    entry.native = nativeRaf((time) => {
      if (frozen || !frames.delete(id)) return;
      entry.callback(time);
    });
  };
  window.requestAnimationFrame = (callback) => {
    if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame needs a function');
    const id = ++lastId;
    frames.set(id, { callback, native: null });
    if (!frozen) armFrame(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    const entry = frames.get(id);
    if (!entry) return;
    if (entry.native) nativeCaf(entry.native);
    frames.delete(id);
  };

  // --- timers -----------------------------------------------------------------------------
  const armTimer = (id) => {
    const timer = timers.get(id);
    if (!timer) return;
    timer.native = nativeSetTimeout(() => {
      if (frozen) return;
      fire(id);
      if (timers.has(id)) armTimer(id);
    }, Math.max(0, timer.at - realNow()));
  };
  const addTimer = (callback, delay, args, repeat) => {
    const id = ++lastId;
    const level = nesting + 1;
    let ms = Math.max(Number(delay) || 0, 0);
    if (repeat || level > 5) ms = Math.max(ms, 4);
    timers.set(id, { callback, at: now() + ms, ms, args, repeat, level, native: null });
    if (!frozen) armTimer(id);
    return id;
  };
  const fire = (id) => {
    const timer = timers.get(id);
    if (!timer) return;
    // A busy page falls behind with its intervals. Browsers drop the missed turns, so does this.
    if (timer.repeat) timer.at = Math.max(timer.at + timer.ms, now()); else timers.delete(id);
    nesting = timer.level;
    try {
      if (typeof timer.callback === 'function') timer.callback.apply(window, timer.args);
      else (0, eval)(String(timer.callback));
    } catch (error) { console.error(error); }
    nesting = 0;
  };
  const clearTimer = (id) => {
    const timer = timers.get(id);
    if (!timer) { nativeClearTimeout(id); nativeClearInterval(id); return; }
    nativeClearTimeout(timer.native);
    timers.delete(id);
  };
  window.setTimeout = (callback, ms, ...args) => addTimer(callback, ms, args, false);
  window.setInterval = (callback, ms, ...args) => addTimer(callback, ms, args, true);
  window.clearTimeout = clearTimer;
  window.clearInterval = clearTimer;
  if (window.requestIdleCallback) {
    window.requestIdleCallback = (callback) =>
      addTimer(() => callback({ didTimeout: false, timeRemaining: () => 10 }), 1, [], false);
    window.cancelIdleCallback = clearTimer;
  }

  // --- shadow trees: document.getAnimations() and querySelectorAll() do not look inside -----
  const nativeAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(init) {
    const root = nativeAttachShadow.call(this, init);
    roots.add(root);
    watchVideos(root);
    return root;
  };
  const all = (selector) => {
    const found = [];
    for (const root of roots) {
      if (root === document || root.host.isConnected) found.push(...root.querySelectorAll(selector));
    }
    return found;
  };

  // --- CSS animations, CSS transitions, Web Animations --------------------------------------
  // Known animations are paused; `running` says whether the page wants them to move.
  const known = new WeakMap();
  const nativeAnimation = {};
  for (const name of ['play', 'pause', 'reverse', 'cancel', 'finish']) nativeAnimation[name] = Animation.prototype[name];
  const isOurs = (animation) => !animation.timeline || animation.timeline === document.timeline;
  const silently = (name, animation) => { try { nativeAnimation[name].call(animation); } catch { /* idle or endless */ } };
  Animation.prototype.play = function play() {
    if (!frozen || !isOurs(this)) return nativeAnimation.play.call(this);
    nativeAnimation.play.call(this);              // rewinds a finished animation, as the page expects
    silently('pause', this);
    known.set(this, { running: true });
  };
  Animation.prototype.reverse = function reverse() {
    if (!frozen || !isOurs(this)) return nativeAnimation.reverse.call(this);
    nativeAnimation.reverse.call(this);
    silently('pause', this);
    known.set(this, { running: true });
  };
  Animation.prototype.pause = function pause() {
    known.set(this, { running: false });
    return nativeAnimation.pause.call(this);
  };
  const allAnimations = () => {
    const found = new Set();
    for (const root of roots) {
      if (root === document || root.host.isConnected) for (const animation of root.getAnimations()) found.add(animation);
    }
    return [...found].filter(isOurs);
  };
  // Takes over animations that started since the last look. The browser has already let them run
  // for a few real milliseconds, so they are put back to their first moment.
  const adopt = (rewind) => {
    let fresh = 0;
    for (const animation of allAnimations()) {
      if (known.has(animation)) continue;
      const running = animation.playState === 'running' || animation.pending;
      known.set(animation, { running });
      if (!running) continue;
      const time = animation.currentTime;
      silently('pause', animation);
      // Setting the time also ends the short wait before a pause takes effect.
      animation.currentTime = rewind && animation.playbackRate > 0 ? 0 : time;
      fresh++;
    }
    return fresh;
  };
  const stepAnimations = (ms) => {
    for (const animation of allAnimations()) {
      const state = known.get(animation);
      if (!state) continue;
      if (animation.playState === 'running') {   // e.g. CSS animation-play-state switched back on
        state.running = true;
        silently('pause', animation);
      }
      if (!state.running) continue;
      try {
        const time = (animation.currentTime || 0) + ms * animation.playbackRate;
        const end = animation.effect ? animation.effect.getComputedTiming().endTime : Infinity;
        if (animation.playbackRate < 0 ? time <= 0 : time >= end) {
          state.running = false;
          nativeAnimation.finish.call(animation);
        } else {
          animation.currentTime = time;
        }
      } catch (error) { console.error(error); }
    }
  };

  // --- SVG animations (SMIL) ----------------------------------------------------------------
  const svgTime = new WeakMap();
  const stepSvg = (ms) => {
    for (const svg of all('svg')) {
      if (svg.ownerSVGElement || !svg.querySelector('animate,animateTransform,animateMotion,set')) continue;
      if (!svgTime.has(svg)) { svg.pauseAnimations(); svgTime.set(svg, frozenFromStart ? 0 : svg.getCurrentTime()); }
      const time = svgTime.get(svg) + ms / 1000;
      svgTime.set(svg, time);
      svg.setCurrentTime(time);
    }
  };

  // --- video --------------------------------------------------------------------------------
  const media = HTMLMediaElement.prototype;
  const nativePlay = media.play;
  const nativePause = media.pause;
  const films = new WeakMap();   // video -> { wants, time, ended }
  const film = (video) => {
    if (!films.has(video)) films.set(video, { wants: false, time: null, ended: false });
    return films.get(video);
  };
  media.play = function play() {
    if (!frozen) { film(this).wants = true; return nativePlay.call(this); }
    const state = film(this);
    if (!state.wants) {
      state.wants = true;
      if (state.ended) { state.ended = false; state.time = 0; }
      queueMicrotask(() => { this.dispatchEvent(new Event('play')); this.dispatchEvent(new Event('playing')); });
    }
    return Promise.resolve();
  };
  media.pause = function pause() {
    const state = film(this);
    const wanted = state.wants;
    state.wants = false;
    nativePause.call(this);
    if (frozen && wanted) queueMicrotask(() => this.dispatchEvent(new Event('pause')));
  };
  const holdVideos = () => {
    for (const video of all('video')) {
      if (video.paused) continue;
      const state = film(video);
      state.wants = true;
      nativePause.call(video);
      if (state.time === null) state.time = frozenFromStart ? 0 : video.currentTime;
    }
  };
  // Autoplay starts by itself; without this a short video could be over before the first step.
  const watchVideos = (root) => root.addEventListener('play', (event) => { if (frozen && event.isTrusted) holdVideos(); }, true);
  roots.forEach(watchVideos);
  const stepVideos = (ms) => {
    const seeks = [];
    for (const video of all('video')) {
      const state = film(video);
      if (!state.wants || video.readyState < 1) continue;
      if (video.srcObject || video.duration === Infinity) { notes.liveStreams++; continue; }
      if (!(video.duration > 0)) continue;
      // The page may have jumped somewhere else in the video.
      if (state.time === null || (state.set !== undefined && Math.abs(video.currentTime - state.set) > 0.05)) state.time = video.currentTime;
      let time = state.time + (ms / 1000) * (video.playbackRate || 1);
      if (time >= video.duration) {
        if (video.loop) time %= video.duration;
        else { time = video.duration; state.wants = false; state.ended = true; }   // Chrome fires "ended" for this seek
      }
      state.time = time;
      // WebM files round their timestamps to whole milliseconds. One millisecond further on, the
      // picture that belongs to this moment has always begun.
      state.set = state.ended ? time : Math.min(time + 0.001, video.duration);
      seeks.push(new Promise((resolve) => {
        const done = () => { nativeClearTimeout(timeout); video.removeEventListener('seeked', done); resolve(); };
        const timeout = nativeSetTimeout(() => { notes.lateVideoSeeks++; done(); }, 3000);
        video.addEventListener('seeked', done);
        video.currentTime = state.set;
      }));
    }
    return Promise.all(seeks);
  };

  // --- things this clock cannot reach; counted so the tool can say so -------------------------
  for (const name of ['Worker', 'SharedWorker']) {
    if (!window[name]) continue;
    window[name] = new Proxy(window[name], {
      construct(target, args, newTarget) { notes.workers++; return Reflect.construct(target, args, newTarget); },
    });
  }
  if (window.HTMLCanvasElement && HTMLCanvasElement.prototype.transferControlToOffscreen) {
    const native = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = function transferControlToOffscreen() {
      notes.offscreenCanvas++;
      return native.call(this);
    };
  }

  // --- the page's dice --------------------------------------------------------------------------
  // A scene that is interrupted and resumed must roll the same numbers again.
  if (boot.seed !== undefined) {
    let a = boot.seed >>> 0;
    Math.random = () => {            // mulberry32
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // One real frame of the browser, waited for until everything it sets off has run: scroll and resize
  // handlers, and last the callbacks of all IntersectionObservers. Those come as a task some time
  // after the frame. A fresh observer of our own is told last, so when it is, all others have been.
  // Frames that are never drawn (hidden iframes) must not block forever.
  const Observer = window.IntersectionObserver;
  const realFrame = () => new Promise((resolve) => {
    let observer;
    const done = () => { nativeClearTimeout(timeout); observer.disconnect(); resolve(); };
    const timeout = nativeSetTimeout(done, document.hidden || window !== window.top ? 100 : 30000);
    observer = new Observer(done);
    observer.observe(document.documentElement);
  }).then(channelTurn);
  let frozenFromStart = false;

  const api = {
    get frozen() { return frozen; },
    now,
    notes,
    freeze() {
      if (frozen) return;
      virtual = realNow();
      dateOffset = realDateNow() - virtual;
      frozen = true;
      for (const timer of timers.values()) {
        nativeClearTimeout(timer.native);
        timer.at = Math.max(timer.at, virtual + 0.001);      // overdue ones come first after the stop
      }
      for (const entry of frames.values()) if (entry.native) { nativeCaf(entry.native); entry.native = null; }
      holdVideos();
      adopt(false);
    },
    // A step has two halves. `advance` moves time: timers, animations, videos. Then the camera may
    // scroll or move the mouse. `frame` does what a browser does in one frame after that: scroll
    // handlers and observers first, then the page's requestAnimationFrame callbacks. This order
    // keeps scripts that follow the scroll position in step with it, and makes every run the same.
    async advance(ms) {
      const end = virtual + ms;
      adopt(true);                             // started between two steps, so it starts now
      for (let guard = 0; guard < 5000; guard++) {
        let next = null;
        for (const [id, timer] of timers) if (timer.at <= end && (next === null || timer.at < timers.get(next).at)) next = id;
        if (next === null) break;
        virtual = Math.max(virtual, timers.get(next).at);
        fire(next);
        await channelTurn();
      }
      virtual = end;
      holdVideos();
      stepAnimations(ms);
      stepSvg(ms);
      await stepVideos(ms);
    },
    async frame() {
      await realFrame();
      adopt(true);
      const queue = [...frames];
      for (const [id, entry] of queue) {
        if (!frames.delete(id)) continue;      // cancelled by an earlier callback in this frame
        try { entry.callback(virtual); } catch (error) { console.error(error); }
      }
      adopt(true);
      await channelTurn();
      return { frames: queue.length, timers: timers.size, now: virtual };
    },
    // Lets the browser draw, and holds anything that started because of the drawing
    // (IntersectionObserver callbacks, scroll handlers, ...).
    async paint() {
      // The first frame may start something, and what it starts may start something again.
      for (let i = 0; i < 6; i++) {
        await realFrame();
        if (!api.hold() && i > 0) break;
      }
    },
    hold() {
      holdVideos();
      return adopt(true);
    },
  };
  Object.defineProperty(window, '__ns', { value: api, enumerable: false });

  if (boot.frozen) {
    frozenFromStart = true;
    virtual = 100;                 // not 0: some pages treat a start time of 0 as "not started"
    dateOffset = (boot.date || realDateNow()) - virtual;
    frozen = true;
  }
})();
