// Snowflake cost model + SQL generator. Pure functions on window.DMSnow (unit-tested); UI at the bottom.
// Billing rules modelled: per-second compute billing with a 60-second minimum on every resume, credits/hour doubling per size,
// multi-cluster warehouses, cloud-services credits free up to 10% of warehouse credits, serverless credits,
// storage = active + Time Travel + Fail-safe, optional egress.
(function () {
  'use strict';
  var SIZES = [['XS', 1, 'XSMALL'], ['S', 2, 'SMALL'], ['M', 4, 'MEDIUM'], ['L', 8, 'LARGE'], ['XL', 16, 'XLARGE'], ['2XL', 32, 'XXLARGE'], ['3XL', 64, 'XXXLARGE'], ['4XL', 128, 'X4LARGE'], ['5XL', 256, 'X5LARGE'], ['6XL', 512, 'X6LARGE']];
  // On-demand list prices per Snowflake's published pricing guide (checked 2026-11-30). Contracts and other regions differ.
  var PRESETS = {
    'aws-us-east-1': { name: 'AWS US East (N. Virginia)', std: 2.0, ent: 3.0, bc: 4.0, storage: 23 },
    'aws-us-east-2': { name: 'AWS US East (Ohio)', std: 2.0, ent: 3.0, bc: 4.0, storage: 23 },
    'aws-us-west-2': { name: 'AWS US West (Oregon)', std: 2.0, ent: 3.0, bc: 4.0, storage: 23 },
    'aws-eu-west-1': { name: 'AWS EU (Ireland)', std: 2.6, ent: 3.9, bc: 5.2, storage: 23 },
    'aws-eu-central-1': { name: 'AWS EU (Frankfurt)', std: 2.6, ent: 3.9, bc: 5.2, storage: 24.5 },
    'aws-eu-west-2': { name: 'AWS EU (London)', std: 2.7, ent: 4.0, bc: 5.4, storage: 24 },
    custom: { name: 'Custom (enter your contract rates)', std: 2.0, ent: 3.0, bc: 4.0, storage: 23 }
  };
  var EDITIONS = [['std', 'Standard'], ['ent', 'Enterprise'], ['bc', 'Business Critical']];
  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function nn(v, d) { return Math.max(0, num(v, d || 0)); }
  function sizeInfo(code) { for (var i = 0; i < SIZES.length; i++) if (SIZES[i][0] === code) return SIZES[i]; return SIZES[2]; }
  function creditsPerHour(code) { return sizeInfo(code)[1]; }

  // Minutes per day the warehouse is billed for (per cluster).
  function billedMinutes(o) {
    if (o.mode === 'scheduled') { var h = Math.min(24, nn(o.hoursPerDay)); return { billed: h * 60, active: h * 60, resumes: h > 0 ? 1 : 0, gap: 0 }; }
    var bursts = nn(o.bursts), active = nn(o.activeMin), win = Math.min(24, nn(o.windowHours, 8)) * 60, suspend = Math.max(1, nn(o.suspendMin, 1));
    if (bursts <= 0 || active <= 0) return { billed: 0, active: 0, resumes: 0, gap: 0 };
    var gap = Math.max(0, win / bursts - active);
    var tail = Math.min(gap, suspend);               // if the next burst arrives before auto-suspend, the warehouse never suspends
    var billed = bursts * (active + tail);
    billed = Math.min(billed, win + suspend);        // cannot exceed the operating window plus one suspend tail
    if (gap >= suspend) billed = Math.max(billed, bursts * Math.max(1, active + suspend)); // 60 s minimum per resume
    return { billed: billed, active: Math.min(bursts * active, win), resumes: gap >= suspend ? bursts : 1, gap: gap };
  }

  function cost(o) {
    var cph = creditsPerHour(o.size), clusters = Math.max(1, num(o.clusters, 1)), days = Math.min(31, nn(o.days, 22));
    var bm = billedMinutes(o);
    var whDaily = cph * clusters * bm.billed / 60, wh = whDaily * days;
    var price = nn(o.price), sprice = nn(o.storagePrice);
    var cloudGross = nn(o.cloudCredits), cloudFree = 0.10 * wh, cloudBilled = Math.max(0, cloudGross - cloudFree);
    var serverless = nn(o.serverlessCredits);
    var active = nn(o.storageTB), tt = Math.min(90, nn(o.timeTravelDays)), chg = nn(o.changePct) / 100, fs = o.failSafe === false ? 0 : 7;
    var extraTB = active * chg * (tt + fs), totalTB = active + extraTB;
    var credits = wh + cloudBilled + serverless;
    var out = {
      creditsPerHour: cph, billedMinPerDay: bm.billed, activeMinPerDay: bm.active, idleMinPerDay: Math.max(0, bm.billed - bm.active), resumesPerDay: bm.resumes, gapMin: bm.gap,
      idleShare: bm.billed > 0 ? Math.max(0, bm.billed - bm.active) / bm.billed : 0,
      warehouseCredits: wh, cloudGross: cloudGross, cloudFree: cloudFree, cloudBilled: cloudBilled, serverlessCredits: serverless, credits: credits,
      computeCost: wh * price, cloudCost: cloudBilled * price, serverlessCost: serverless * price,
      storageActiveTB: active, storageExtraTB: extraTB, storageTotalTB: totalTB, storageCost: totalTB * sprice, egressCost: nn(o.egressTB) * nn(o.egressPrice),
      monitorQuota: Math.ceil(credits * 1.1)
    };
    out.total = out.computeCost + out.cloudCost + out.serverlessCost + out.storageCost + out.egressCost; out.annual = out.total * 12;
    return out;
  }
  function whatIf(o) {
    var base = cost(o), r = {};
    var fast = cost(Object.assign({}, o, { suspendMin: 1 })); r.suspend1MinSaving = Math.max(0, base.total - fast.total);
    r.editions = EDITIONS.map(function (e) { var p = PRESETS[o.preset] || PRESETS.custom; var price = o.preset === 'custom' ? nn(o['price_' + e[0]], p[e[0]]) : p[e[0]]; return { key: e[0], name: e[1], price: price, total: cost(Object.assign({}, o, { price: price })).total }; });
    return r;
  }
  function sizeTable(price) { return SIZES.map(function (s) { return { size: s[0], credits: s[1], perHour: s[1] * price, perSecond: s[1] * price / 3600 }; }); }

  function ident(s, d) { return /^[A-Za-z_][A-Za-z0-9_$]*$/.test(s || '') ? s.toUpperCase() : d; }
  function sql(o) {
    var c = cost(o), si = sizeInfo(o.size), wh = ident(o.whName, 'ANALYTICS_WH'), rm = wh + '_MONITOR', cl = Math.max(1, Math.ceil(num(o.clusters, 1))), sus = Math.max(1, Math.round(nn(o.suspendMin, 1) * 60));
    var L = [];
    L.push('-- 1) Warehouse with the settings you modelled');
    L.push('CREATE WAREHOUSE IF NOT EXISTS ' + wh);
    L.push("  WAREHOUSE_SIZE      = '" + si[2] + "'");
    L.push('  AUTO_SUSPEND        = ' + sus + '        -- seconds; never use 0 (it means "never suspend")');
    L.push('  AUTO_RESUME         = TRUE');
    L.push('  INITIALLY_SUSPENDED = TRUE');
    if (cl > 1) { L.push('  MIN_CLUSTER_COUNT   = 1        -- multi-cluster needs Enterprise edition or higher'); L.push('  MAX_CLUSTER_COUNT   = ' + cl); L.push("  SCALING_POLICY      = 'STANDARD'"); }
    L.push("  COMMENT             = 'modelled at ~" + Math.round(c.credits) + " credits/month';");
    L.push('');
    L.push('-- 2) Monthly resource monitor: notify early, suspend at the budget (requires ACCOUNTADMIN)');
    L.push('CREATE OR REPLACE RESOURCE MONITOR ' + rm);
    L.push('  WITH CREDIT_QUOTA = ' + Math.max(1, c.monitorQuota));
    L.push('  FREQUENCY = MONTHLY START_TIMESTAMP = IMMEDIATELY');
    L.push('  TRIGGERS ON 75 PERCENT DO NOTIFY');
    L.push('           ON 90 PERCENT DO NOTIFY');
    L.push('           ON 100 PERCENT DO SUSPEND');
    L.push('           ON 110 PERCENT DO SUSPEND_IMMEDIATE;');
    L.push('ALTER WAREHOUSE ' + wh + ' SET RESOURCE_MONITOR = ' + rm + ';');
    L.push('');
    L.push('-- 3) Compare the model with reality (SNOWFLAKE.ACCOUNT_USAGE has up to ~3 hours of latency)');
    L.push('SELECT warehouse_name,');
    L.push('       ROUND(SUM(credits_used), 1)                                   AS total_credits,');
    L.push('       ROUND(SUM(credits_used_compute), 1)                           AS compute_credits,');
    L.push('       ROUND(SUM(credits_used_cloud_services), 1)                    AS cloud_services_credits,');
    L.push('       ROUND(SUM(credits_used_compute) - SUM(credits_attributed_compute_queries), 1) AS idle_credits');
    L.push('FROM snowflake.account_usage.warehouse_metering_history');
    L.push('WHERE start_time >= DATEADD(day, -30, CURRENT_TIMESTAMP())');
    L.push('GROUP BY 1 ORDER BY total_credits DESC;');
    L.push('');
    L.push('-- 4) Daily credits by service type (warehouses, serverless features, cloud services)');
    L.push('SELECT usage_date, service_type, ROUND(SUM(credits_used), 1) AS credits');
    L.push('FROM snowflake.account_usage.metering_daily_history');
    L.push('WHERE usage_date >= DATEADD(day, -30, CURRENT_DATE())');
    L.push('GROUP BY 1, 2 ORDER BY 1 DESC, 3 DESC;');
    L.push('');
    L.push('-- 5) Storage: active vs Fail-safe (TB)');
    L.push('SELECT usage_date, ROUND(storage_bytes / POWER(1024, 4), 2) AS active_tb,');
    L.push('       ROUND(stage_bytes / POWER(1024, 4), 2) AS stage_tb, ROUND(failsafe_bytes / POWER(1024, 4), 2) AS failsafe_tb');
    L.push('FROM snowflake.account_usage.storage_usage ORDER BY usage_date DESC LIMIT 30;');
    L.push('');
    L.push('-- 6) The slowest queries last week: candidates for tuning or a different warehouse');
    L.push('SELECT query_id, warehouse_name, ROUND(total_elapsed_time / 1000) AS seconds, bytes_scanned');
    L.push('FROM snowflake.account_usage.query_history');
    L.push('WHERE start_time >= DATEADD(day, -7, CURRENT_TIMESTAMP())');
    L.push('ORDER BY total_elapsed_time DESC LIMIT 20;');
    return L.join('\n');
  }

  window.DMSnow = { SIZES: SIZES, PRESETS: PRESETS, creditsPerHour: creditsPerHour, billedMinutes: billedMinutes, cost: cost, whatIf: whatIf, sizeTable: sizeTable, sql: sql };

  /* ---------------- UI ---------------- */
  var root = document.getElementById('snow-calc'); if (!root) return;
  var $ = function (id) { return document.getElementById(id); };
  function money(n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: Math.abs(n) < 100 && n % 1 ? 2 : 0, maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 }); }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  function stat(label, v, cls) { var d = el('div', 'result' + (cls ? ' ' + cls : '')); d.appendChild(el('span', '', label)); d.appendChild(el('strong', '', v)); return d; }
  function fill(id, arr) { var e = $(id); e.innerHTML = ''; arr.forEach(function (s) { e.appendChild(stat(s[0], s[1], s[2])); }); }
  var pset = $('sn-preset'); Object.keys(PRESETS).forEach(function (k) { var o = el('option', '', PRESETS[k].name); o.value = k; pset.appendChild(o); });
  var sz = $('sn-size'); SIZES.forEach(function (s) { var o = el('option', '', s[0] + ' (' + s[1] + ' credit' + (s[1] > 1 ? 's' : '') + '/hr)'); o.value = s[0]; if (s[0] === 'M') o.selected = true; sz.appendChild(o); });
  function applyPreset() { var p = PRESETS[$('sn-preset').value], ed = $('sn-edition').value; $('sn-price').value = p[ed]; $('sn-sprice').value = p.storage; }
  function read() {
    return { preset: $('sn-preset').value, size: $('sn-size').value, clusters: $('sn-clusters').value, mode: $('sn-mode').value, bursts: $('sn-bursts').value, activeMin: $('sn-active').value, windowHours: $('sn-window').value, suspendMin: $('sn-suspend').value, hoursPerDay: $('sn-hours').value, days: $('sn-days').value,
      price: $('sn-price').value, storagePrice: $('sn-sprice').value, cloudCredits: $('sn-cloud').value, serverlessCredits: $('sn-serverless').value, storageTB: $('sn-storage').value, timeTravelDays: $('sn-tt').value, changePct: $('sn-change').value, failSafe: $('sn-failsafe').checked, egressTB: $('sn-egress').value, egressPrice: $('sn-eprice').value, whName: $('sn-name').value };
  }
  function render() {
    var o = read(), c = cost(o), w = whatIf(o);
    $('sn-bursty').hidden = o.mode !== 'bursty'; $('sn-sched').hidden = o.mode !== 'scheduled';
    fill('sn-results', [['Warehouse credits / month', Math.round(c.warehouseCredits).toLocaleString()], ['Compute cost / month', money(c.computeCost)], ['Cloud services (billed)', money(c.cloudCost)], ['Serverless features', money(c.serverlessCost)], ['Storage (' + c.storageTotalTB.toFixed(2) + ' TB)', money(c.storageCost)], ['Total / month', money(c.total), 'is-good'], ['Total / year', money(c.annual)], ['Billed hours / day', (c.billedMinPerDay / 60).toFixed(1) + ' h'], ['Idle share of billed time', Math.round(c.idleShare * 100) + '%', c.idleShare > 0.25 ? 'is-bad' : '']]);
    var notes = [];
    if (o.mode === 'bursty') notes.push('Warehouse is billed ' + (c.billedMinPerDay / 60).toFixed(1) + ' h/day for ' + (c.activeMinPerDay / 60).toFixed(1) + ' h of real query time. ' + (c.gapMin < nn(o.suspendMin, 1) ? 'Bursts arrive every ~' + Math.round(c.gapMin + nn(o.activeMin)) + ' min, shorter than auto-suspend, so the warehouse stays on.' : 'Each burst pays for a ' + o.suspendMin + '-minute auto-suspend tail.'));
    if (w.suspend1MinSaving > 1) notes.push('A 1-minute auto-suspend would save about ' + money(w.suspend1MinSaving) + '/month (cache is lost on suspend, so test your queries).');
    if (c.cloudFree > 0 || c.cloudGross > 0) notes.push('Cloud services: ' + Math.round(c.cloudGross) + ' credits used, ' + Math.round(c.cloudFree) + ' free (10% of warehouse credits), ' + Math.round(c.cloudBilled) + ' billed.');
    notes.push('Suggested resource-monitor quota (110%): ' + c.monitorQuota.toLocaleString() + ' credits/month.');
    $('sn-note').textContent = notes.join(' ');
    var eb = $('sn-editions'); eb.innerHTML = ''; w.editions.forEach(function (e) { var tr = el('tr'); [e.name, '$' + e.price.toFixed(2), money(e.total), money(e.total * 12)].forEach(function (t) { tr.appendChild(el('td', '', t)); }); eb.appendChild(tr); });
    var sb = $('sn-sizes'); sb.innerHTML = ''; sizeTable(nn(o.price)).forEach(function (s) { var tr = el('tr', s.size === o.size ? 'sel' : ''); [s.size, String(s.credits), '$' + s.perHour.toFixed(2), '$' + s.perSecond.toFixed(4)].forEach(function (t) { tr.appendChild(el('td', '', t)); }); sb.appendChild(tr); });
    $('sn-sql').textContent = sql(o);
  }
  ['sn-preset', 'sn-edition'].forEach(function (id) { $(id).addEventListener('change', function () { applyPreset(); render(); }); });
  ['sn-size', 'sn-clusters', 'sn-mode', 'sn-bursts', 'sn-active', 'sn-window', 'sn-suspend', 'sn-hours', 'sn-days', 'sn-price', 'sn-sprice', 'sn-cloud', 'sn-serverless', 'sn-storage', 'sn-tt', 'sn-change', 'sn-failsafe', 'sn-egress', 'sn-eprice', 'sn-name'].forEach(function (id) { $(id).addEventListener('input', render); $(id).addEventListener('change', render); });
  $('sn-copy').addEventListener('click', function () { var b = this; (navigator.clipboard ? navigator.clipboard.writeText($('sn-sql').textContent) : Promise.reject()).then(function () { b.textContent = 'Copied!'; setTimeout(function () { b.textContent = 'Copy'; }, 1200); }, function () { b.textContent = 'Failed'; }); });
  applyPreset(); render();
})();
