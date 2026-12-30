/*!
 * Lampa Trackpad for Mac 1.0.0
 * Independent plugin. No requests, analytics, credentials or external dependencies.
 * Supports Lampa scroll containers exposing element.Scroll.shift/position.
 */
(function () {
    'use strict';
    var W = window, D = document;
    var ID = 'lampa_trackpad_mac', VERSION = '1.0.0';
    if (W.LampaTrackpadMac) return;
    if (!/Macintosh|Mac OS X/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1) return;

    var defaults = { enabled: true, vertical: '100', horizontal: '100', inertia: true };
    var config = Object.assign({}, defaults);
    var L, initialized = false, disposed = false, waitTimer, frame = 0, current = null;
    var lastEvent = null, lastWarning = 0;
    var options = { capture: true, passive: false };
    var excluded = 'input,textarea,select,[contenteditable="true"],video,audio,.player,.youtube-player,.keyboard,.simple-keyboard';
    var listeners = [];
    function bind(target, name, fn, opts) {
        target.addEventListener(name, fn, opts);
        listeners.push([target, name, fn, opts]);
    }
    function readConfig() {
        Object.keys(defaults).forEach(function (name) {
            var value = L.Storage.field(ID + '_' + name);
            if (value === undefined || value === null || value === '') value = defaults[name];
            config[name] = typeof defaults[name] === 'boolean'
                ? !(value === false || value === 'false' || value === 0 || value === '0')
                : String(value);
        });
    }
    function multiplier(axis) {
        var n = Number(config[axis === 'x' ? 'horizontal' : 'vertical']);
        return Number.isFinite(n) ? Math.max(.25, Math.min(2.5, n / 100)) : 1;
    }
    function warn(error) {
        if (Date.now() - lastWarning > 5000) {
            lastWarning = Date.now();
            console.warn('[Lampa Trackpad] Прокрутка остановлена:', error);
        }
    }
    function registerSettings() {
        var api = L.SettingsApi;
        api.addComponent({
            component: ID,
            name: 'Trackpad for Mac',
            icon: '<svg width="44" height="44" viewBox="0 0 44 44" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="6" width="36" height="32" rx="6" stroke="currentColor" stroke-width="2.5"/><path d="M22 13v18M18 17l4-4 4 4m-8 10 4 4 4-4M10 22h7m10 0h7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
            after: 'interface'
        });
        var speeds = {'50':'50%','75':'75%','100':'100%','125':'125%','150':'150%','200':'200%'};
        function add(key, type, name, description, values) {
            var param = {name: ID + '_' + key, type: type, default: defaults[key]};
            if (values) param.values = values;
            api.addParam({
                component: ID, param: param, field: {name: name, description: description},
                onChange: function () { finish(false); readConfig(); }
            });
        }
        add('enabled','trigger','Улучшенная прокрутка','Жесты двумя пальцами и колесо мыши.');
        add('vertical','select','Вертикальная чувствительность','100% — исходный масштаб движения.',speeds);
        add('horizontal','select','Горизонтальная чувствительность','Прокрутка ряда карточек под курсором.',speeds);
        add('inertia','trigger','Плавное затухание','Сглаживает поток wheel-событий; естественная инерция macOS сохраняется и при выключении.');
    }
    function elementOf(target) {
        return target && (target.nodeType === 1 ? target : target.parentElement);
    }
    function validRoot(root) {
        return root && root.isConnected && root.Scroll &&
            typeof root.Scroll.shift === 'function' && typeof root.Scroll.position === 'function';
    }
    function axisOf(root) {
        return root.classList.contains('scroll--horizontal') ? 'x' : 'y';
    }
    function pickRoot(target, axis) {
        var node = target;
        while (node && node !== D.documentElement) {
            if (node.classList.contains('scroll') && axisOf(node) === axis && validRoot(node)) return node;
            node = node.parentElement;
        }
        // Also allow a horizontal gesture over the title of a catalog row.
        if (axis === 'x') {
            var row = target.closest('.items-line');
            var root = row && row.querySelector('.scroll.scroll--horizontal');
            if (validRoot(root)) return root;
        }
        return null;
    }
    function normalize(e) {
        var x = Number(e.deltaX), y = Number(e.deltaY);
        if (!Number.isFinite(x)) x = -(Number(e.wheelDeltaX) || 0);
        if (!Number.isFinite(y)) y = Number.isFinite(Number(e.wheelDeltaY)) ? -Number(e.wheelDeltaY) : (x ? 0 : -(Number(e.wheelDelta) || 0));
        var mode = e.deltaMode || 0;
        if (mode === 1) { x *= 16; y *= 16; }
        if (mode === 2) { x *= W.innerWidth; y *= W.innerHeight; }
        if (e.shiftKey && Math.abs(x) < 1) { x = y; y = 0; }
        return {x:x, y:y};
    }
    function isTv() {
        return !L.Platform || typeof L.Platform.screen !== 'function' || L.Platform.screen('tv');
    }
    function position(s) {
        return s.tv ? -Number(s.scroll.position()) :
            s.root[s.axis === 'x' ? 'scrollLeft' : 'scrollTop'];
    }
    function visibleCard(s) {
        // Only catalog cards: hover:touch is Lampa's own non-click selection event.
        // It updates active/last indices used by catalog paging and row loading.
        var rootRect = s.root.getBoundingClientRect();
        var left = Math.max(0, rootRect.left), right = Math.min(W.innerWidth, rootRect.right);
        var top = Math.max(0, rootRect.top), bottom = Math.min(W.innerHeight, rootRect.bottom);
        if (right <= left || bottom <= top) return null;
        var cards = s.root.querySelectorAll('.card.selector,.card-more.selector');
        var best = null, score = Infinity;
        for (var i = 0; i < cards.length; i++) {
            var c = cards[i], r = c.getBoundingClientRect();
            var overlapX = Math.min(right,r.right) - Math.max(left,r.left);
            var overlapY = Math.min(bottom,r.bottom) - Math.max(top,r.top);
            if (overlapX < Math.min(20,r.width/2) || overlapY < Math.min(20,r.height/2)) continue;
            if (r.width < 1 || r.height < 1 || c.classList.contains('hide')) continue;
            var dx = Math.abs((r.left+r.right)/2-(left+right)/2);
            var dy = Math.abs((r.top+r.bottom)/2-(top+bottom)/2);
            var n = s.axis === 'x' ? dx + dy*.25 : dy + dx*.25;
            if (n < score) { score=n; best=c; }
        }
        return best;
    }
    function notify(s, end) {
        if (!validRoot(s.root)) return;
        try {
            // Mobile/native mode has its own scroll/animation callbacks.
            if (!s.tv) return;
            var card = visibleCard(s);
            if (card && card !== s.lastCard && L.Utils && typeof L.Utils.trigger === 'function') {
                s.lastCard = card;
                L.Utils.trigger(card,'hover:touch');
            }
            if (typeof s.scroll.onScroll === 'function') s.scroll.onScroll(position(s));
            else if (L.Layer && typeof L.Layer.visible === 'function') L.Layer.visible(s.root);
            if (typeof s.scroll.onEnd === 'function' && typeof s.scroll.isEnd === 'function' && s.scroll.isEnd()) {
                s.scroll.onEnd();
            }
            if (end && typeof s.scroll.onAnimateEnd === 'function') s.scroll.onAnimateEnd();
        } catch (e) { warn(e); }
    }
    function finish(notifyEnd) {
        if (frame) W.cancelAnimationFrame(frame);
        frame = 0;
        var s = current;
        current = null;
        if (s && notifyEnd && s.moved) notify(s, true);
    }
    function createSession(root, axis, now) {
        var s = {
            root: root, scroll: root.Scroll, axis: axis, tv: isTv(),
            pending: 0, lastInput: now, lastFrame: now, lastNotify: now,
            lastEdge: now, lastCard: null, moved: false
        };
        // If a remote-control animation was interrupted, begin at its visible offset.
        if (s.tv && typeof s.scroll.animated === 'function' && s.scroll.animated()) {
            try {
                var body = root.querySelector('.scroll__body');
                var transform = body && W.getComputedStyle(body).transform;
                if (transform && transform !== 'none' && W.DOMMatrixReadOnly) {
                    var matrix = new W.DOMMatrixReadOnly(transform);
                    var visible = axis === 'x' ? matrix.m41 : matrix.m42;
                    var diff = s.scroll.position() - visible;
                    if (Math.abs(diff) > 1) s.scroll.shift(diff);
                }
            } catch (_) {}
        }
        return s;
    }
    function tick(now) {
        frame = 0;
        var s = current;
        if (!s || !config.enabled || !validRoot(s.root) || s.root.Scroll !== s.scroll) { finish(false); return; }
        if (!s.root.getClientRects().length) { finish(false); return; }
        var dt = Math.max(1,Math.min(50,now-s.lastFrame));
        s.lastFrame = now;
        var amount = s.pending;
        if (config.inertia && Math.abs(amount) > .5) amount *= 1-Math.exp(-dt/32);
        if (Math.abs(s.pending) < .24) amount = s.pending;
        s.pending -= amount;
        try {
            var before = position(s);
            if (Math.abs(amount) > .01) {
                if (s.tv) s.scroll.shift(amount);
                else s.root[s.axis === 'x' ? 'scrollLeft' : 'scrollTop'] = before + amount;
            }
            var moved = Math.abs(position(s)-before) > .01;
            if (moved) s.moved = true;
            if (now-s.lastNotify >= 110 && (s.moved || Math.abs(amount) > .5)) {
                notify(s, false);
                s.lastNotify = now;
            }
            // Let catalog rows append lazily at the current boundary, without accumulating overshoot.
            if (!moved && Math.abs(amount) > 1) {
                s.pending = 0;
                if (now-s.lastEdge >= 240) {
                    s.lastEdge = now;
                    notify(s,true);
                }
            }
        } catch (e) { warn(e); finish(false); return; }
        if (current !== s) return;
        if (Math.abs(s.pending) >= .02 || now-s.lastInput < 140) frame = W.requestAnimationFrame(tick);
        else finish(true);
    }
    function onWheel(e) {
        if (!config.enabled || disposed || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
        var target = elementOf(e.target);
        if (!target || target.closest(excluded)) { finish(false); return; }
        if (D.fullscreenElement || D.webkitFullscreenElement) { finish(false); return; }
        // Do not steal a wheel event from a non-Lampa native scrolling panel nested within a Lampa scroller.
        var d = normalize(e);
        if (!d.x && !d.y) return;
        var now = W.performance.now();
        var axis = Math.abs(d.x) > Math.abs(d.y) ? 'x' : 'y';
        var root = pickRoot(target,axis);
        // Keep one dominant axis within a single two-finger gesture, ignoring small diagonal jitter.
        if (current && now-current.lastInput < 110 && validRoot(current.root)) {
            var prev = current.axis, next = prev === 'x' ? 'y' : 'x';
            if (Math.abs(d[prev]) >= Math.abs(d[next])*.45 && pickRoot(target,prev) === current.root) {
                axis = prev; root = current.root;
            }
        }
        if (!root || (!e.cancelable && !isTv())) return;
        for (var node = target; node && node !== root && !node.classList.contains('scroll'); node=node.parentElement) {
            var css = W.getComputedStyle(node);
            if (axis === 'y' && /auto|scroll/.test(css.overflowY) && node.scrollHeight > node.clientHeight+1) return;
            if (axis === 'x' && /auto|scroll/.test(css.overflowX) && node.scrollWidth > node.clientWidth+1) return;
        }
        if (e.cancelable) e.preventDefault();
        e.stopImmediatePropagation();
        // Some WebKit versions dispatch wheel and legacy mousewheel for the same gesture.
        if (lastEvent && lastEvent.type !== e.type && now-lastEvent.time < 12 &&
            lastEvent.root === root && Math.sign(lastEvent.delta) === Math.sign(d[axis])) return;
        lastEvent = {type:e.type,time:now,root:root,delta:d[axis]};
        if (!current || current.root !== root || current.axis !== axis || now-current.lastInput > 220) {
            finish(true);
            if (!validRoot(root)) return;
            current = createSession(root,axis,now);
        }
        var delta = Math.max(-1200, Math.min(1200,d[axis]*multiplier(axis)));
        if (current.pending*delta < 0) current.pending = 0;
        current.pending = Math.max(-1600,Math.min(1600,current.pending+delta));
        current.lastInput = now;
        if (!frame) frame = W.requestAnimationFrame(tick);
    }
    function onInterrupt() { finish(true); lastEvent = null; }
    function initialize() {
        if (initialized || disposed) return;
        L = W.Lampa;
        if (!L || !L.Storage || !L.SettingsApi || typeof L.Storage.field !== 'function') {
            waitTimer = W.setTimeout(initialize,300);
            return;
        }
        try {
            registerSettings(); readConfig();
            bind(W,'wheel',onWheel,options);
            bind(W,'mousewheel',onWheel,options);
            bind(W,'keydown',onInterrupt,true);
            bind(W,'pointerdown',onInterrupt,true);
            bind(W,'blur',onInterrupt,true);
            bind(D,'visibilitychange',onInterrupt,true);
            initialized = true;
            console.info('[Lampa Trackpad] v'+VERSION+' — ready');
        } catch (e) { warn(e); }
    }
    W.LampaTrackpadMac = {
        version: VERSION,
        status: function () {
            return {ready:initialized,enabled:config.enabled,settings:Object.assign({},config),
                supportedScrolls:Array.from(D.querySelectorAll('.scroll')).filter(validRoot).length};
        },
        disable: function () { finish(false); config.enabled=false; if (L && L.Storage) L.Storage.set(ID+'_enabled',false); },
        enable: function () { config.enabled=true; if (L && L.Storage) L.Storage.set(ID+'_enabled',true); },
        destroy: function () {
            disposed=true; finish(false); W.clearTimeout(waitTimer);
            listeners.forEach(function (a) { a[0].removeEventListener(a[1],a[2],a[3]); });
            if (L && L.SettingsApi && L.SettingsApi.removeComponent) L.SettingsApi.removeComponent(ID);
            delete W.LampaTrackpadMac;
        }
    };
    initialize();
})();
