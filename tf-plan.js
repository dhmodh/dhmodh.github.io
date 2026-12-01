// Terraform plan analyzer. Understands `terraform plan` text and `terraform show -json plan.json`.
// Pure functions on window.DMTf (unit-tested); UI wiring at the bottom. Nothing leaves the browser.
(function () {
  'use strict';
  var STATEFUL = /^(aws_db_instance|aws_rds_\w+|aws_dynamodb_table|aws_s3_bucket|aws_elasticache_\w+|aws_redshift_\w+|aws_docdb_\w+|aws_neptune_\w+|aws_efs_file_system|aws_ebs_volume|aws_kms_key|aws_secretsmanager_secret|aws_opensearch_domain|aws_elasticsearch_domain|aws_mq_broker|aws_msk_cluster|google_sql_database_instance|google_bigquery_dataset|google_storage_bucket|azurerm_(mssql|postgresql|mysql|mariadb|cosmosdb|storage)_\w+|snowflake_\w*(database|schema|table|warehouse|role|user|stage|pipe|share)\w*)$/;
  var ACTION_ORDER = ['replace', 'destroy', 'forget', 'update', 'create', 'import', 'move', 'read', 'drift'];
  var ADDR = /^((?:module\.[^.\[]+(?:\[[^\]]*\])?\.)*)(data\.)?([^.\[\s]+)\.([^.\[\s]+)(\[[^\]]*\])?$/;

  function parseAddr(addr) {
    var m = ADDR.exec(addr);
    if (!m) return { module: '', mode: 'managed', type: addr.split('.').slice(-2)[0] || addr, name: addr.split('.').pop(), index: '' };
    return { module: (m[1] || '').replace(/\.$/, ''), mode: m[2] ? 'data' : 'managed', type: m[3], name: m[4], index: m[5] || '' };
  }
  function riskOf(r) {
    var stateful = STATEFUL.test(r.type);
    r.stateful = stateful;
    if ((r.action === 'destroy' || r.action === 'replace') && stateful && r.mode !== 'data') r.risk = 'critical';
    else if (r.action === 'destroy' || r.action === 'replace') r.risk = 'warning';
    else if (r.action === 'forget' && stateful) r.risk = 'warning';
    else if (r.action === 'update' && stateful) r.risk = 'caution';
    else r.risk = 'ok';
    return r;
  }
  function blank(addr, action) {
    var a = parseAddr(addr);
    return { addr: addr, module: a.module, mode: a.mode, type: a.type, name: a.name, index: a.index, provider: (a.type.split('_')[0] || ''), action: action, reason: '', forces: [], changes: [], data: a.mode === 'data', importId: '', movedTo: '', movedFrom: '' };
  }

  /* ---------------- text plan parser ---------------- */
  function stripAnsi(s) { return String(s || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, ''); }
  function classifyHeader(rest) {
    var m;
    if (/will be created/.test(rest)) return { action: 'create' };
    if (/will be updated in-place/.test(rest)) return { action: 'update' };
    if (/(must be replaced|will be replaced|is tainted, so must be replaced)/.test(rest)) return { action: 'replace', reason: /tainted/.test(rest) ? 'tainted' : /as requested/.test(rest) ? 'replace requested (-replace)' : /replace_triggered_by/.test(rest) ? 'replace_triggered_by' : '' };
    if (/will be destroyed|will be deleted/.test(rest)) return { action: 'destroy' };
    if (/will be read during apply/.test(rest)) return { action: 'read' };
    if (/will be imported/.test(rest)) return { action: 'import' };
    if ((m = /has moved to (\S+)/.exec(rest))) return { action: 'move', movedTo: m[1] };
    if (/will no longer be managed by Terraform/.test(rest)) return { action: 'forget' };
    if (/has changed/.test(rest)) return { action: 'drift', reason: 'changed outside of Terraform' };
    if (/has been deleted/.test(rest)) return { action: 'drift', reason: 'deleted outside of Terraform' };
    return null;
  }
  function parseAttrLine(ln) {
    var forces = /#\s*forces replacement/.test(ln);
    var s = ln.replace(/\s+#\s*forces replacement.*$/, '');
    var m = /^(\s*)(-\/\+|\+\/-|[~+\-])?\s*("?[A-Za-z0-9_.\-\/]+"?|\[\d+\])\s*=\s*(.*)$/.exec(s);
    if (m) return { indent: m[1].length, sym: m[2] || '', name: m[3].replace(/^"|"$/g, ''), value: m[4], forces: forces };
    m = /^(\s*)(-\/\+|\+\/-|[~+\-])?\s*([A-Za-z0-9_\-]+)(?:\s+"([^"]*)")?\s*\{\s*$/.exec(s);
    if (m && !/^(resource|data)$/.test(m[3])) return { indent: m[1].length, sym: m[2] || '', name: m[3] + (m[4] ? '["' + m[4] + '"]' : ''), value: '{', forces: forces, block: true };
    return null;
  }
  function parseText(text) {
    var lines = stripAnsi(text).split('\n'), res = [], outputs = [], cur = null, stack = [], inOutputs = false, inDrift = false, hasSummary = false, sum = null, noChanges = false;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (/Objects have changed outside of Terraform/.test(ln)) { inDrift = true; cur = null; continue; }
      if (/Terraform will perform the following actions|Terraform used the selected providers to generate the following execution plan/.test(ln)) { inDrift = false; inOutputs = false; cur = null; continue; }
      if (/^\s*Changes to Outputs:/.test(ln)) { inOutputs = true; cur = null; continue; }
      var ps = /Plan:\s*(?:(\d+)\s+to import,\s*)?(\d+)\s+to add,\s*(\d+)\s+to change,\s*(\d+)\s+to destroy/.exec(ln);
      if (ps) { hasSummary = true; sum = { imports: +(ps[1] || 0), add: +ps[2], change: +ps[3], destroy: +ps[4] }; cur = null; continue; }
      if (/No changes\.|Your infrastructure matches the configuration|Infrastructure matches the configuration/.test(ln)) noChanges = true;
      var h = /^\s*#\s+(\S+)\s+(.*)$/.exec(ln);
      if (h && /[.]/.test(h[1]) && !/^\(/.test(h[1])) {
        var cl = classifyHeader(h[2]);
        if (cl) {
          var r = blank(h[1], inDrift ? 'drift' : cl.action); if (cl.reason) r.reason = cl.reason; if (cl.movedTo) r.movedTo = cl.movedTo;
          if (inDrift && cl.action !== 'drift') r.reason = 'drift: ' + cl.action; res.push(r); cur = r; stack = []; inOutputs = false; continue;
        }
      }
      var rb = /^\s*(?:[~+\-]|-\/\+|\+\/-|<=)?\s*(resource|data)\s+"([^"]+)"\s+"([^"]+)"\s*\{/.exec(ln);
      if (rb && cur) { cur.type = rb[2]; cur.name = rb[3]; cur.provider = rb[2].split('_')[0]; continue; }
      var bc = /^\s*#\s*\(because (.*)\)\s*$/.exec(ln); if (bc && cur) { cur.reason = bc[1]; continue; }
      var note = /^\s*#\s*\((.+)\)\s*$/.exec(ln);
      if (note && cur && !/unchanged (attribute|block)|moved from|imported from/.test(note[1])) { if (!cur.reason) cur.reason = note[1]; continue; }
      var mv = /^\s*#\s*\(moved from (\S+?)\)\s*$/.exec(ln); if (mv && cur) { cur.movedFrom = mv[1]; continue; }
      var imp = /^\s*#\s*\(imported from "([^"]*)"\)\s*$/.exec(ln); if (imp && cur) { cur.importId = imp[1]; continue; }
      if (inOutputs) {
        var o = /^\s*([~+\-])\s+("?[\w.\-]+"?)\s*=\s*(.*)$/.exec(ln);
        if (o) { var ov = o[3], ch = /^(.*?)\s+->\s+(.*)$/.exec(ov); outputs.push({ name: o[2].replace(/"/g, ''), op: o[1] === '+' ? 'add' : o[1] === '-' ? 'remove' : 'change', before: ch ? ch[1] : (o[1] === '-' ? ov : ''), after: ch ? ch[2] : (o[1] === '+' ? ov : '') }); }
        continue;
      }
      if (!cur) continue;
      if (/^\s*[}\]],?\s*$/.test(ln)) { if (stack.length) stack.pop(); continue; }
      var a = parseAttrLine(ln);
      if (!a) continue;
      while (stack.length && stack[stack.length - 1].indent >= a.indent) stack.pop();
      var path = stack.map(function (x) { return x.name; }).concat([a.name]).join('.');
      if (a.value === '{' || a.value === '[' || (a.block)) { stack.push({ indent: a.indent, name: a.name }); if (a.forces && cur.forces.indexOf(path) === -1) cur.forces.push(path); continue; }
      if (a.sym === '') { // unchanged context line: only interesting for imported / forgotten resources
        if (cur.action === 'import' || cur.action === 'forget') {
          if (a.name === 'id' && cur.action === 'import') cur.importId = a.value.replace(/^"|"$/g, '');
          if (cur.changes.length < 300) cur.changes.push({ path: path, op: 'keep', before: cur.action === 'forget' ? a.value : '', after: cur.action === 'import' ? a.value : '', forces: false, sensitive: /\(sensitive value\)/.test(a.value), unknown: false });
        }
        continue;
      }
      var op = a.sym === '+' ? 'add' : a.sym === '-' ? 'remove' : 'change', before = '', after = '';
      var two = /^(.*?)\s+->\s+(.*)$/.exec(a.value);
      if (a.sym === '~' && two) { before = two[1]; after = two[2]; } else if (a.sym === '-') before = a.value; else after = a.value;
      if (/^\[?\s*$/.test(a.value) && a.sym === '~') continue;
      if (a.forces && cur.forces.indexOf(path) === -1) cur.forces.push(path);
      if (cur.changes.length < 300) cur.changes.push({ path: path, op: op, before: before, after: after, forces: a.forces, sensitive: /\(sensitive value\)/.test(a.value), unknown: /known after apply/.test(after) });
    }
    return { resources: res, outputs: outputs, summary: sum, hasSummary: hasSummary, noChanges: noChanges, source: 'text' };
  }

  /* ---------------- JSON plan parser ---------------- */
  function flatten(v, prefix, out) {
    out = out || {}; prefix = prefix || '';
    if (v !== null && typeof v === 'object') {
      var keys = Array.isArray(v) ? v.map(function (_, i) { return i; }) : Object.keys(v);
      if (!keys.length && prefix) out[prefix] = Array.isArray(v) ? '[]' : '{}';
      keys.forEach(function (k) { flatten(v[k], prefix ? prefix + (Array.isArray(v) ? '[' + k + ']' : '.' + k) : String(k), out); });
    } else if (prefix && v !== null) out[prefix] = v; // unset (null) attributes are skipped so they are not shown as noise
    return out;
  }
  function pathStr(arr) { return arr.map(function (p, i) { return typeof p === 'number' ? '[' + p + ']' : (i ? '.' : '') + p; }).join(''); }
  function show(v) { if (v === undefined || v === null) return ''; return JSON.stringify(v); }
  function mapActions(c) {
    var a = (c && c.actions) || [];
    if (c && c.importing && (a.length === 1 && (a[0] === 'no-op' || a[0] === 'update' || a[0] === 'create'))) return 'import';
    if (a.length === 2) return 'replace';
    if (a.length === 1) return { 'create': 'create', 'update': 'update', 'delete': 'destroy', 'read': 'read', 'forget': 'forget', 'no-op': 'noop' }[a[0]] || 'noop';
    return 'noop';
  }
  function parseJson(obj) {
    var res = [], outputs = [];
    (obj.resource_changes || []).forEach(function (rc) {
      var c = rc.change || {}, act = mapActions(c); if (act === 'noop') return;
      var r = blank(rc.address, act); r.type = rc.type || r.type; r.name = rc.name || r.name; r.mode = rc.mode || r.mode; r.data = r.mode === 'data'; r.provider = (rc.provider_name || '').split('/').pop() || r.provider;
      r.index = rc.index !== undefined ? '[' + (typeof rc.index === 'number' ? rc.index : JSON.stringify(rc.index)) + ']' : r.index; r.module = rc.module_address || r.module;
      if (rc.action_reason) r.reason = String(rc.action_reason).replace(/_/g, ' ');
      if (c.importing) r.importId = c.importing.id || '';
      var before = flatten(c.before || {}), after = flatten(c.after || {}), unk = flatten(c.after_unknown || {}), bs = flatten(c.before_sensitive || {}), as = flatten(c.after_sensitive || {});
      r.forces = (c.replace_paths || []).map(pathStr);
      var keys = {}; Object.keys(before).forEach(function (k) { keys[k] = 1; }); Object.keys(after).forEach(function (k) { keys[k] = 1; }); Object.keys(unk).forEach(function (k) { if (unk[k] === true) keys[k] = 1; });
      Object.keys(keys).sort().forEach(function (k) {
        if (r.changes.length >= 300) return;
        var b = before[k], a = after[k], u = unk[k] === true, sens = bs[k] === true || as[k] === true;
        var inB = k in before, inA = k in after;
        if (act === 'create' || act === 'import' || act === 'read') { if (inA || u) r.changes.push({ path: k, op: 'add', before: '', after: u ? '(known after apply)' : (sens ? '(sensitive value)' : show(a)), forces: false, sensitive: sens, unknown: u }); return; }
        if (act === 'destroy' || act === 'forget') { if (inB) r.changes.push({ path: k, op: 'remove', before: sens ? '(sensitive value)' : show(b), after: '', forces: false, sensitive: sens, unknown: false }); return; }
        var changed = (inB !== inA) || (JSON.stringify(b) !== JSON.stringify(a)) || u;
        if (changed) r.changes.push({ path: k, op: !inB ? 'add' : !inA && !u ? 'remove' : 'change', before: inB ? (sens ? '(sensitive value)' : show(b)) : '', after: u ? '(known after apply)' : inA ? (sens ? '(sensitive value)' : show(a)) : '', forces: r.forces.indexOf(k) !== -1, sensitive: sens, unknown: u });
      });
      res.push(r);
    });
    Object.keys(obj.output_changes || {}).forEach(function (name) {
      var o = obj.output_changes[name], a = (o.actions || [])[0];
      if (!a || a === 'no-op') return;
      outputs.push({ name: name, op: a === 'create' ? 'add' : a === 'delete' ? 'remove' : 'change', before: o.before_sensitive ? '(sensitive value)' : show(o.before), after: o.after_unknown ? '(known after apply)' : o.after_sensitive ? '(sensitive value)' : show(o.after) });
    });
    (obj.resource_drift || []).forEach(function (rc) { var r = blank(rc.address, 'drift'); r.reason = 'changed outside of Terraform'; res.push(r); });
    return { resources: res, outputs: outputs, summary: null, hasSummary: false, noChanges: !res.length && Array.isArray(obj.resource_changes), source: 'json', terraformVersion: obj.terraform_version || '' };
  }

  /* ---------------- assemble ---------------- */
  function parsePlan(raw) {
    var txt = String(raw || ''), t = txt.trim(), base;
    if (/^\{/.test(t)) { try { var j = JSON.parse(t); if (j && (j.resource_changes || j.format_version || j.planned_values)) base = parseJson(j); } catch (e) { /* fall through to text */ } }
    if (!base) base = parseText(txt);
    var res = base.resources.map(riskOf);
    var counts = { create: 0, update: 0, replace: 0, destroy: 0, import: 0, read: 0, forget: 0, move: 0, drift: 0 };
    var byType = {}, byProvider = {}, byModule = {};
    res.forEach(function (r) {
      counts[r.action] = (counts[r.action] || 0) + 1;
      if (r.action === 'drift' || r.action === 'read' || r.data) return;
      var t = (byType[r.type] = byType[r.type] || {}); t[r.action] = (t[r.action] || 0) + 1;
      var p = (byProvider[r.provider || 'other'] = byProvider[r.provider || 'other'] || {}); p[r.action] = (p[r.action] || 0) + 1;
      var m = r.module || '(root)'; var mm = (byModule[m] = byModule[m] || {}); mm[r.action] = (mm[r.action] || 0) + 1;
    });
    var derived = { add: counts.create + counts.replace, change: counts.update, destroy: counts.destroy + counts.replace, imports: counts.import };
    var out = {
      source: base.source, terraformVersion: base.terraformVersion || '', resources: res, outputs: base.outputs, counts: counts, byType: byType, byProvider: byProvider, byModule: byModule,
      add: base.hasSummary ? base.summary.add : derived.add, change: base.hasSummary ? base.summary.change : derived.change, destroy: base.hasSummary ? base.summary.destroy : derived.destroy,
      imports: base.hasSummary ? base.summary.imports : derived.imports, hasSummary: base.hasSummary, noChanges: base.noChanges
    };
    out.critical = res.filter(function (r) { return r.risk === 'critical'; }); out.warnings = res.filter(function (r) { return r.risk === 'warning'; });
    out.recognised = res.length > 0 || out.hasSummary || out.noChanges;
    out.verdict = !out.recognised ? 'unknown' : out.critical.length ? 'critical' : (out.warnings.length || out.destroy > 0) ? 'warning' : 'ok';
    return out;
  }
  function sortResources(res) {
    var rr = { critical: 0, warning: 1, caution: 2, ok: 3 };
    return res.slice().sort(function (a, b) { return ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action) || rr[a.risk] - rr[b.risk] || a.addr.localeCompare(b.addr); });
  }
  function summaryText(p) {
    var L = ['Terraform plan summary' + (p.source === 'json' ? ' (JSON plan)' : ''), 'Plan: ' + p.imports + ' to import, ' + p.add + ' to add, ' + p.change + ' to change, ' + p.destroy + ' to destroy', 'Verdict: ' + p.verdict.toUpperCase() + (p.critical.length ? ' (' + p.critical.length + ' critical)' : '')];
    sortResources(p.resources).forEach(function (r) { if (r.action === 'drift') return; L.push('- ' + r.action.toUpperCase() + ' ' + r.addr + (r.risk === 'critical' ? '  [CRITICAL: stateful]' : '') + (r.forces.length ? '  (forces replacement: ' + r.forces.join(', ') + ')' : '')); });
    return L.join('\n');
  }
  window.DMTf = { parsePlan: parsePlan, parseAddr: parseAddr, parseText: parseText, parseJson: parseJson, flatten: flatten, sortResources: sortResources, summaryText: summaryText, STATEFUL: STATEFUL, ACTION_ORDER: ACTION_ORDER };

  /* ---------------- UI ---------------- */
  var root = document.getElementById('tf-analyzer'); if (!root) return;
  var $ = function (s) { return root.querySelector(s); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  var LABEL = { create: 'Create', update: 'Update in-place', replace: 'Replace', destroy: 'Destroy', import: 'Import', read: 'Read', forget: 'Remove from state', move: 'Move', drift: 'Drift' };
  var SAMPLE_TEXT = 'Terraform will perform the following actions:\n\n  # aws_security_group.db will be updated in-place\n  ~ resource "aws_security_group" "db" {\n        id          = "sg-0abc"\n      ~ description = "old rule" -> "new rule"\n      ~ ingress {\n          ~ from_port = 5432 -> 5433\n        }\n    }\n\n  # aws_db_instance.orders must be replaced\n-/+ resource "aws_db_instance" "orders" {\n      ~ identifier = "orders-old" -> "orders" # forces replacement\n      ~ engine     = "postgres" -> "mysql" # forces replacement\n      ~ endpoint   = "orders-old.abc.rds.amazonaws.com" -> (known after apply)\n    }\n\n  # aws_cloudwatch_metric_alarm.cpu will be created\n  + resource "aws_cloudwatch_metric_alarm" "cpu" {\n      + alarm_name          = "orders-cpu-high"\n      + comparison_operator = "GreaterThanThreshold"\n      + threshold           = 80\n      + arn                 = (known after apply)\n    }\n\n  # module.network.aws_subnet.private["a"] will be created\n  + resource "aws_subnet" "private" {\n      + cidr_block = "10.0.1.0/24"\n      + vpc_id     = "vpc-123"\n    }\n\n  # aws_s3_bucket.old_logs will be destroyed\n  # (because aws_s3_bucket.old_logs is not in configuration)\n  - resource "aws_s3_bucket" "old_logs" {\n      - bucket = "acme-old-logs" -> null\n    }\n\n  # aws_instance.web will be imported\n    resource "aws_instance" "web" {\n        ami           = "ami-0123"\n        instance_type = "t3.micro"\n        id            = "i-0abc123"\n    }\n\n  # aws_iam_role.legacy will no longer be managed by Terraform, but will not be destroyed\n  # (destroy = false is set in the configuration)\n    resource "aws_iam_role" "legacy" {\n        name = "legacy-role"\n    }\n\nPlan: 1 to import, 3 to add, 1 to change, 2 to destroy.\n\nChanges to Outputs:\n  + db_endpoint = (known after apply)\n  ~ app_url     = "http://old" -> "https://new"';
  var SAMPLE_JSON = JSON.stringify({ format_version: '1.2', terraform_version: '1.9.5', resource_changes: [
    { address: 'aws_db_instance.orders', mode: 'managed', type: 'aws_db_instance', name: 'orders', provider_name: 'registry.terraform.io/hashicorp/aws', change: { actions: ['delete', 'create'], before: { identifier: 'orders-old', engine: 'postgres', allocated_storage: 100 }, after: { identifier: 'orders', engine: 'mysql', allocated_storage: 100 }, after_unknown: { endpoint: true }, replace_paths: [['identifier'], ['engine']] }, action_reason: 'replace_because_cannot_update' },
    { address: 'aws_instance.web', mode: 'managed', type: 'aws_instance', name: 'web', provider_name: 'registry.terraform.io/hashicorp/aws', change: { actions: ['no-op'], importing: { id: 'i-0abc123' }, before: { instance_type: 't3.micro' }, after: { instance_type: 't3.micro' } } },
    { address: 'module.app.aws_lambda_function.api[0]', module_address: 'module.app', mode: 'managed', type: 'aws_lambda_function', name: 'api', index: 0, provider_name: 'registry.terraform.io/hashicorp/aws', change: { actions: ['update'], before: { memory_size: 128, runtime: 'python3.11' }, after: { memory_size: 512, runtime: 'python3.12' }, after_unknown: {} } },
    { address: 'aws_s3_bucket.old_logs', mode: 'managed', type: 'aws_s3_bucket', name: 'old_logs', provider_name: 'registry.terraform.io/hashicorp/aws', change: { actions: ['delete'], before: { bucket: 'acme-old-logs' }, after: null } },
    { address: 'aws_sns_topic.alerts', mode: 'managed', type: 'aws_sns_topic', name: 'alerts', provider_name: 'registry.terraform.io/hashicorp/aws', change: { actions: ['create'], before: null, after: { name: 'alerts' }, after_unknown: { arn: true } } },
    { address: 'aws_vpc.main', mode: 'managed', type: 'aws_vpc', name: 'main', provider_name: 'registry.terraform.io/hashicorp/aws', change: { actions: ['no-op'], before: {}, after: {} } }
  ], output_changes: { db_endpoint: { actions: ['create'], before: null, after: null, after_unknown: true } } }, null, 2);
  var state = { filter: 'all', q: '', parsed: null };

  function pill(action) { return el('span', 'tfa tfa-' + action, LABEL[action] || action); }
  function renderResult() {
    var raw = $('#tf-input').value, v = $('#tf-verdict'), p = state.parsed = parsePlan(raw);
    ['#tf-stats', '#tf-types', '#tf-list', '#tf-outputs'].forEach(function (s) { $(s).innerHTML = ''; });
    $('#tf-toolbar').hidden = true; $('#tf-copy').hidden = true;
    if (!raw.trim()) { v.className = 'tf-verdict'; v.textContent = 'Paste terraform plan text or the JSON from "terraform show -json plan.out". Nothing leaves your browser.'; return; }
    if (!p.recognised) { v.className = 'tf-verdict warn'; v.textContent = 'This does not look like terraform plan output. Paste the text from "terraform plan" or the JSON plan.'; return; }
    var msg = { critical: 'STOP and review: ' + p.critical.length + ' stateful resource' + (p.critical.length === 1 ? '' : 's') + ' will be destroyed or replaced (possible data loss).', warning: 'Review: resources will be destroyed, replaced or removed from state.', ok: p.noChanges ? 'No changes. Infrastructure matches the configuration.' : 'No destructive changes detected.' }[p.verdict];
    v.className = 'tf-verdict ' + (p.verdict === 'critical' ? 'bad' : p.verdict === 'warning' ? 'warn' : 'good'); v.textContent = msg;
    $('#tf-toolbar').hidden = false; $('#tf-copy').hidden = false;
    var stats = $('#tf-stats');
    [['create', 'to create'], ['update', 'to update'], ['replace', 'to replace'], ['destroy', 'to destroy'], ['import', 'to import'], ['forget', 'removed from state'], ['read', 'data reads']].forEach(function (x) {
      var n = p.counts[x[0]] || 0; if (!n && ['forget', 'read'].indexOf(x[0]) !== -1) return;
      var b = el('button', 'tfstat tfa-' + x[0] + (state.filter === x[0] ? ' active' : '')); b.type = 'button'; b.dataset.filter = x[0]; b.appendChild(el('strong', '', String(n))); b.appendChild(el('span', '', x[1])); b.addEventListener('click', function () { state.filter = state.filter === x[0] ? 'all' : x[0]; renderResult(); }); stats.appendChild(b);
    });
    var types = Object.keys(p.byType).sort(function (a, b) { var s = function (t) { return Object.keys(p.byType[t]).reduce(function (n, k) { return n + p.byType[t][k]; }, 0); }; return s(b) - s(a) || a.localeCompare(b); });
    if (types.length) {
      var tb = el('table', 'tool-table'), hd = el('tr'); ['Resource type', 'Create', 'Update', 'Replace', 'Destroy', 'Import'].forEach(function (h) { hd.appendChild(el('th', '', h)); }); var th = el('thead'); th.appendChild(hd); tb.appendChild(th);
      var bd = el('tbody'); types.forEach(function (t) { var tr = el('tr'); tr.appendChild(el('td', '', t)); ['create', 'update', 'replace', 'destroy', 'import'].forEach(function (a) { tr.appendChild(el('td', p.byType[t][a] ? 'num on' : 'num', String(p.byType[t][a] || '-'))); }); bd.appendChild(tr); }); tb.appendChild(bd);
      var w = el('div', 'tbl-wrap'); w.appendChild(tb); var h2 = el('h4', 'tf-h', 'By resource type'); $('#tf-types').appendChild(h2); $('#tf-types').appendChild(w);
    }
    var q = state.q.toLowerCase(), list = $('#tf-list'), shown = 0;
    sortResources(p.resources).forEach(function (r) {
      if (state.filter !== 'all' && r.action !== state.filter) return;
      if (q && (r.addr + ' ' + r.type + ' ' + r.action + ' ' + r.provider).toLowerCase().indexOf(q) === -1) return;
      shown++;
      var d = el('details', 'tf-res risk-' + r.risk); var s = el('summary');
      s.appendChild(pill(r.action)); s.appendChild(el('code', 'tf-addr', r.addr));
      if (r.risk === 'critical') s.appendChild(el('span', 'tf-badge bad', 'CRITICAL: stateful'));
      else if (r.risk === 'warning') s.appendChild(el('span', 'tf-badge warn', 'review'));
      else if (r.risk === 'caution') s.appendChild(el('span', 'tf-badge info', 'check downtime'));
      if (r.forces.length) s.appendChild(el('span', 'tf-badge warn', 'forces replacement: ' + r.forces.join(', ')));
      d.appendChild(s);
      var meta = el('div', 'tf-meta');
      [['Type', r.type], ['Name', r.name + (r.index || '')], ['Module', r.module || '(root)'], ['Provider', r.provider], ['Mode', r.mode], r.importId ? ['Import id', r.importId] : null, r.movedTo ? ['Moved to', r.movedTo] : null, r.movedFrom ? ['Moved from', r.movedFrom] : null, r.reason ? ['Reason', r.reason] : null].forEach(function (m) { if (!m) return; var sp = el('span'); sp.appendChild(el('em', '', m[0] + ': ')); sp.appendChild(document.createTextNode(m[1])); meta.appendChild(sp); });
      d.appendChild(meta);
      if (r.changes.length) {
        var t2 = el('table', 'tool-table tf-diff'), tr0 = el('tr'); ['Attribute', 'Before', 'After'].forEach(function (h) { tr0.appendChild(el('th', '', h)); }); var th2 = el('thead'); th2.appendChild(tr0); t2.appendChild(th2);
        var b2 = el('tbody'); r.changes.slice().sort(function (a, b) { return (b.forces - a.forces) || (a.unknown - b.unknown); }).slice(0, 60).forEach(function (c) {
          var tr = el('tr', 'op-' + c.op); tr.appendChild(el('td', '', c.path + (c.forces ? '  (forces replacement)' : ''))); tr.appendChild(el('td', '', c.before)); tr.appendChild(el('td', c.unknown ? 'unk' : '', c.after)); b2.appendChild(tr);
        }); t2.appendChild(b2); var w2 = el('div', 'tbl-wrap'); w2.appendChild(t2); d.appendChild(w2);
        if (r.changes.length > 60) d.appendChild(el('p', 'tool-note', r.changes.length - 60 + ' more attributes not shown.'));
      } else d.appendChild(el('p', 'tool-note', 'No attribute detail in this plan output.'));
      list.appendChild(d);
    });
    if (!shown) list.appendChild(el('p', 'tool-note', 'No resources match the current filter.'));
    if (p.outputs.length) {
      $('#tf-outputs').appendChild(el('h4', 'tf-h', 'Output changes'));
      var to = el('table', 'tool-table'), tho = el('thead'), tro = el('tr'); ['Output', 'Change', 'Before', 'After'].forEach(function (h) { tro.appendChild(el('th', '', h)); }); tho.appendChild(tro); to.appendChild(tho); var bo = el('tbody');
      p.outputs.forEach(function (o) { var tr = el('tr'); [o.name, o.op, o.before, o.after].forEach(function (t) { tr.appendChild(el('td', '', t)); }); bo.appendChild(tr); }); to.appendChild(bo); var wo = el('div', 'tbl-wrap'); wo.appendChild(to); $('#tf-outputs').appendChild(wo);
    }
  }
  $('#tf-input').addEventListener('input', function () { state.filter = 'all'; renderResult(); });
  $('#tf-search').addEventListener('input', function () { state.q = this.value; renderResult(); });
  $('#tf-sample').addEventListener('click', function () { $('#tf-input').value = SAMPLE_TEXT; state.filter = 'all'; renderResult(); });
  $('#tf-sample-json').addEventListener('click', function () { $('#tf-input').value = SAMPLE_JSON; state.filter = 'all'; renderResult(); });
  $('#tf-clear').addEventListener('click', function () { $('#tf-input').value = ''; $('#tf-search').value = ''; state.q = ''; state.filter = 'all'; renderResult(); });
  $('#tf-file').addEventListener('change', function () { var f = this.files[0]; if (!f) return; var fr = new FileReader(); fr.onload = function () { $('#tf-input').value = String(fr.result); state.filter = 'all'; renderResult(); }; fr.readAsText(f); });
  $('#tf-copy').addEventListener('click', function () { var b = this, t = summaryText(state.parsed); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { b.textContent = 'Copied!'; setTimeout(function () { b.textContent = 'Copy summary'; }, 1200); }, function () { b.textContent = 'Failed'; }); });
  renderResult();
})();
