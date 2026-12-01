// Career Compass: scoring engine (pure, unit-tested) + interactive UI.
(function () {
  'use strict';
  var DATA = window.DMCareerData, DOMS = DATA.DOMAINS, QS = DATA.SCENARIOS, SW = DATA.SWIPES, ids = DOMS.map(function (d) { return d.id; });
  var byId = {}; DOMS.forEach(function (d) { byId[d.id] = d; });
  var W1 = 0.6, W2 = 0.4, P = 3, S = 1;

  // Each scenario option gives 3 points to its main domain and 1 to a related one that is not already an option in that question.
  // The related-domain pick is balanced greedily so every domain receives the same number of secondary signals.
  var secCount = {}; ids.forEach(function (i) { secCount[i] = 0; });
  var WEIGHTS = QS.map(function (q) {
    var present = q.o.map(function (o) { return o[1]; }), usedInQ = {};
    return q.o.map(function (o) {
      var cands = (DATA.RELATED[o[1]] || []).filter(function (r) { return present.indexOf(r) === -1; });
      cands.sort(function (a, b) { return ((usedInQ[a] ? 1 : 0) - (usedInQ[b] ? 1 : 0)) || secCount[a] - secCount[b] || ids.indexOf(a) - ids.indexOf(b); });
      var sec = cands[0] || null; if (sec && !usedInQ[sec]) { usedInQ[sec] = true; secCount[sec]++; }
      return { primary: o[1], secondary: sec };
    });
  });

  function maxima(choices, swipes) {
    var m1 = {}, m2 = {}; ids.forEach(function (i) { m1[i] = 0; m2[i] = 0; });
    WEIGHTS.forEach(function (opts, qi) {
      if (choices && choices[qi] == null) return;
      ids.forEach(function (d) { var best = 0; opts.forEach(function (w) { var v = (w.primary === d ? P : 0) + (w.secondary === d ? S : 0); if (v > best) best = v; }); m1[d] += best; });
    });
    SW.forEach(function (s, si) { if (swipes && swipes[si] == null) return; m2[s[1]] += 2; });
    return { max1: m1, max2: m2 };
  }
  function shares(match) { // integer percentages that always sum to 100 (largest remainder)
    var total = 0; ids.forEach(function (i) { total += match[i]; });
    var raw = ids.map(function (i) { return total > 0 ? match[i] / total * 100 : 100 / ids.length; });
    var fl = raw.map(Math.floor), left = 100 - fl.reduce(function (a, b) { return a + b; }, 0);
    raw.map(function (v, i) { return [v - fl[i], i]; }).sort(function (a, b) { return b[0] - a[0] || a[1] - b[1]; }).slice(0, left).forEach(function (x) { fl[x[1]]++; });
    var out = {}; ids.forEach(function (i, k) { out[i] = fl[k]; }); return out;
  }
  function scoreAnswers(choices, swipes) {
    choices = choices || []; swipes = swipes || [];
    var r1 = {}, r2 = {}; ids.forEach(function (i) { r1[i] = 0; r2[i] = 0; });
    var answered = 0;
    WEIGHTS.forEach(function (opts, qi) {
      var c = choices[qi]; if (c == null || !opts[c]) return; answered++;
      r1[opts[c].primary] += P; if (opts[c].secondary) r1[opts[c].secondary] += S;
    });
    SW.forEach(function (s, si) { var v = swipes[si]; if (v == null || v < 0 || v > 2) return; answered++; r2[s[1]] += v; });
    var mx = maxima(choices.map(function (c, i) { return WEIGHTS[i] && WEIGHTS[i][c] ? c : null; }), swipes.map(function (v) { return v == null || v < 0 || v > 2 ? null : v; }));
    var match = {};
    ids.forEach(function (d) {
      var a = mx.max1[d] > 0 ? r1[d] / mx.max1[d] : null, b = mx.max2[d] > 0 ? r2[d] / mx.max2[d] : null, v = 0;
      if (a != null && b != null) v = W1 * a + W2 * b; else if (a != null) v = a; else if (b != null) v = b;
      match[d] = Math.round(v * 1000) / 10;
    });
    var share = shares(match);
    var ranking = ids.map(function (d, i) { return { id: d, match: match[d], share: share[d], order: i }; }).sort(function (a, b) { return b.match - a.match || a.order - b.order; });
    return { match: match, share: share, ranking: ranking, answered: answered, raw1: r1, raw2: r2 };
  }
  function encode(choices, swipes) {
    var a = ''; for (var i = 0; i < QS.length; i++) a += choices[i] == null ? '_' : String(choices[i]);
    for (var j = 0; j < SW.length; j++) a += swipes[j] == null ? '_' : String(swipes[j]);
    return a;
  }
  function decode(s) {
    if (!/^[0-3_]{10}[0-2_]{20}$/.test(String(s || ''))) return null;
    var c = [], w = [];
    for (var i = 0; i < QS.length; i++) c.push(s[i] === '_' ? null : +s[i]);
    for (var j = 0; j < SW.length; j++) w.push(s[QS.length + j] === '_' ? null : +s[QS.length + j]);
    return { choices: c, swipes: w };
  }
  function levelFor(xp) { var l = DATA.LEVELS[0]; DATA.LEVELS.forEach(function (x) { if (xp >= x[0]) l = x; }); return l[1]; }
  function yearLabel(y, base) {
    var m = /(\d+)-(\d+)(\+)?/.exec(y); if (!m) return y;
    return (base + (+m[1])) + '-' + (base + (+m[2])) + (m[3] ? '+' : '');
  }
  window.DMCareer = { DOMAINS: DOMS, WEIGHTS: WEIGHTS, scoreAnswers: scoreAnswers, maxima: maxima, shares: shares, encode: encode, decode: decode, levelFor: levelFor, yearLabel: yearLabel, TOTAL_STEPS: QS.length + SW.length };

  /* ===================== UI ===================== */
  var app = document.getElementById('career-app'); if (!app) return;
  var DMG = window.DMG, reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var st = { stage: 'college-early', step: 0, choices: [], swipes: [], xp: 0, result: null, shared: false, sel: null };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear() { app.innerHTML = ''; }
  function btn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; }
  function announce(t) { var a = document.getElementById('career-live'); if (a) a.textContent = t; }

  function intro() {
    clear(); st.step = 0; st.choices = []; st.swipes = []; st.xp = 0;
    var c = el('div', 'cc-card'); c.appendChild(el('h2', 'cc-title', 'Find the IT path that fits you'));
    c.appendChild(el('p', 'cc-lead', 'Answer 10 short scenarios and 20 quick swipes. You will get a personal match score for 10 IT domains, then a 10-year roadmap, including how AI changes each field. It takes about 5 minutes. No sign-up, and your answers never leave your browser.'));
    var steps = el('ul', 'cc-how'); ['10 scenarios: pick what you would really do', '20 swipes: tell me what sounds like you', 'Your results: charts, top matches and a roadmap'].forEach(function (t, i) { var li = el('li'); li.appendChild(el('span', 'cc-num', String(i + 1))); li.appendChild(document.createTextNode(t)); steps.appendChild(li); }); c.appendChild(steps);
    c.appendChild(el('h3', 'cc-sub', 'Where are you now?'));
    var g = el('div', 'cc-stages'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', 'Your current stage');
    DATA.STAGES.forEach(function (s) { var b = btn('chip' + (st.stage === s[0] ? ' active' : ''), s[1], function () { st.stage = s[0]; g.querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('active', x === b); x.setAttribute('aria-checked', x === b); }); }); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', st.stage === s[0]); b.dataset.stage = s[0]; g.appendChild(b); });
    c.appendChild(g);
    var row = el('div', 'cc-actions'); var start = btn('btn btn-primary', 'Start the quiz', function () { st.step = 0; question(); }); start.id = 'cc-start'; start.appendChild(document.createTextNode('')); row.appendChild(start);
    var last = null; try { last = JSON.parse(localStorage.getItem('dm_career_result') || 'null'); } catch (e) { last = null; }
    if (last && decode(last.code)) row.appendChild(btn('btn btn-secondary', 'View my last result', function () { var d = decode(last.code); st.choices = d.choices; st.swipes = d.swipes; st.stage = last.stage || st.stage; showResult(false); }));
    c.appendChild(row); app.appendChild(c); window.scrollTo && 0;
  }

  function header() {
    var h = el('div', 'cc-head'); var left = el('div', 'cc-prog-wrap');
    var part = st.step < QS.length ? 'Part 1 of 2 · Scenario ' + (st.step + 1) + ' of ' + QS.length : 'Part 2 of 2 · Swipe ' + (st.step - QS.length + 1) + ' of ' + SW.length;
    left.appendChild(el('span', 'cc-part', part));
    var bar = el('div', 'cc-bar'); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(window.DMCareer.TOTAL_STEPS)); bar.setAttribute('aria-valuenow', String(st.step)); bar.setAttribute('aria-label', 'Quiz progress');
    var f = el('div', 'cc-fill'); f.style.width = (st.step / window.DMCareer.TOTAL_STEPS * 100) + '%'; bar.appendChild(f); left.appendChild(bar); h.appendChild(left);
    var xp = el('div', 'cc-xp'); xp.appendChild(el('span', 'cc-level', levelFor(st.xp))); xp.appendChild(el('strong', '', st.xp + ' XP')); h.appendChild(xp); return h;
  }
  function addXp() {
    var before = levelFor(st.xp); st.xp += 10; var after = levelFor(st.xp);
    if (after !== before && DMG) DMG.toast('Level up: ' + after + '!');
  }
  function next() {
    st.step++;
    if (st.step >= window.DMCareer.TOTAL_STEPS) return analyzing();
    st.step < QS.length ? question() : swipe();
    if (st.step === QS.length) announce('Part 2: swipe cards');
  }
  function question() {
    if (st.step >= QS.length) return swipe();
    clear(); var q = QS[st.step], c = el('div', 'cc-card'); c.appendChild(header());
    c.appendChild(el('h2', 'cc-q', q.q)); var list = el('div', 'cc-opts'); list.setAttribute('role', 'group'); list.setAttribute('aria-label', 'Answers');
    q.o.forEach(function (o, i) {
      var b = btn('cc-opt' + (st.choices[st.step] === i ? ' sel' : ''), '', function () { choose(i); });
      b.appendChild(el('span', 'cc-key', 'ABCD'[i])); b.appendChild(el('span', 'cc-opt-text', o[0])); b.dataset.i = i; b.setAttribute('aria-keyshortcuts', String(i + 1)); list.appendChild(b);
    });
    c.appendChild(list); c.appendChild(nav()); app.appendChild(c); var first = list.querySelector('.cc-opt'); first && first.focus({ preventScroll: true });
  }
  function choose(i) {
    var first = st.choices[st.step] == null; st.choices[st.step] = i; if (first) addXp();
    var opts = app.querySelectorAll('.cc-opt'); opts.forEach(function (o) { o.classList.toggle('sel', +o.dataset.i === i); o.disabled = true; });
    setTimeout(next, reduce ? 0 : 320);
  }
  function swipe() {
    clear(); var si = st.step - QS.length, s = SW[si], c = el('div', 'cc-card'); c.appendChild(header());
    c.appendChild(el('p', 'cc-swipe-label', 'Does this sound like you?')); c.appendChild(el('h2', 'cc-statement', s[0]));
    var row = el('div', 'cc-swipes');
    [['👎', 'Not me', 0], ['😐', 'Maybe', 1], ['👍', 'Sounds like me', 2]].forEach(function (x, i) { var b = btn('cc-sw cc-sw' + x[2] + (st.swipes[si] === x[2] ? ' sel' : ''), '', function () { rate(x[2]); }); b.dataset.v = x[2]; b.appendChild(el('span', 'cc-emoji', x[0])); b.appendChild(el('span', '', x[1])); b.setAttribute('aria-keyshortcuts', String(i + 1)); row.appendChild(b); });
    c.appendChild(row); c.appendChild(nav()); app.appendChild(c); row.querySelector('.cc-sw1').focus({ preventScroll: true });
  }
  function rate(v) {
    var si = st.step - QS.length, first = st.swipes[si] == null; st.swipes[si] = v; if (first) addXp();
    app.querySelectorAll('.cc-sw').forEach(function (o) { o.classList.toggle('sel', +o.dataset.v === v); o.disabled = true; });
    setTimeout(next, reduce ? 0 : 260);
  }
  function nav() {
    var n = el('div', 'cc-nav'); if (st.step > 0) n.appendChild(btn('cc-back', '← Back', function () { st.step--; st.step < QS.length ? question() : swipe(); }));
    var hint = el('span', 'cc-hint', st.step < QS.length ? 'Tip: press 1-4 to answer' : 'Tip: press 1, 2 or 3'); n.appendChild(hint); return n;
  }
  document.addEventListener('keydown', function (e) {
    if (!app.querySelector('.cc-opts, .cc-swipes') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '')) return;
    var k = e.key;
    if (app.querySelector('.cc-opts') && /^[1-4]$/.test(k)) { var b = app.querySelector('.cc-opt[data-i="' + (+k - 1) + '"]'); if (b && !b.disabled) { e.preventDefault(); b.click(); } }
    else if (app.querySelector('.cc-swipes')) { var m = { '1': 0, '2': 1, '3': 2, ArrowLeft: 0, ArrowDown: 1, ArrowRight: 2 }[k]; if (m != null) { var s = app.querySelector('.cc-sw[data-v="' + m + '"]'); if (s && !s.disabled) { e.preventDefault(); s.click(); } } }
    else if (k === 'ArrowLeft' && st.step > 0) { /* back handled by button */ }
  });

  function analyzing() {
    clear(); var c = el('div', 'cc-card cc-center'); c.appendChild(el('h2', 'cc-title', 'Crunching your answers...')); c.appendChild(el('p', 'cc-lead', 'Comparing you with 10 IT domains'));
    var bars = el('div', 'cc-fake'); for (var i = 0; i < 6; i++) { var b = el('div', 'cc-fakebar'); b.style.animationDelay = (i * 0.12) + 's'; bars.appendChild(b); } c.appendChild(bars); app.appendChild(c); announce('Calculating your results');
    setTimeout(function () { showResult(true); }, reduce ? 0 : 1400);
  }

  /* ---------- results ---------- */
  function donut(res) {
    var NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 200 200'); svg.setAttribute('class', 'cc-donut'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Interest mix: ' + res.ranking.map(function (r) { return byId[r.id].name + ' ' + r.share + '%'; }).join(', '));
    var R = 70, C = 2 * Math.PI * R, off = 0;
    var bg = document.createElementNS(NS, 'circle'); bg.setAttribute('cx', 100); bg.setAttribute('cy', 100); bg.setAttribute('r', R); bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'currentColor'); bg.setAttribute('stroke-opacity', '.08'); bg.setAttribute('stroke-width', 28); svg.appendChild(bg);
    res.ranking.forEach(function (r) {
      if (r.share <= 0) return; var len = r.share / 100 * C, ci = document.createElementNS(NS, 'circle');
      ci.setAttribute('cx', 100); ci.setAttribute('cy', 100); ci.setAttribute('r', R); ci.setAttribute('fill', 'none'); ci.setAttribute('stroke', byId[r.id].color); ci.setAttribute('stroke-width', 28);
      ci.setAttribute('stroke-dasharray', (reduce ? len : 0) + ' ' + C); ci.setAttribute('stroke-dashoffset', -off); ci.setAttribute('transform', 'rotate(-90 100 100)'); ci.setAttribute('data-id', r.id); ci.setAttribute('data-len', len);
      var t = document.createElementNS(NS, 'title'); t.textContent = byId[r.id].name + ': ' + r.share + '%'; ci.appendChild(t); svg.appendChild(ci); off += len;
    });
    var tx = document.createElementNS(NS, 'text'); tx.setAttribute('x', 100); tx.setAttribute('y', 96); tx.setAttribute('text-anchor', 'middle'); tx.setAttribute('class', 'cc-d-big'); tx.textContent = byId[res.ranking[0].id].icon; svg.appendChild(tx);
    var t2 = document.createElementNS(NS, 'text'); t2.setAttribute('x', 100); t2.setAttribute('y', 124); t2.setAttribute('text-anchor', 'middle'); t2.setAttribute('class', 'cc-d-sm'); t2.textContent = 'top match'; svg.appendChild(t2);
    if (!reduce) setTimeout(function () { svg.querySelectorAll('circle[data-len]').forEach(function (ci, i) { ci.style.transition = 'stroke-dasharray .9s ease ' + (i * 0.06) + 's'; ci.setAttribute('stroke-dasharray', ci.getAttribute('data-len') + ' ' + C); }); }, 60);
    return svg;
  }
  function showResult(fresh) {
    var res = st.result = scoreAnswers(st.choices, st.swipes), code = encode(st.choices, st.swipes);
    try { localStorage.setItem('dm_career_result', JSON.stringify({ code: code, stage: st.stage, top: res.ranking[0].id, ts: Date.now() })); } catch (e) { /* storage unavailable */ }
    if (fresh) { try { history.replaceState(null, '', '#r=' + code); } catch (e) { /* ignore */ } if (DMG) { DMG.confetti(); DMG.award('pathfinder'); } }
    clear(); var top = res.ranking[0], d0 = byId[top.id];
    var wrap = el('div', 'cc-results');
    var hero = el('div', 'cc-card cc-hero'); var hl = el('div'); hl.appendChild(el('span', 'cc-kicker', st.shared ? 'Shared result' : levelFor(Math.max(st.xp, 300)) + ' · Your Career Compass'));
    hl.appendChild(el('h2', 'cc-title', d0.icon + ' ' + d0.name)); hl.appendChild(el('p', 'cc-lead', 'Your strongest match is ' + Math.round(top.match) + '%. ' + d0.tag));
    var chips = el('div', 'cc-top3'); res.ranking.slice(0, 3).forEach(function (r, i) { var b = btn('cc-pick', '', function () { selectDomain(r.id); }); b.style.borderColor = byId[r.id].color; b.appendChild(el('span', 'cc-rank', '#' + (i + 1))); b.appendChild(el('strong', '', byId[r.id].icon + ' ' + byId[r.id].name)); b.appendChild(el('span', 'cc-pct', Math.round(r.match) + '% match')); chips.appendChild(b); });
    hl.appendChild(chips); hero.appendChild(hl); wrap.appendChild(hero);

    var charts = el('div', 'cc-card cc-charts'); var dc = el('div', 'cc-donut-wrap'); dc.appendChild(el('h3', 'cc-sub', 'Your interest mix')); dc.appendChild(donut(res));
    var lg = el('ul', 'cc-legend'); res.ranking.forEach(function (r) { var li = el('li'); var sw = el('i'); sw.style.background = byId[r.id].color; li.appendChild(sw); li.appendChild(el('span', '', byId[r.id].name)); li.appendChild(el('strong', '', r.share + '%')); lg.appendChild(li); }); dc.appendChild(lg); charts.appendChild(dc);
    var bc = el('div', 'cc-bars-wrap'); bc.appendChild(el('h3', 'cc-sub', 'Match strength (0-100)')); var bars = el('div', 'cc-bars');
    res.ranking.forEach(function (r) { var row = el('button', 'cc-brow'); row.type = 'button'; row.dataset.id = r.id; row.setAttribute('aria-label', byId[r.id].name + ' ' + Math.round(r.match) + ' percent. Show roadmap'); row.addEventListener('click', function () { selectDomain(r.id); }); row.appendChild(el('span', 'cc-bname', byId[r.id].icon + ' ' + byId[r.id].name)); var track = el('span', 'cc-track'); var f = el('span', 'cc-bfill'); f.style.background = byId[r.id].color; f.style.width = reduce ? r.match + '%' : '0%'; f.dataset.w = r.match; track.appendChild(f); row.appendChild(track); row.appendChild(el('strong', 'cc-bval', Math.round(r.match) + '%')); bars.appendChild(row); });
    bc.appendChild(bars); charts.appendChild(bc); wrap.appendChild(charts);
    if (!reduce) setTimeout(function () { bars.querySelectorAll('.cc-bfill').forEach(function (f) { f.style.width = f.dataset.w + '%'; }); }, 80);

    var pickerCard = el('div', 'cc-card'); pickerCard.appendChild(el('h3', 'cc-sub', 'Explore the 10-year roadmap for any domain')); var picker = el('div', 'cc-picker'); picker.setAttribute('role', 'tablist');
    res.ranking.forEach(function (r) { var b = btn('chip', byId[r.id].icon + ' ' + byId[r.id].name, function () { selectDomain(r.id); }); b.dataset.id = r.id; b.setAttribute('role', 'tab'); picker.appendChild(b); }); pickerCard.appendChild(picker); wrap.appendChild(pickerCard);
    var road = el('div', 'cc-road'); road.id = 'cc-road'; wrap.appendChild(road);

    var act = el('div', 'cc-card cc-actions'); var cp = btn('btn btn-primary', 'Copy my result', function () { copy(summaryText(res), cp, 'Copy my result'); }); act.appendChild(cp);
    var lk = btn('btn btn-secondary', 'Copy share link', function () { copy(location.origin + location.pathname + '#r=' + code, lk, 'Copy share link'); }); act.appendChild(lk);
    act.appendChild(btn('btn btn-secondary', 'Retake the quiz', function () { try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ } st.shared = false; intro(); }));
    var blog = el('a', 'btn btn-secondary', 'Read the career guide'); blog.href = 'blog/it-career-path-guide-for-students-ai-era.html'; act.appendChild(blog); wrap.appendChild(act);
    wrap.appendChild(el('p', 'cc-disclaimer', 'This quiz shows interests, not destiny. Roadmaps are general guidance: roles, tools and salaries differ by country and company, and AI is changing fast. Talk to mentors, try small projects in 2-3 domains, and update your plan every year.'));
    app.appendChild(wrap); selectDomain(top.id, true); announce('Your results are ready. Top match: ' + d0.name);
    if (fresh) { var r = document.getElementById('career-top'); r && r.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); }
  }
  function summaryText(res) {
    var d = byId; return 'My Career Compass result:\n' + res.ranking.slice(0, 3).map(function (r, i) { return (i + 1) + '. ' + d[r.id].name + ' (' + Math.round(r.match) + '% match)'; }).join('\n') + '\nTry it: ' + location.origin + location.pathname;
  }
  function copy(t, b, label) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { b.textContent = 'Copied!'; setTimeout(function () { b.textContent = label; }, 1400); }, function () { b.textContent = 'Copy failed'; setTimeout(function () { b.textContent = label; }, 1400); }); }

  function selectDomain(id, quiet) {
    st.sel = id; var d = byId[id], base = new Date().getFullYear();
    app.querySelectorAll('.cc-picker .chip').forEach(function (c) { var on = c.dataset.id === id; c.classList.toggle('active', on); c.setAttribute('aria-selected', on); });
    app.querySelectorAll('.cc-brow').forEach(function (r) { r.classList.toggle('on', r.dataset.id === id); });
    var rank = st.result.ranking.filter(function (r) { return r.id === id; })[0], road = document.getElementById('cc-road'); road.innerHTML = ''; road.style.setProperty('--dc', d.color);
    var c = el('div', 'cc-card cc-road-card'); c.id = 'career-top';
    var hd = el('div', 'cc-road-head'); hd.appendChild(el('span', 'cc-road-icon', d.icon)); var t = el('div'); t.appendChild(el('h2', 'cc-title', d.name + ': your 10-year roadmap')); t.appendChild(el('p', 'cc-lead', d.tag + ' (your match: ' + Math.round(rank.match) + '%)')); hd.appendChild(t); c.appendChild(hd);
    c.appendChild(el('p', 'cc-p', d.what)); var day = el('p', 'cc-p'); day.appendChild(el('strong', '', 'A typical day: ')); day.appendChild(document.createTextNode(d.day)); c.appendChild(day);
    var grid = el('div', 'cc-two');
    var fit = el('div', 'cc-box'); fit.appendChild(el('h3', 'cc-sub', 'You may enjoy this if...')); var ul = el('ul'); d.fit.forEach(function (x) { ul.appendChild(el('li', '', x)); }); fit.appendChild(ul); grid.appendChild(fit);
    var where = el('div', 'cc-box'); where.appendChild(el('h3', 'cc-sub', 'Your starting point')); where.appendChild(el('p', 'cc-p', DATA.STAGE_NOTE[st.stage] || DATA.STAGE_NOTE['college-early'])); grid.appendChild(where); c.appendChild(grid);
    c.appendChild(el('h3', 'cc-sub', 'Your first 90 days')); var steps = el('ol', 'cc-steps'); d.starts.forEach(function (x, i) { var li = el('li'); li.appendChild(el('span', 'cc-num', String(i + 1))); li.appendChild(document.createTextNode(x)); steps.appendChild(li); }); c.appendChild(steps);
    c.appendChild(el('h3', 'cc-sub', 'The 10-year path (' + base + ' to ' + (base + 10) + ')')); var tl = el('ol', 'cc-timeline');
    d.phases.forEach(function (p, i) { var li = el('li'); li.appendChild(el('span', 'cc-dot')); var b = el('div', 'cc-ph'); var top = el('div', 'cc-ph-top'); top.appendChild(el('strong', '', p.t)); top.appendChild(el('span', 'cc-yrs', p.y + ' (' + yearLabel(p.y, base) + ')')); b.appendChild(top); b.appendChild(el('p', 'cc-roles', p.r)); b.appendChild(el('p', 'cc-p', p.f)); li.appendChild(b); tl.appendChild(li); }); c.appendChild(tl);
    var ai = el('div', 'cc-ai'); ai.appendChild(el('h3', 'cc-sub', '🤖 The AI-era view')); ai.appendChild(el('p', 'cc-p', d.ai.big));
    var cols = el('div', 'cc-three'); [['📈 Skills gaining value', d.ai.rising], ['⚙️ What AI may automate', d.ai.automate], ['🧭 How to stay ahead', d.ai.stay]].forEach(function (x) { var box = el('div', 'cc-box'); box.appendChild(el('h4', '', x[0])); var u = el('ul'); x[1].forEach(function (y) { u.appendChild(el('li', '', y)); }); box.appendChild(u); cols.appendChild(box); }); ai.appendChild(cols); c.appendChild(ai);
    var two = el('div', 'cc-two');
    function chips(title, arr) { var b = el('div', 'cc-box'); b.appendChild(el('h3', 'cc-sub', title)); var w = el('div', 'cc-chips'); arr.forEach(function (x) { w.appendChild(el('span', 'cc-tag', x)); }); b.appendChild(w); return b; }
    two.appendChild(chips('Core skills', d.skills)); two.appendChild(chips('Tools to know', d.tools)); c.appendChild(two);
    var two2 = el('div', 'cc-two'); function list(title, arr) { var b = el('div', 'cc-box'); b.appendChild(el('h3', 'cc-sub', title)); var u = el('ul'); arr.forEach(function (x) { u.appendChild(el('li', '', x)); }); b.appendChild(u); return b; }
    two2.appendChild(list('Portfolio project ideas', d.projects)); two2.appendChild(list('Certificates and credentials (examples)', d.certs)); c.appendChild(two2);
    var lk = el('div', 'cc-box'); lk.appendChild(el('h3', 'cc-sub', 'Free places to start')); var lu = el('ul'); d.links.forEach(function (x) { var li = el('li'), a = el('a', '', x[0]); a.href = x[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.appendChild(a); lu.appendChild(li); }); lk.appendChild(lu); c.appendChild(lk);
    road.appendChild(c); if (!quiet) c.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  window.__career = { state: st, selectDomain: selectDomain, restart: intro };
  // Pasting a share link while already on this page only changes the hash, so react to it.
  window.addEventListener('hashchange', function () {
    var h = /^#r=(.+)$/.exec(location.hash || ''), d = h && decode(h[1]);
    if (d && encode(st.choices, st.swipes) !== h[1]) { st.choices = d.choices; st.swipes = d.swipes; st.shared = true; showResult(false); }
  });
  var m = /^#r=(.+)$/.exec(location.hash || ''), dec = m && decode(m[1]);
  if (dec) { st.choices = dec.choices; st.swipes = dec.swipes; st.shared = true; showResult(false); } else intro();
})();
