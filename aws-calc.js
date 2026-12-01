// AWS Cost Estimator (calculator style). Prices come from data/aws-prices-<region>.json, built from the public AWS Price List API.
// Pure functions are exposed on window.DMAws so they can be unit-tested; UI wiring is at the bottom.
(function () {
  'use strict';
  var HOURS = 730; // AWS calculator convention: hours in a month

  /* ---------------- pure pricing logic ---------------- */
  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function nn(v, d) { return Math.max(0, num(v, d || 0)); }
  function tieredCost(tiers, qty) {
    var cost = 0; qty = nn(qty);
    (tiers || []).forEach(function (t) {
      var lo = t.from, hi = t.to == null ? Infinity : t.to;
      if (qty > lo) cost += (Math.min(qty, hi) - lo) * t.price;
    });
    return cost;
  }
  function riRate(entry, key) { // returns {hourly, upfront} or null
    var v = entry && entry.ri && entry.ri[key]; return v ? { hourly: v[0], upfront: v[1] } : null;
  }
  function termYears(key) { return key && key.charAt(0) === '3' ? 3 : 1; }
  var PRICING_LABELS = { od: 'On-Demand', '1n': '1 yr Standard RI, No Upfront', '1p': '1 yr Standard RI, Partial Upfront', '1a': '1 yr Standard RI, All Upfront', '3n': '3 yr Standard RI, No Upfront', '3p': '3 yr Standard RI, Partial Upfront', '3a': '3 yr Standard RI, All Upfront' };
  var EBS_KEYS = { gp3: 'gp3', gp2: 'gp2', io1: 'piops', io2: 'io2', st1: 'st1', sc1: 'sc1', standard: 'standard' };

  function lineCost(line, d) {
    var out = { monthly: 0, upfront: 0, items: [], notes: [], group: '', ok: true };
    function add(label, amt) { if (amt) { out.items.push({ label: label, amount: amt }); out.monthly += amt; } }
    var count = nn(line.count, 1);
    switch (line.type) {
      case 'ec2': {
        out.group = 'EC2'; var e = d.ec2[line.os || 'Linux'] && d.ec2[line.os || 'Linux'][line.instanceType];
        if (!e) { out.ok = false; out.notes.push('Instance type not available in this region.'); break; }
        var pr = line.pricing || 'od', hrs = HOURS, rate = e.od, up = 0;
        if (pr !== 'od') { var r = riRate(e, pr); if (r) { rate = r.hourly; up = r.upfront; } else { out.notes.push('That commitment is not offered for this instance; showing On-Demand.'); pr = 'od'; } }
        if (pr === 'od') hrs = line.usage === 'hours' ? Math.min(HOURS, nn(line.hoursPerMonth, HOURS)) : HOURS;
        else out.notes.push('Reserved Instances bill every hour of the term.');
        add(count + ' x ' + line.instanceType + ' (' + (line.os || 'Linux') + ') x ' + hrs + ' h x $' + rate, count * hrs * rate);
        out.upfront = count * up; out.hours = hrs; out.rate = rate; out.pricing = pr;
        break;
      }
      case 'ebs': {
        out.group = 'EBS';
        var vt = line.volType || 'gp3', key = EBS_KEYS[vt], gb = nn(line.sizeGB), n = nn(line.count, 1);
        if (d.ebs[key] == null) { out.ok = false; out.notes.push('Volume type not available in this region.'); break; }
        add(n + ' x ' + gb + ' GB ' + vt + ' storage', n * gb * d.ebs[key]);
        if (vt === 'gp3') {
          var iops = Math.max(0, nn(line.iops, 3000) - 3000), thr = Math.max(0, nn(line.throughput, 125) - 125);
          add('gp3 extra IOPS (' + iops + ')', n * iops * (d.ebs.iops_gp3 || 0)); add('gp3 extra throughput (' + thr + ' MB/s)', n * thr * (d.ebs.thr_gp3 || 0));
        } else if (vt === 'io1') add('io1 provisioned IOPS (' + nn(line.iops) + ')', n * nn(line.iops) * (d.ebs.iops_piops || 0));
        else if (vt === 'io2') add('io2 provisioned IOPS (' + nn(line.iops) + ')', n * nn(line.iops) * (d.ebs.iops_io2 || 0));
        add('Snapshots (' + nn(line.snapshotGB) + ' GB)', nn(line.snapshotGB) * (d.ebs.snapshot || 0));
        break;
      }
      case 'rds': {
        out.group = 'RDS'; var eng = line.engine || 'PostgreSQL', base = eng.replace(' (I/O-Optimized)', ''), aurora = /^Aurora/.test(eng);
        var ent = d.rds.engines[eng] && d.rds.engines[eng][line.instanceType];
        if (!ent) { out.ok = false; out.notes.push('Instance class not available for this engine in this region.'); break; }
        var dep = aurora ? 'single' : (line.deployment === 'multi' ? 'multi' : 'single');
        if (ent[dep] == null) dep = 'single';
        var pr2 = line.pricing || 'od', rate2 = ent[dep], up2 = 0, hrs2 = HOURS;
        if (pr2 !== 'od') { var rr = riRate({ ri: ent['ri_' + dep] }, pr2); if (rr) { rate2 = rr.hourly; up2 = rr.upfront; } else { out.notes.push('That commitment is not offered for this class; showing On-Demand.'); pr2 = 'od'; } }
        if (pr2 === 'od') hrs2 = line.usage === 'hours' ? Math.min(HOURS, nn(line.hoursPerMonth, HOURS)) : HOURS;
        add(count + ' x ' + line.instanceType + ' ' + eng + (aurora ? '' : (dep === 'multi' ? ' Multi-AZ' : ' Single-AZ')) + ' x ' + hrs2 + ' h x $' + rate2, count * hrs2 * rate2);
        out.upfront = count * up2; out.hours = hrs2; out.rate = rate2; out.pricing = pr2;
        var gb2 = nn(line.storageGB);
        if (aurora) {
          var as = d.rds.aurora_storage[base] || {}, ap = as[/I\/O-Optimized/.test(eng) ? 'ioopt' : 'std'];
          add('Aurora storage (' + gb2 + ' GB)', gb2 * (ap || 0));
          if (!/I\/O-Optimized/.test(eng)) add('Aurora I/O (' + nn(line.ioMillions) + ' M requests)', nn(line.ioMillions) * (d.rds.aurora_io[base] || 0));
        } else {
          var st = (d.rds.storage[base] || {})[dep] || {}, vol = line.storageType || 'gp3';
          add(count + ' x ' + gb2 + ' GB ' + vol + ' storage', count * gb2 * (st[vol] || 0));
          var pi = ((d.rds.piops[base] || {})[dep] || {})[vol], tot = nn(line.iops);
          if (vol === 'io1') add('Provisioned IOPS (' + tot + ')', count * tot * (pi || 0));
          else if (vol === 'gp3') { var baseIops = gb2 >= 400 ? 12000 : 3000; add('gp3 extra IOPS (' + Math.max(0, tot - baseIops) + ')', count * Math.max(0, tot - baseIops) * (pi || 0)); }
        }
        add('Extra backup storage (' + nn(line.backupGB) + ' GB)', nn(line.backupGB) * (d.rds.backup[base] || 0));
        break;
      }
      case 's3': {
        out.group = 'S3'; var gb3 = nn(line.gb), cls = line.storageClass === 'ia' ? 'ia' : 'std';
        add('S3 ' + (cls === 'ia' ? 'Standard-IA' : 'Standard') + ' storage (' + gb3 + ' GB)', tieredCost(d.s3[cls], gb3));
        add('PUT/COPY/POST/LIST (' + nn(line.putK) + 'k)', nn(line.putK) * (d.s3.put_per_1000 || 0)); add('GET and other (' + nn(line.getK) + 'k)', nn(line.getK) * (d.s3.get_per_1000 || 0));
        break;
      }
      case 'dto': {
        out.group = 'Data transfer'; var gb4 = nn(line.gb), free = line.freeTier === false ? 0 : 100, bill = Math.max(0, gb4 - free);
        add('Internet egress (' + gb4 + ' GB' + (free ? ', first 100 GB free' : '') + ')', tieredCost(d.dto, bill));
        break;
      }
      case 'nat': {
        out.group = 'NAT Gateway'; add(count + ' NAT gateway(s) x ' + HOURS + ' h', count * HOURS * ((d.nat || {}).hour || 0)); add('Data processed (' + nn(line.gb) + ' GB)', nn(line.gb) * ((d.nat || {}).gb || 0));
        break;
      }
      case 'lb': {
        out.group = 'Load balancer'; var t = (d.elb || {})[line.lbType === 'nlb' ? 'nlb' : 'alb'] || {};
        add(count + ' x ' + (line.lbType === 'nlb' ? 'NLB' : 'ALB') + ' hours', count * HOURS * (t.hour || 0)); add('Capacity units (' + nn(line.lcu, 1) + ' avg per LB)', count * HOURS * nn(line.lcu, 1) * (t.lcu || 0));
        break;
      }
      case 'ipv4': {
        out.group = 'Public IPv4'; add(count + ' public IPv4 address(es) x ' + HOURS + ' h', count * HOURS * ((d.ipv4 || {}).hour || 0));
        break;
      }
      default: out.ok = false; out.notes.push('Unknown service.');
    }
    out.first12 = out.upfront + out.monthly * 12;
    return out;
  }

  function estimate(lines, d) {
    var res = { lines: [], monthly: 0, upfront: 0, first12: 0, groups: {}, onDemandMonthly: 0, savings1yNoUpfront: 0 };
    lines.forEach(function (ln) {
      var c = lineCost(ln, d); res.lines.push(c);
      res.monthly += c.monthly; res.upfront += c.upfront;
      if (c.group) res.groups[c.group] = (res.groups[c.group] || 0) + c.monthly;
      // what would this line cost On-Demand vs 1-year No Upfront Standard RI?
      if ((ln.type === 'ec2' || ln.type === 'rds') && c.ok) {
        var ent = ln.type === 'ec2' ? d.ec2[ln.os || 'Linux'][ln.instanceType] : d.rds.engines[ln.engine || 'PostgreSQL'][ln.instanceType];
        var dep = ln.type === 'ec2' ? null : (/^Aurora/.test(ln.engine || '') ? 'single' : (ln.deployment === 'multi' ? 'multi' : 'single'));
        var od = ent && (ln.type === 'ec2' ? ent.od : ent[dep]);
        var ri = ent && (ln.type === 'ec2' ? riRate(ent, '1n') : riRate({ ri: ent['ri_' + dep] }, '1n'));
        if (od && ri && c.pricing === 'od') res.savings1yNoUpfront += nn(ln.count, 1) * HOURS * (od - ri.hourly);
      }
    });
    res.first12 = res.upfront + res.monthly * 12;
    return res;
  }

  function instanceCatalog(d, os) { // {family: [{type, vcpu, mem, od}]}
    var fam = {}, src = d.ec2[os || 'Linux'] || {};
    Object.keys(src).forEach(function (t) {
      var f = t.split('.')[0]; (fam[f] = fam[f] || []).push({ type: t, vcpu: src[t].vcpu, mem: src[t].mem, od: src[t].od });
    });
    Object.keys(fam).forEach(function (f) { fam[f].sort(function (a, b) { return a.vcpu - b.vcpu || a.od - b.od; }); });
    return fam;
  }
  function rdsCatalog(d, engine) {
    var fam = {}, src = (d.rds.engines[engine] || {});
    Object.keys(src).forEach(function (t) {
      var f = t.replace(/^db\./, '').split('.')[0]; (fam[f] = fam[f] || []).push({ type: t, vcpu: src[t].vcpu, mem: src[t].mem, od: src[t].single || src[t].multi });
    });
    Object.keys(fam).forEach(function (f) { fam[f].sort(function (a, b) { return a.vcpu - b.vcpu || a.od - b.od; }); });
    return fam;
  }
  function toCSV(lines, est, regionName) {
    var rows = [['Service', 'Description', 'Region', 'Upfront (USD)', 'Monthly (USD)', 'First 12 months (USD)']];
    lines.forEach(function (ln, i) {
      var c = est.lines[i]; rows.push([c.group || ln.type, c.items.map(function (x) { return x.label; }).join('; '), regionName, c.upfront.toFixed(2), c.monthly.toFixed(2), c.first12.toFixed(2)]);
    });
    rows.push(['TOTAL', '', regionName, est.upfront.toFixed(2), est.monthly.toFixed(2), est.first12.toFixed(2)]);
    return rows.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n');
  }
  function money(n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  window.DMAws = { HOURS: HOURS, tieredCost: tieredCost, lineCost: lineCost, estimate: estimate, instanceCatalog: instanceCatalog, rdsCatalog: rdsCatalog, toCSV: toCSV, riRate: riRate, PRICING_LABELS: PRICING_LABELS, money: money, defaultLine: null };

  /* ---------------- UI ---------------- */
  var root = document.getElementById('aws-calc'); if (!root) return;
  var $ = function (s) { return root.querySelector(s); };
  var cache = {}, regionsIdx = null, data = null, regionCode = 'us-east-1', lines = [], nextId = 1;
  var TYPES = { ec2: 'EC2 instance', ebs: 'EBS volume', rds: 'RDS / Aurora database', s3: 'S3 storage', dto: 'Data transfer out', nat: 'NAT Gateway', lb: 'Load balancer', ipv4: 'Public IPv4 address' };
  var ICONS = { ec2: '🖥️', ebs: '💽', rds: '🗄️', s3: '🪣', dto: '📤', nat: '🔀', lb: '⚖️', ipv4: '🌐' };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fieldNum(ln, key, label, min, step, onChange) {
    var l = el('label', 'field'); l.appendChild(document.createTextNode(label));
    var i = el('input'); i.type = 'number'; i.min = min == null ? 0 : min; if (step) i.step = step; i.value = ln[key] == null ? '' : ln[key];
    i.addEventListener('input', function () { ln[key] = i.value === '' ? '' : parseFloat(i.value); (onChange || recalc)(); }); l.appendChild(i); return l;
  }
  function fieldSel(ln, key, label, opts, onChange, redraw) {
    var l = el('label', 'field'); l.appendChild(document.createTextNode(label));
    var s = el('select'); opts.forEach(function (o) { var op = el('option', '', o[1]); op.value = o[0]; if (String(ln[key]) === String(o[0])) op.selected = true; s.appendChild(op); });
    s.addEventListener('change', function () { ln[key] = s.value; if (onChange) onChange(); redraw ? redraw() : recalc(); }); l.appendChild(s); return l;
  }
  function pricingOpts(withUsage) { return Object.keys(PRICING_LABELS).map(function (k) { return [k, PRICING_LABELS[k]]; }); }

  function defaults(type) {
    var d = data, o = { id: nextId++, type: type, count: 1 };
    if (type === 'ec2') { o.os = 'Linux'; var cat = instanceCatalog(d, 'Linux'); o.instanceType = cat.m6i ? 'm6i.large' : Object.keys(d.ec2.Linux)[0]; o.pricing = 'od'; o.usage = 'always'; o.hoursPerMonth = 730; }
    if (type === 'ebs') { o.volType = 'gp3'; o.sizeGB = 100; o.iops = 3000; o.throughput = 125; o.snapshotGB = 0; }
    if (type === 'rds') { o.engine = 'PostgreSQL'; o.instanceType = d.rds.engines.PostgreSQL['db.m6g.large'] ? 'db.m6g.large' : Object.keys(d.rds.engines.PostgreSQL)[0]; o.deployment = 'multi'; o.pricing = 'od'; o.usage = 'always'; o.hoursPerMonth = 730; o.storageGB = 100; o.storageType = 'gp3'; o.iops = 3000; o.backupGB = 0; o.ioMillions = 0; }
    if (type === 's3') { o.storageClass = 'std'; o.gb = 500; o.putK = 100; o.getK = 1000; }
    if (type === 'dto') { o.gb = 300; o.freeTier = true; }
    if (type === 'nat') { o.count = 1; o.gb = 200; }
    if (type === 'lb') { o.lbType = 'alb'; o.lcu = 2; }
    if (type === 'ipv4') { o.count = 3; }
    return o;
  }
  window.DMAws.defaultLine = function (t) { return defaults(t); };

  function familySizeSelectors(box, ln, catalog, onType) {
    var fams = Object.keys(catalog).sort(), cur = (ln.instanceType || '').split('.')[0];
    if (!catalog[cur]) { cur = fams[0]; ln.instanceType = catalog[cur][0].type; }
    var fl = el('label', 'field'); fl.appendChild(document.createTextNode('Instance family')); var fs = el('select');
    fams.forEach(function (f) { var o = el('option', '', f); o.value = f; if (f === cur) o.selected = true; fs.appendChild(o); }); fl.appendChild(fs);
    var sl = el('label', 'field'); sl.appendChild(document.createTextNode('Size')); var ss = el('select');
    function fillSizes() { ss.innerHTML = ''; catalog[fs.value].forEach(function (x) { var o = el('option', '', x.type.split('.').slice(1).join('.') + ' (' + x.vcpu + ' vCPU, ' + (x.mem || '?') + ' GiB)'); o.value = x.type; if (x.type === ln.instanceType) o.selected = true; ss.appendChild(o); }); if (!ss.value) ss.selectedIndex = 0; ln.instanceType = ss.value; }
    fillSizes(); sl.appendChild(ss);
    fs.addEventListener('change', function () { ln.instanceType = catalog[fs.value][0].type; fillSizes(); onType(); });
    ss.addEventListener('change', function () { ln.instanceType = ss.value; onType(); });
    box.appendChild(fl); box.appendChild(sl);
  }

  function drawLine(ln) {
    var card = ln.node || (ln.node = el('div', 'aws-line')); card.innerHTML = ''; card.dataset.type = ln.type;
    var head = el('div', 'aws-line-head'); head.appendChild(el('strong', '', ICONS[ln.type] + ' ' + TYPES[ln.type]));
    var cost = el('span', 'aws-line-cost'); cost.setAttribute('aria-live', 'polite'); ln.costEl = cost; head.appendChild(cost);
    var dup = el('button', 'aws-mini', 'Duplicate'); dup.type = 'button'; dup.addEventListener('click', function () { var c = JSON.parse(JSON.stringify(ln, function (k, v) { return k === 'node' || k === 'costEl' || k === 'descEl' ? undefined : v; })); c.id = nextId++; lines.splice(lines.indexOf(ln) + 1, 0, c); renderLines(); });
    var rm = el('button', 'aws-mini aws-del', 'Remove'); rm.type = 'button'; rm.setAttribute('aria-label', 'Remove ' + TYPES[ln.type]); rm.addEventListener('click', function () { lines.splice(lines.indexOf(ln), 1); renderLines(); });
    head.appendChild(dup); head.appendChild(rm); card.appendChild(head);
    var g = el('div', 'tool-grid four'); card.appendChild(g); var redraw = function () { drawLine(ln); recalc(); };
    if (ln.type === 'ec2') {
      g.appendChild(fieldSel(ln, 'os', 'Operating system', [['Linux', 'Linux'], ['Windows', 'Windows']], function () { var c = instanceCatalog(data, ln.os); if (!data.ec2[ln.os][ln.instanceType]) ln.instanceType = c[Object.keys(c).sort()[0]][0].type; }, redraw));
      familySizeSelectors(g, ln, instanceCatalog(data, ln.os), recalc);
      g.appendChild(fieldNum(ln, 'count', 'Number of instances', 1));
      g.appendChild(fieldSel(ln, 'pricing', 'Pricing model', pricingOpts(), null, redraw));
      if (ln.pricing === 'od') {
        g.appendChild(fieldSel(ln, 'usage', 'Usage', [['always', 'Always on (730 h/month)'], ['hours', 'Custom hours per month']], null, redraw));
        if (ln.usage === 'hours') g.appendChild(fieldNum(ln, 'hoursPerMonth', 'Hours per month (max 730)', 0));
      }
    } else if (ln.type === 'ebs') {
      g.appendChild(fieldSel(ln, 'volType', 'Volume type', [['gp3', 'General Purpose SSD (gp3)'], ['gp2', 'General Purpose SSD (gp2)'], ['io1', 'Provisioned IOPS SSD (io1)'], ['io2', 'Provisioned IOPS SSD (io2)'], ['st1', 'Throughput Optimized HDD (st1)'], ['sc1', 'Cold HDD (sc1)'], ['standard', 'Magnetic (standard)']], null, redraw));
      g.appendChild(fieldNum(ln, 'count', 'Number of volumes', 1)); g.appendChild(fieldNum(ln, 'sizeGB', 'Size per volume (GB)', 1));
      if (ln.volType === 'gp3') { g.appendChild(fieldNum(ln, 'iops', 'IOPS (3,000 included)', 3000)); g.appendChild(fieldNum(ln, 'throughput', 'Throughput MB/s (125 included)', 125)); }
      else if (ln.volType === 'io1' || ln.volType === 'io2') g.appendChild(fieldNum(ln, 'iops', 'Provisioned IOPS', 0));
      g.appendChild(fieldNum(ln, 'snapshotGB', 'Snapshot storage (GB)', 0));
    } else if (ln.type === 'rds') {
      var engs = Object.keys(data.rds.engines).sort();
      g.appendChild(fieldSel(ln, 'engine', 'Engine', engs.map(function (e) { return [e, e]; }), function () { var c = rdsCatalog(data, ln.engine), f = Object.keys(c).sort()[0]; if (!data.rds.engines[ln.engine][ln.instanceType]) ln.instanceType = c[f][0].type; }, redraw));
      familySizeSelectors(g, ln, rdsCatalog(data, ln.engine), recalc);
      g.appendChild(fieldNum(ln, 'count', 'Number of instances', 1));
      if (!/^Aurora/.test(ln.engine)) g.appendChild(fieldSel(ln, 'deployment', 'Deployment', [['single', 'Single-AZ'], ['multi', 'Multi-AZ']], null, recalc));
      g.appendChild(fieldSel(ln, 'pricing', 'Pricing model', pricingOpts(), null, redraw));
      if (ln.pricing === 'od') { g.appendChild(fieldSel(ln, 'usage', 'Usage', [['always', 'Always on (730 h/month)'], ['hours', 'Custom hours per month']], null, redraw)); if (ln.usage === 'hours') g.appendChild(fieldNum(ln, 'hoursPerMonth', 'Hours per month (max 730)', 0)); }
      g.appendChild(fieldNum(ln, 'storageGB', 'Storage (GB)', 1));
      if (!/^Aurora/.test(ln.engine)) { g.appendChild(fieldSel(ln, 'storageType', 'Storage type', [['gp3', 'General Purpose SSD (gp3)'], ['gp2', 'General Purpose SSD (gp2)'], ['io1', 'Provisioned IOPS (io1)']], null, redraw)); if (ln.storageType !== 'gp2') g.appendChild(fieldNum(ln, 'iops', ln.storageType === 'io1' ? 'Provisioned IOPS' : 'Total IOPS (baseline included)', 0)); }
      else if (!/I\/O-Optimized/.test(ln.engine)) g.appendChild(fieldNum(ln, 'ioMillions', 'I/O requests (millions / month)', 0));
      g.appendChild(fieldNum(ln, 'backupGB', 'Extra backup storage (GB)', 0));
    } else if (ln.type === 's3') {
      g.appendChild(fieldSel(ln, 'storageClass', 'Storage class', [['std', 'S3 Standard'], ['ia', 'S3 Standard-IA']], null, recalc)); g.appendChild(fieldNum(ln, 'gb', 'Storage (GB)', 0));
      g.appendChild(fieldNum(ln, 'putK', 'PUT/COPY/POST/LIST (thousands)', 0)); g.appendChild(fieldNum(ln, 'getK', 'GET and other (thousands)', 0));
    } else if (ln.type === 'dto') {
      g.appendChild(fieldNum(ln, 'gb', 'Data out to the internet (GB / month)', 0));
      g.appendChild(fieldSel(ln, 'freeTier', 'Free allowance', [['true', 'First 100 GB / month free'], ['false', 'Do not apply']], function () { ln.freeTier = ln.freeTier === true || ln.freeTier === 'true'; }, recalc));
    } else if (ln.type === 'nat') { g.appendChild(fieldNum(ln, 'count', 'NAT gateways', 0)); g.appendChild(fieldNum(ln, 'gb', 'Data processed (GB / month)', 0)); }
    else if (ln.type === 'lb') { g.appendChild(fieldSel(ln, 'lbType', 'Type', [['alb', 'Application (ALB)'], ['nlb', 'Network (NLB)']], null, recalc)); g.appendChild(fieldNum(ln, 'count', 'Load balancers', 1)); g.appendChild(fieldNum(ln, 'lcu', 'Avg capacity units per LB', 0, '0.1')); }
    else if (ln.type === 'ipv4') g.appendChild(fieldNum(ln, 'count', 'Public IPv4 addresses', 0));
    var desc = el('ul', 'aws-items'); ln.descEl = desc; card.appendChild(desc);
    return card;
  }
  function recalc() {
    if (!data) return;
    var est = estimate(lines, data), L = $('#aws-lines');
    lines.forEach(function (ln, i) {
      var c = est.lines[i]; if (!ln.costEl) return;
      ln.costEl.textContent = c.ok ? 'Monthly ' + money(c.monthly) + (c.upfront ? ' + upfront ' + money(c.upfront) : '') : 'Unavailable';
      ln.node.classList.toggle('aws-bad', !c.ok);
      ln.descEl.innerHTML = ''; c.items.forEach(function (it) { ln.descEl.appendChild(el('li', '', it.label + ': ' + money(it.amount))); }); c.notes.forEach(function (n) { ln.descEl.appendChild(el('li', 'aws-note', n)); });
    });
    $('#aws-empty').hidden = lines.length > 0;
    $('#aws-monthly').textContent = money(est.monthly); $('#aws-upfront').textContent = money(est.upfront); $('#aws-first12').textContent = money(est.first12);
    var gl = $('#aws-groups'); gl.innerHTML = ''; var max = Math.max.apply(null, Object.keys(est.groups).map(function (k) { return est.groups[k]; }).concat([1]));
    Object.keys(est.groups).sort(function (a, b) { return est.groups[b] - est.groups[a]; }).forEach(function (k) {
      var row = el('div', 'aws-grow'); row.appendChild(el('span', '', k)); var bar = el('div', 'aws-gbar'); var f = el('div', 'aws-gfill'); f.style.width = (est.groups[k] / max * 100) + '%'; bar.appendChild(f); row.appendChild(bar); row.appendChild(el('strong', '', money(est.groups[k]))); gl.appendChild(row);
    });
    $('#aws-tip').textContent = est.savings1yNoUpfront > 1 ? 'Tip: committing the On-Demand EC2/RDS lines to a 1-year Standard RI (No Upfront) would save about ' + money(est.savings1yNoUpfront) + ' per month if they run 24/7.' : '';
    root.__est = est;
  }
  function renderLines() { var L = $('#aws-lines'); L.innerHTML = ''; lines.forEach(function (ln) { L.appendChild(drawLine(ln)); }); recalc(); }
  function addLine(t) { lines.push(defaults(t)); renderLines(); }
  function loadExample() {
    lines = []; nextId = 1;
    var m = function (t, patch) { var o = defaults(t); Object.keys(patch || {}).forEach(function (k) { o[k] = patch[k]; }); lines.push(o); };
    m('ec2', { count: 2 }); m('ebs', { count: 2, sizeGB: 100 }); m('rds', { count: 1 }); m('s3', {}); m('dto', {}); m('lb', {}); m('nat', {}); m('ipv4', { count: 3 });
    renderLines();
  }
  function setStatus(msg, bad) { var s = $('#aws-status'); s.textContent = msg; s.className = 'tool-note' + (bad ? ' tool-error' : ''); }
  function loadRegion(code) {
    regionCode = code; var f = regionsIdx.regions[code].file; setStatus('Loading ' + regionsIdx.regions[code].name + ' prices...');
    var done = function (d) { data = d; var p = d.published; setStatus('Prices: AWS Price List API (EC2 ' + p.EC2 + ', RDS ' + p.RDS + ', S3 ' + p.S3 + '). On-Demand and Standard Reserved Instance list prices in USD, no free tier or taxes.');
      lines.forEach(function (ln) { // keep the estimate, fix anything unavailable in the new region
        if (ln.type === 'ec2' && !d.ec2[ln.os || 'Linux'][ln.instanceType]) { var c = instanceCatalog(d, ln.os); ln.instanceType = c[Object.keys(c).sort()[0]][0].type; }
        if (ln.type === 'rds' && !(d.rds.engines[ln.engine] && d.rds.engines[ln.engine][ln.instanceType])) { var r = rdsCatalog(d, ln.engine); ln.instanceType = r[Object.keys(r).sort()[0]][0].type; }
      });
      if (!lines.length) loadExample(); else renderLines(); root.classList.add('ready'); };
    if (cache[code]) return done(cache[code]);
    fetch(f).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (d) { cache[code] = d; done(d); }).catch(function () { setStatus('Could not load price data (' + f + '). Serve the site over http(s) and try again.', true); });
  }
  fetch('data/aws-regions.json').then(function (r) { return r.json(); }).then(function (idx) {
    regionsIdx = idx; var sel = $('#aws-region'); sel.innerHTML = '';
    Object.keys(idx.regions).forEach(function (c) { var o = el('option', '', idx.regions[c].name + ' (' + c + ')'); o.value = c; if (c === regionCode) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', function () { loadRegion(sel.value); });
    loadRegion(regionCode);
  }).catch(function () { setStatus('Could not load data/aws-regions.json. Serve the site over http(s).', true); });
  root.querySelectorAll('[data-aws-add]').forEach(function (b) { b.addEventListener('click', function () { if (data) addLine(b.dataset.awsAdd); }); });
  $('#aws-example').addEventListener('click', function () { if (data) loadExample(); });
  $('#aws-clear').addEventListener('click', function () { lines = []; renderLines(); });
  $('#aws-csv').addEventListener('click', function () {
    if (!data) return; var csv = toCSV(lines, estimate(lines, data), regionsIdx.regions[regionCode].name);
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'aws-estimate-' + regionCode + '.csv'; document.body.appendChild(a); a.click(); a.remove();
  });
  $('#aws-copy').addEventListener('click', function () {
    if (!data) return; var e = estimate(lines, data), b = this, t = 'AWS estimate (' + regionsIdx.regions[regionCode].name + ')\n' + lines.map(function (ln, i) { return '- ' + (e.lines[i].group || ln.type) + ': ' + e.lines[i].items.map(function (x) { return x.label; }).join('; ') + ' = ' + money(e.lines[i].monthly) + '/mo'; }).join('\n') + '\nMonthly: ' + money(e.monthly) + '\nUpfront: ' + money(e.upfront) + '\nFirst 12 months: ' + money(e.first12);
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { b.textContent = 'Copied!'; setTimeout(function () { b.textContent = 'Copy summary'; }, 1200); }, function () { b.textContent = 'Failed'; });
  });
  window.__awsState = function () { return { lines: lines, data: data, region: regionCode, est: root.__est }; };
})();
