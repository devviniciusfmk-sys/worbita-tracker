(function () {
  'use strict';
  var tag = document.currentScript, key = tag && tag.dataset.site;
  if (!key || window.__lowTicketTracker) return;
  window.__lowTicketTracker = true;
  var endpoint = tag.dataset.endpoint || new URL('collect', tag.src).href;
  var granted = tag.dataset.consent === 'granted', version = tag.dataset.consentVersion || 'local-v1';
  var domains = ['pay.hotmart.com', 'pay.cakto.com.br', 'pay.kirvano.com'], selectors = ['[data-track]'];
  var fields = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'src', 'sck', 'fbclid', 'gclid', 'ad_id'];
  var q = [], busy = false, failures = 0, retryAt = 0, state, maxScroll = 0, seen = {}, routeStart = Date.now();
  var storeKey = 'lt:' + key, originals = new WeakMap(), decorated = new Map();
  var memVisitor, memSession;
  function id() { return crypto.randomUUID(); }
  function get(storage, k) { try { return storage.getItem(k); } catch (_) { return null; } }
  function set(storage, k, value) { try { value === null ? storage.removeItem(k) : storage.setItem(k, value); } catch (_) {} }
  function utms() { var u = new URL(location.href), p = {}; fields.forEach(function (k) { var v = u.searchParams.get(k); if (v) p[k] = v.slice(0, 200); }); return p; }
  function safeURL(href, withUTM) {
    try { var u = new URL(href, location.href), out = new URL(u.origin + u.pathname); if (withUTM) fields.forEach(function (k) { var v = u.searchParams.get(k); if (v) out.searchParams.set(k, v.slice(0, 200)); }); return out.href; } catch (_) { return ''; }
  }
  function profile() {
    var round = function (n) { return Math.round(n / 4) * 4; };
    return { language: navigator.language, screen_size: round(screen.width) + 'x' + round(screen.height),
      touch: navigator.maxTouchPoints > 1 };
  }
  function identity() {
    if (!granted) return { consent: false };
    var now = Date.now(), s;
    try { s = JSON.parse(get(sessionStorage, storeKey + ':sid')); } catch (_) {}
    s = s || memSession;
    var v; try { v = JSON.parse(get(localStorage, storeKey + ':vid')); } catch (_) {}
    v = v || memVisitor;
    if (!v || now - v.at > 365 * 86400000) v = { id: id(), at: now, utm: utms() };
    memVisitor = v; set(localStorage, storeKey + ':vid', JSON.stringify(v));
    if (!s || now - s.at >= 1800000) s = { id: id(), utm: utms() };
    s.at = now; memSession = s; set(sessionStorage, storeKey + ':sid', JSON.stringify(s));
    return { consent: true, consent_version: version, vid: v.id, sid: s.id, utm: s.utm, url: safeURL(location.href, true), referrer: document.referrer, device: innerWidth < 768 ? 'mobile' : 'desktop', profile: profile() };
  }
  function emit(name, props) {
    state = identity();
    var event = { name: name, event_id: id(), ts: new Date().toISOString() };
    if (granted) { event.url = safeURL(location.href, true); event.props = props || {}; }
    q.push({ state: state, event: event }); if (q.length > 100) q.shift(); if (q.length >= 10) flush(false);
  }
  function flush(exit) {
    if (busy || !q.length || (!exit && Date.now() < retryAt)) return;
    var first = q[0], n = 0;
    while (n < 10 && n < q.length && q[n].state.sid === first.state.sid && q[n].state.consent === first.state.consent) n++;
    var items = q.splice(0, n), body = Object.assign({site_key: key}, first.state, { events: items.map(function (x) { return x.event; }) });
    var data = JSON.stringify(body);
    if (exit && navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([data], {type: 'text/plain;charset=UTF-8'}))) { if (q.length) flush(true); return; }
    busy = true;
    fetch(endpoint, { method: 'POST', mode: 'cors', credentials: 'omit', keepalive: true, headers: {'Content-Type': 'application/json'}, body: data }).then(function (r) {
      if (!r.ok) { if (r.status === 429 || r.status >= 500) throw new Error('retry'); return; }
      failures = 0; retryAt = 0;
    }).catch(function () { if (first.state.consent === granted) q = items.concat(q).slice(0, 100); failures++; retryAt = Date.now() + Math.min(60000, 2000 * Math.pow(2, failures)); }).finally(function () { busy = false; });
  }
  function platform(a) { try { var u = new URL(a.href); if (domains.indexOf(u.hostname) < 0 || u.protocol !== 'https:') return ''; return u.hostname.indexOf('hotmart') >= 0 ? 'hotmart' : u.hostname.indexOf('cakto') >= 0 ? 'cakto' : 'kirvano'; } catch (_) { return ''; } }
  function decorate(a) {
    var p = platform(a); if (!p) return '';
    var last = decorated.get(a), original = originals.get(a);
    if (!original || (last && a.href !== last)) { original = a.href; originals.set(a, original); }
    if (!granted) { a.href = original; decorated.delete(a); return p; }
    state = identity(); var u = new URL(original), k = p === 'kirvano' ? 'src' : 'sck', previous = u.searchParams.get(k);
    u.searchParams.set(k, previous ? previous + '|sid_' + state.sid : state.sid);
    Object.keys(state.utm).forEach(function (f) { if (f !== k && f !== 'ad_id' && !u.searchParams.has(f)) u.searchParams.set(f, state.utm[f]); });
    a.href = u.href; decorated.set(a, a.href); return p;
  }
  function scan() { document.querySelectorAll('a[href]').forEach(decorate); }
  function targetInfo(el) {
    var safe = el.closest('a,button,[data-track]');
    return { selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id.slice(0, 50) : ''), text: safe && !safe.querySelector('input,textarea,select,[contenteditable]') ? (safe.textContent || '').trim().slice(0, 60) : '' };
  }
  document.addEventListener('click', function (e) {
    var el = e.target instanceof Element ? e.target : null; if (!el) return;
    var a = el.closest('a[href]'), p = a ? decorate(a) : '', info = targetInfo(el);
    info.x = Math.round(100 * e.pageX / Math.max(1, document.documentElement.scrollWidth)); info.y = Math.round(100 * e.pageY / Math.max(1, document.documentElement.scrollHeight)); info.viewport = innerWidth;
    if (a) info.href = safeURL(a.href, false);
    emit('click', info);
    var cta = false; selectors.forEach(function (s) { try { if (el.closest(s)) cta = true; } catch (_) {} });
    if (cta || p) emit('cta_click', {cta: a && a.dataset.track || el.dataset.track || '', href: a ? safeURL(a.href, false) : ''});
    if (p) { var value = Number(a.dataset.value); emit('initiate_checkout', {platform: p, value: Number.isFinite(value) ? value : 0, currency: 'BRL'}); flush(true); }
  }, true);
  document.addEventListener('scroll', function () {
    var h = document.documentElement.scrollHeight - innerHeight;
    var percent = h > 0 ? Math.min(100, Math.round(scrollY / h * 100)) : 0; maxScroll = Math.max(maxScroll, percent);
    [25, 50, 75, 90].forEach(function (n) { if (percent >= n && !seen[n]) { seen[n] = true; emit('scroll', {percent: n}); } });
  }, {passive: true});
  var observer, observed = new Map(), intersecting = new Set();
  function watchSections() {
    if (observer) observer.disconnect();
    observed.clear();
    intersecting.clear();
    if (!granted || !('IntersectionObserver' in window)) return;
    observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) intersecting.add(entry.target); else intersecting.delete(entry.target);
      });
    });
    document.querySelectorAll('section,[data-section],main[id],header[id],footer[id],article[id],aside[id],div[id]').forEach(function (el) {
      if (el.matches('div[id]') && el.closest('section,[data-section]')) return;
      var label = el.id;
      if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(label || '')) label = 'section-' + (observed.size + 1);
      observed.set(el, label);
      observer.observe(el);
    });
  }
  function visibleSection() {
    var center = innerHeight / 2, selected = null, distance = Infinity, height = Infinity;
    intersecting.forEach(function (el) {
      var box = el.getBoundingClientRect();
      var top = Math.max(0, box.top), bottom = Math.min(innerHeight, box.bottom);
      if (bottom <= top || box.right <= 0 || box.left >= innerWidth) return;
      var gap = Math.max(top - center, center - bottom, 0);
      if (gap < distance || (gap === distance && box.height < height)) {
        selected = observed.get(el); distance = gap; height = box.height;
      }
    });
    return selected;
  }
  var heartbeatBusy = false, lastHeartbeat = 0;
  function heartbeat() {
    if (!granted || document.visibilityState !== 'visible' || heartbeatBusy || !memSession) return;
    var now = Date.now();
    if (now - lastHeartbeat < 15000) return;
    if (now - memSession.at >= 1800000) { page(); return; }
    var sid = memSession.id;
    var data = { site_key: key, kind: 'presence', consent: true, sid: sid,
      path: location.pathname, section: visibleSection() };
    lastHeartbeat = now;
    heartbeatBusy = true;
    fetch(endpoint, { method: 'POST', mode: 'cors', credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(data) })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (result) {
        if (!result || !result.presence_updated || !granted || !memSession || memSession.id !== sid) return;
        memSession.at = Math.max(now, memSession.at);
        set(sessionStorage, storeKey + ':sid', JSON.stringify(memSession));
      }).catch(function () {}).finally(function () { heartbeatBusy = false; });
  }
  function page() { watchSections(); maxScroll = 0; seen = {}; routeStart = Date.now(); emit('page_view', {title: document.title.slice(0, 120)}); scan(); }
  ['pushState', 'replaceState'].forEach(function (method) { var orig = history[method]; history[method] = function () { var old = location.href, result = orig.apply(this, arguments); if (old !== location.href) page(); return result; }; });
  addEventListener('popstate', page);
  var exitSent = false;
  function exit() { if (!exitSent) { exitSent = true; emit('page_exit', {duration: Math.round((Date.now() - routeStart) / 1000), max_scroll: maxScroll}); } flush(true); }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') exit(); else { exitSent = false; heartbeat(); } });
  addEventListener('pagehide', exit);
  addEventListener('pageshow', function (e) { if (e.persisted) { exitSent = false; page(); } });
  setInterval(function () { flush(false); }, 5000);
  setInterval(heartbeat, 17000);
  window.tr = function (name, props) {
    if (name === 'consent') {
      granted = props === true || !!(props && props.granted === true); version = props && props.version || version; q = [];
      if (!granted) { set(localStorage, storeKey + ':vid', null); set(sessionStorage, storeKey + ':sid', null); memVisitor = memSession = null; decorated.forEach(function (_, a) { a.href = originals.get(a); }); decorated.clear(); }
      page(); return;
    }
    if (name === 'flush') { flush(false); return; }
    // Custom metadata is allowlisted at the collector, never arbitrary form contents.
    emit('custom', Object.assign({}, props || {}, {custom_name: String(name).slice(0, 80)}));
  };
  fetch(endpoint + '/config?site=' + encodeURIComponent(key), {credentials: 'omit'}).then(function (r) { return r.ok ? r.json() : {}; }).then(function (c) { domains = c.checkout_domains || domains; selectors = c.cta_selectors || selectors; scan(); }).catch(function () {});
  if (!granted) { set(localStorage, storeKey + ':vid', null); set(sessionStorage, storeKey + ':sid', null); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', page, {once: true}); else page();
}());
