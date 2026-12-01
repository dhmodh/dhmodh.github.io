"""Terraform analyzer, Snowflake model, AWS cost estimator and price-data tests. Serve the site on :8000 first."""
import asyncio, os, re, json
from playwright.async_api import async_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),'..'))
BASE='http://localhost:8000'
res=[]
def check(name,cond,detail=''):
    res.append((name,bool(cond),detail)); print(('PASS' if cond else 'FAIL'),name,detail if not cond else '')
def close(a,b,t=1e-6): return abs(a-b)<=t

# ---------------- price data files (static) ----------------
idx=json.load(open(ROOT+'/data/aws-regions.json'))
check('data: 7 regions indexed',sorted(idx['regions'])==['ap-south-1','ap-southeast-1','eu-central-1','eu-west-1','us-east-1','us-east-2','us-west-2'],sorted(idx['regions']))
D={}
for r,info in idx['regions'].items():
    p=os.path.join(ROOT,info['file']); d=json.load(open(p)); D[r]=d
    keys=all(k in d for k in ['ec2','ebs','rds','s3','elb','nat','dto','ipv4','published'])
    shape=all(isinstance(v['ri'].get('1n'),list) and len(v['ri']['1n'])==2 for v in list(d['ec2']['Linux'].values())[:50] if v['ri'].get('1n'))
    check(f'data {r}: all service keys present, RI entries are [hourly, upfront]',keys and shape,(keys,shape))
    check(f'data {r}: >500 Linux and >300 Windows instance types, 5 RDS engines+',len(d['ec2']['Linux'])>500 and len(d['ec2']['Windows'])>300 and len(d['rds']['engines'])>=5,(len(d['ec2']['Linux']),len(d['ec2']['Windows']),len(d['rds']['engines'])))
    check(f'data {r}: file under 600 KB (fast lazy load)',os.path.getsize(p)<600_000,os.path.getsize(p))
    check(f'data {r}: no non-positive prices on core items',all(v['od']>0 for v in d['ec2']['Linux'].values()) and d['ebs']['gp3']>0 and d['nat']['hour']>0 and d['elb']['alb']['hour']>0 and d['dto'][0]['price']>0)
u=D['us-east-1']
check('data us-east-1 matches known AWS list prices',u['ec2']['Linux']['m6i.large']['od']==0.096 and u['ec2']['Linux']['t3.micro']['od']==0.0104 and u['ebs']['gp3']==0.08 and u['ebs']['gp2']==0.10 and u['nat']['hour']==0.045 and u['elb']['alb']['hour']==0.0225 and u['ipv4']['hour']==0.005 and u['dto'][0]['price']==0.09 and u['s3']['std'][0]['price']==0.023 and u['rds']['engines']['PostgreSQL']['db.m6g.large']['single']==0.159,'')
check('data: regional prices differ as expected (Mumbai m6i.large 0.101, Singapore 0.12, Frankfurt ALB 0.027)',D['ap-south-1']['ec2']['Linux']['m6i.large']['od']==0.101 and D['ap-southeast-1']['ec2']['Linux']['m6i.large']['od']==0.12 and D['eu-central-1']['elb']['alb']['hour']==0.027)
check('data: US regions share prices, EU/APAC cost more',D['us-east-2']['ec2']['Linux']['m6i.large']['od']==D['us-east-1']['ec2']['Linux']['m6i.large']['od']==D['us-west-2']['ec2']['Linux']['m6i.large']['od'] and D['eu-west-1']['ec2']['Linux']['m6i.large']['od']>0.096)
check('data: Reserved prices are below On-Demand (1yr NoUpfront < 3yr NoUpfront < OD)',all(v['ri']['3n'][0]<v['ri']['1n'][0]<v['od'] for k,v in u['ec2']['Linux'].items() if k in ('m6i.large','c6i.xlarge','r6g.large','t3.large')),'')
check('data: 3yr All Upfront has zero hourly and positive upfront',u['ec2']['Linux']['m6i.large']['ri']['3a']==[0.0,996.0],u['ec2']['Linux']['m6i.large']['ri']['3a'])

TFTEXT='''Terraform will perform the following actions:

  # aws_security_group.db will be updated in-place
  ~ resource "aws_security_group" "db" {
        id          = "sg-0abc"
      ~ description = "old rule" -> "new rule"
      ~ ingress {
          ~ from_port = 5432 -> 5433
        }
    }

  # aws_db_instance.orders must be replaced
-/+ resource "aws_db_instance" "orders" {
      ~ identifier = "orders-old" -> "orders" # forces replacement
      ~ engine     = "postgres" -> "mysql" # forces replacement
      ~ endpoint   = "orders-old.abc.rds.amazonaws.com" -> (known after apply)
    }

  # aws_cloudwatch_metric_alarm.cpu will be created
  + resource "aws_cloudwatch_metric_alarm" "cpu" {
      + alarm_name          = "orders-cpu-high"
      + threshold           = 80
      + arn                 = (known after apply)
    }

  # module.network.aws_subnet.private["a"] will be created
  + resource "aws_subnet" "private" {
      + cidr_block = "10.0.1.0/24"
    }

  # aws_s3_bucket.old_logs will be destroyed
  # (because aws_s3_bucket.old_logs is not in configuration)
  - resource "aws_s3_bucket" "old_logs" {
      - bucket = "acme-old-logs" -> null
    }

  # aws_instance.web will be imported
    resource "aws_instance" "web" {
        ami           = "ami-0123"
        id            = "i-0abc123"
    }

  # aws_iam_role.legacy will no longer be managed by Terraform, but will not be destroyed
  # (destroy = false is set in the configuration)
    resource "aws_iam_role" "legacy" {
        name = "legacy-role"
    }

Plan: 1 to import, 3 to add, 1 to change, 2 to destroy.

Changes to Outputs:
  + db_endpoint = (known after apply)
  ~ app_url     = "http://old" -> "https://new"
'''
TFJSON=json.dumps({"format_version":"1.2","terraform_version":"1.9.5","resource_changes":[
 {"address":"aws_db_instance.orders","mode":"managed","type":"aws_db_instance","name":"orders","provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["delete","create"],"before":{"identifier":"orders-old","engine":"postgres","allocated_storage":100},"after":{"identifier":"orders","engine":"mysql","allocated_storage":100},"after_unknown":{"endpoint":True},"replace_paths":[["identifier"],["engine"]]},"action_reason":"replace_because_cannot_update"},
 {"address":"aws_instance.web","mode":"managed","type":"aws_instance","name":"web","provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["no-op"],"importing":{"id":"i-0abc123"},"before":{"instance_type":"t3.micro"},"after":{"instance_type":"t3.micro"}}},
 {"address":"module.app.aws_lambda_function.api[0]","module_address":"module.app","mode":"managed","type":"aws_lambda_function","name":"api","index":0,"provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["update"],"before":{"memory_size":128,"runtime":"python3.11","tags":{"env":"prod"}},"after":{"memory_size":512,"runtime":"python3.12","tags":{"env":"prod"}},"after_unknown":{}}},
 {"address":"aws_s3_bucket.old_logs","mode":"managed","type":"aws_s3_bucket","name":"old_logs","provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["delete"],"before":{"bucket":"acme-old-logs"},"after":None}},
 {"address":"aws_sns_topic.alerts","mode":"managed","type":"aws_sns_topic","name":"alerts","provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["create"],"before":None,"after":{"name":"alerts","kms_master_key_id":"secret-key"},"after_unknown":{"arn":True},"after_sensitive":{"kms_master_key_id":True}}},
 {"address":"aws_vpc.main","mode":"managed","type":"aws_vpc","name":"main","provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["no-op"],"before":{},"after":{}}},
 {"address":"data.aws_ami.latest","mode":"data","type":"aws_ami","name":"latest","provider_name":"registry.terraform.io/hashicorp/aws","change":{"actions":["read"],"before":None,"after":{"id":"ami-1"}}}],
 "output_changes":{"db_endpoint":{"actions":["create"],"before":None,"after":None,"after_unknown":True}}})

async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); ctx=await br.new_context(viewport={'width':1280,'height':900}); page=await ctx.new_page()
        errs=[]; page.on('pageerror',lambda e:errs.append(str(e))); page.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
        await page.goto(f'{BASE}/tools.html'); await page.wait_for_timeout(1200)

        # ================= Terraform parser: text =================
        T=await page.evaluate('''(t)=>{const P=DMTf.parsePlan(t);const g=a=>P.resources.find(r=>r.addr===a);
          return {counts:P.counts,add:P.add,change:P.change,destroy:P.destroy,imports:P.imports,verdict:P.verdict,hasSummary:P.hasSummary,source:P.source,
           crit:P.critical.map(r=>r.addr),actions:P.resources.map(r=>r.action),
           orders:{forces:g('aws_db_instance.orders').forces,risk:g('aws_db_instance.orders').risk,n:g('aws_db_instance.orders').changes.length,unk:g('aws_db_instance.orders').changes.find(c=>c.path==='endpoint').unknown},
           sg:g('aws_security_group.db').changes.map(c=>c.path+':'+c.before+'->'+c.after),
           alarm:g('aws_cloudwatch_metric_alarm.cpu').changes.map(c=>c.path+'='+c.after+(c.unknown?'?':'')),
           subnet:{module:g('module.network.aws_subnet.private["a"]').module,index:g('module.network.aws_subnet.private["a"]').index,name:g('module.network.aws_subnet.private["a"]').name,type:g('module.network.aws_subnet.private["a"]').type},
           s3:{reason:g('aws_s3_bucket.old_logs').reason,risk:g('aws_s3_bucket.old_logs').risk},
           imp:{id:g('aws_instance.web').importId,n:g('aws_instance.web').changes.length},forget:{reason:g('aws_iam_role.legacy').reason,risk:g('aws_iam_role.legacy').risk},
           outputs:P.outputs,byType:P.byType,byModule:P.byModule,byProvider:P.byProvider}}''',TFTEXT)
        check('tf text: resource counts (2 create, 1 update, 1 replace, 1 destroy, 1 import, 1 forget)',T['counts']['create']==2 and T['counts']['update']==1 and T['counts']['replace']==1 and T['counts']['destroy']==1 and T['counts']['import']==1 and T['counts']['forget']==1,T['counts'])
        check('tf text: Terraform "Plan:" line parsed (1 import, 3 add, 1 change, 2 destroy)',(T['imports'],T['add'],T['change'],T['destroy'])==(1,3,1,2) and T['hasSummary'] and T['source']=='text',T)
        check('tf text: resources in plan order with correct actions',T['actions']==['update','replace','create','create','destroy','import','forget'],T['actions'])
        check('tf text: stateful destroy/replace are critical, verdict critical',T['crit']==['aws_db_instance.orders','aws_s3_bucket.old_logs'] and T['verdict']=='critical',T['crit'])
        check('tf text: forces-replacement attributes captured',T['orders']['forces']==['identifier','engine'] and T['orders']['risk']=='critical',T['orders'])
        check('tf text: attribute diffs incl. nested block path (ingress.from_port 5432 -> 5433)','ingress.from_port:5432->5433' in T['sg'] and 'description:"old rule"->"new rule"' in T['sg'],T['sg'])
        check('tf text: created resource shows set values and "(known after apply)"',T['alarm']==['alarm_name="orders-cpu-high"','threshold=80','arn=(known after apply)?'],T['alarm'])
        check('tf text: unknown (known after apply) flagged on replaced resource',T['orders']['unk'] is True and T['orders']['n']==3)
        check('tf text: module path, index and name parsed',T['subnet']=={'module':'module.network','index':'["a"]','name':'private','type':'aws_subnet'},T['subnet'])
        check('tf text: destroy reason captured',T['s3']['reason']=='aws_s3_bucket.old_logs is not in configuration',T['s3'])
        check('tf text: import id and attributes captured',T['imp']['id']=='i-0abc123' and T['imp']['n']==2,T['imp'])
        check('tf text: removed-from-state resource noted with reason, warning-free (not stateful type)',T['forget']['risk']=='ok' and 'destroy = false' in T['forget']['reason'],T['forget'])
        check('tf text: output changes parsed',[(o['name'],o['op']) for o in T['outputs']]==[('db_endpoint','add'),('app_url','change')] and T['outputs'][1]['before']=='"http://old"',T['outputs'])
        check('tf text: breakdowns by type / module / provider',T['byType']['aws_db_instance']=={'replace':1} and T['byModule']['module.network']=={'create':1} and T['byModule']['(root)']['replace']==1 and T['byProvider']['aws']['create']==2,(T['byType'],T['byModule'],T['byProvider']))

        E=await page.evaluate('''(t)=>{const P=DMTf.parsePlan;const o={};
          o.ansi=P('\\u001b[1m  # aws_db_instance.x will be destroyed\\u001b[0m\\n\\u001b[1mPlan:\\u001b[0m 0 to add, 0 to change, 1 to destroy.');
          o.none=P('No changes. Your infrastructure matches the configuration.');o.junk=P('hello world');o.empty=P('');
          o.mod=P('  # module.db.aws_db_instance.this[0] will be destroyed\\nPlan: 0 to add, 0 to change, 1 to destroy.').resources[0];
          o.ec2=P('  # aws_instance.web will be destroyed\\nPlan: 0 to add, 0 to change, 1 to destroy.');
          o.upd=P('  # aws_db_instance.main will be updated in-place\\nPlan: 0 to add, 1 to change, 0 to destroy.');
          o.tainted=P('  # aws_instance.t is tainted, so must be replaced\\n-/+ resource "aws_instance" "t" {\\n    }\\nPlan: 1 to add, 0 to change, 1 to destroy.').resources[0];
          o.replaceReq=P('  # aws_instance.r will be replaced, as requested\\nPlan: 1 to add, 0 to change, 1 to destroy.').resources[0];
          o.moved=P('  # aws_instance.a has moved to aws_instance.b\\n    resource "aws_instance" "b" {\\n    }\\n').resources[0];
          o.drift=P('Note: Objects have changed outside of Terraform\\n\\n  # aws_instance.x has changed\\n  ~ resource "aws_instance" "x" {\\n      ~ tags = { }\\n    }\\n\\nTerraform will perform the following actions:\\n\\n  # aws_instance.y will be created\\n  + resource "aws_instance" "y" {\\n    }\\nPlan: 1 to add, 0 to change, 0 to destroy.');
          o.nosum=P(t.replace(/Plan:.*$/m,''));o.data=P('  # data.aws_ami.x will be read during apply\\n  # aws_instance.a will be created\\n');
          o.nosumOnly=P('  # aws_instance.a will be created\\n  # aws_instance.b must be replaced\\n  # aws_instance.c will be destroyed\\n');
          o.sf=P('  # snowflake_database.analytics will be destroyed\\nPlan: 0 to add, 0 to change, 1 to destroy.');
          o.sens=P('  # aws_db_instance.x will be updated in-place\\n  ~ resource "aws_db_instance" "x" {\\n      ~ password = (sensitive value)\\n    }\\n');
          const sumOf=x=>({add:x.add,change:x.change,destroy:x.destroy,imports:x.imports,verdict:x.verdict});
          return {ansi:{destroy:o.ansi.destroy,v:o.ansi.verdict,addr:o.ansi.resources[0].addr},none:{nc:o.none.noChanges,v:o.none.verdict},junk:o.junk.verdict,empty:o.empty.verdict,mod:{type:o.mod.type,module:o.mod.module,index:o.mod.index,risk:o.mod.risk},
            ec2:{risk:o.ec2.resources[0].risk,v:o.ec2.verdict},upd:{risk:o.upd.resources[0].risk,v:o.upd.verdict},tainted:{a:o.tainted.action,r:o.tainted.reason},replaceReq:{a:o.replaceReq.action,r:o.replaceReq.reason},
            moved:{a:o.moved.action,to:o.moved.movedTo},drift:{c:o.drift.counts,add:o.drift.add,n:o.drift.resources.length,driftReason:o.drift.resources[0].reason},nosum:sumOf(o.nosum),data:{n:o.data.resources.length,add:o.data.add},nosumOnly:sumOf(o.nosumOnly),sf:o.sf.verdict,sens:o.sens.resources[0].changes[0]}}''',TFTEXT)
        check('tf edge: ANSI colour codes stripped',E['ansi']=={'destroy':1,'v':'critical','addr':'aws_db_instance.x'},E['ansi'])
        check('tf edge: "No changes" ok; junk and empty -> unknown',E['none']=={'nc':True,'v':'ok'} and E['junk']=='unknown' and E['empty']=='unknown')
        check('tf edge: module + indexed address resolves type/risk',E['mod']=={'type':'aws_db_instance','module':'module.db','index':'[0]','risk':'critical'},E['mod'])
        check('tf edge: non-stateful destroy = warning; stateful in-place update = caution (verdict ok)',E['ec2']=={'risk':'warning','v':'warning'} and E['upd']=={'risk':'caution','v':'ok'},(E['ec2'],E['upd']))
        check('tf edge: tainted and -replace requests are replacements with reasons',E['tainted']=={'a':'replace','r':'tainted'} and E['replaceReq']['a']=='replace' and 'replace requested' in E['replaceReq']['r'],(E['tainted'],E['replaceReq']))
        check('tf edge: moved resource recognised',E['moved']=={'a':'move','to':'aws_instance.b'},E['moved'])
        check('tf edge: drift section not counted as plan changes',E['drift']['c']['drift']==1 and E['drift']['c']['create']==1 and E['drift']['add']==1 and 'outside of Terraform' in E['drift']['driftReason'],E['drift'])
        check('tf edge: counts derived when Plan line missing (replace = add + destroy)',E['nosum']['add']==3 and E['nosum']['change']==1 and E['nosum']['destroy']==2,E['nosum'])
        check('tf edge: derived counts from headers only',E['nosumOnly']=={'add':2,'change':0,'destroy':2,'imports':0,'verdict':'warning'},E['nosumOnly'])
        check('tf edge: data reads listed but not counted',E['data']=={'n':2,'add':1},E['data'])
        check('tf edge: snowflake database destroy is critical',E['sf']=='critical')
        check('tf edge: sensitive values flagged',E['sens']['sensitive'] is True and E['sens']['path']=='password',E['sens'])

        # ================= Terraform parser: JSON =================
        J=await page.evaluate('''(t)=>{const P=DMTf.parsePlan(t);const g=a=>P.resources.find(r=>r.addr===a);
          return {source:P.source,version:P.terraformVersion,counts:P.counts,add:P.add,change:P.change,destroy:P.destroy,imports:P.imports,hasSummary:P.hasSummary,verdict:P.verdict,n:P.resources.length,
           orders:{a:g('aws_db_instance.orders').action,forces:g('aws_db_instance.orders').forces,reason:g('aws_db_instance.orders').reason,ch:g('aws_db_instance.orders').changes.map(c=>c.path+':'+c.before+'->'+c.after+(c.forces?'!':'')+(c.unknown?'?':''))},
           web:{a:g('aws_instance.web').action,id:g('aws_instance.web').importId},
           lam:{module:g('module.app.aws_lambda_function.api[0]').module,index:g('module.app.aws_lambda_function.api[0]').index,ch:g('module.app.aws_lambda_function.api[0]').changes.map(c=>c.path)},
           s3:{a:g('aws_s3_bucket.old_logs').action,risk:g('aws_s3_bucket.old_logs').risk,ch:g('aws_s3_bucket.old_logs').changes.length},
           sns:g('aws_sns_topic.alerts').changes.map(c=>c.path+'='+c.after+(c.sensitive?'S':'')+(c.unknown?'?':'')),vpcSkipped:!g('aws_vpc.main'),dataRead:g('data.aws_ami.latest').action,outputs:P.outputs,
           bad:DMTf.parsePlan('{not valid json').verdict,flat:DMTf.flatten({a:{b:[1,{c:2}],d:null},e:'x',f:[],g:{}})}}''',TFJSON)
        check('tf json: detected as JSON with Terraform version, counts without a Plan line',J['source']=='json' and J['version']=='1.9.5' and not J['hasSummary'] and (J['add'],J['change'],J['destroy'],J['imports'])==(2,1,2,1),J)
        check('tf json: action mapping (delete+create=replace, no-op+importing=import, no-op skipped, read kept)',J['counts']['replace']==1 and J['counts']['import']==1 and J['counts']['update']==1 and J['counts']['destroy']==1 and J['counts']['create']==1 and J['vpcSkipped'] and J['dataRead']=='read' and J['n']==6,J['counts'])
        check('tf json: replace details (forces paths, reason, before->after)',J['orders']['a']=='replace' and J['orders']['forces']==['identifier','engine'] and J['orders']['reason']=='replace because cannot update' and 'identifier:"orders-old"->"orders"!' in J['orders']['ch'] and 'endpoint:->(known after apply)?' in J['orders']['ch'] and not any(c.startswith('allocated_storage') for c in J['orders']['ch']),J['orders'])
        check('tf json: import id, module + index, only changed attributes listed',J['web']=={'a':'import','id':'i-0abc123'} and J['lam']['module']=='module.app' and J['lam']['index']=='[0]' and J['lam']['ch']==['memory_size','runtime'],(J['web'],J['lam']))
        check('tf json: destroy critical with attributes; sensitive values masked; unknowns flagged',J['s3']=={'a':'destroy','risk':'critical','ch':1} and 'name="alerts"' in J['sns'] and 'kms_master_key_id=(sensitive value)S' in J['sns'] and 'arn=(known after apply)?' in J['sns'],(J['s3'],J['sns']))
        check('tf json: output changes and verdict',J['verdict']=='critical' and J['outputs']==[{'name':'db_endpoint','op':'add','before':'','after':'(known after apply)'}],J['outputs'])
        check('tf json: malformed JSON falls back to text -> unknown; flatten paths',J['bad']=='unknown' and J['flat']=={'a.b[0]':1,'a.b[1].c':2,'e':'x','f':'[]','g':'{}'},J['flat'])
        A=await page.evaluate('''()=>[DMTf.parseAddr('aws_s3_bucket.logs'),DMTf.parseAddr('module.a.module.b["x"].aws_instance.web[2]'),DMTf.parseAddr('data.aws_ami.latest')]''')
        check('tf: parseAddr handles root, nested modules + keys, and data sources',A[0]['type']=='aws_s3_bucket' and A[1]['module']=='module.a.module.b["x"]' and A[1]['index']=='[2]' and A[1]['name']=='web' and A[2]['mode']=='data',A)

        # ================= Terraform UI =================
        await page.evaluate('document.getElementById("t-terraform-plan").scrollIntoView()')
        check('tf ui: empty state prompts to paste','Paste terraform plan' in await page.inner_text('#tf-verdict'))
        await page.click('#tf-sample'); await page.wait_for_timeout(200)
        check('tf ui: sample -> STOP verdict with critical styling','STOP' in await page.inner_text('#tf-verdict') and 'bad' in await page.get_attribute('#tf-verdict','class'))
        stats=[x for x in (await page.inner_text('#tf-stats')).split('\n') if x.strip()]
        check('tf ui: stat cards show create/update/replace/destroy/import/removed counts','2' in stats and 'to create' in stats and 'to replace' in stats and 'to import' in stats and 'removed from state' in stats,stats)
        check('tf ui: by-type table lists every resource type',await page.locator('#tf-types tbody tr').count()==7)
        check('tf ui: a collapsible card per resource (7), critical ones first',await page.locator('.tf-res').count()==7 and 'aws_db_instance.orders' in await page.inner_text('.tf-res >> nth=0'))
        await page.click('.tfstat.tfa-destroy'); await page.wait_for_timeout(150)
        check('tf ui: clicking a stat card filters to that action',await page.locator('.tf-res').count()==1 and 'aws_s3_bucket.old_logs' in await page.inner_text('.tf-res'))
        await page.click('.tfstat.tfa-destroy'); await page.wait_for_timeout(100); check('tf ui: clicking again clears the filter',await page.locator('.tf-res').count()==7)
        await page.fill('#tf-search','subnet'); await page.wait_for_timeout(100); check('tf ui: search filters by name/type',await page.locator('.tf-res').count()==1)
        await page.fill('#tf-search','zzzz'); await page.wait_for_timeout(100); check('tf ui: no match message','No resources match' in await page.inner_text('#tf-list'))
        await page.fill('#tf-search','')
        await page.evaluate('document.querySelector(".tf-res").open=true'); txt=await page.inner_text('.tf-res >> nth=0')
        check('tf ui: expanded card shows type/name/module/provider and before/after table','Type: aws_db_instance' in txt and 'Module: (root)' in txt and '"orders-old"' in txt and 'forces replacement' in txt,txt[:200])
        check('tf ui: output changes section',await page.locator('#tf-outputs tbody tr').count()==2)
        await page.click('#tf-sample-json'); await page.wait_for_timeout(200)
        check('tf ui: JSON sample loads and is analysed (5 changed resources, no-op skipped)',await page.locator('.tf-res').count()==5 and 'STOP' in await page.inner_text('#tf-verdict'))
        await page.fill('#tf-input','  # <img/src=x/onerror=window.__xss=1> will be destroyed\nPlan: 0 to add, 0 to change, 1 to destroy.'); await page.wait_for_timeout(200)
        check('tf ui: pasted HTML rendered as text only (no XSS)',await page.locator('#tf-list img').count()==0 and await page.evaluate('window.__xss') is None)
        await page.fill('#tf-input','hello'); await page.wait_for_timeout(100); check('tf ui: non-plan text explained','does not look like' in await page.inner_text('#tf-verdict'))
        await page.fill('#tf-input','No changes. Your infrastructure matches the configuration.'); await page.wait_for_timeout(100); check('tf ui: no changes -> green','good' in await page.get_attribute('#tf-verdict','class'))
        await page.set_input_files('#tf-file',{'name':'plan.txt','mimeType':'text/plain','buffer':TFTEXT.encode()}); await page.wait_for_timeout(400)
        check('tf ui: opening a plan file works',await page.locator('.tf-res').count()==7)
        await ctx.grant_permissions(['clipboard-read','clipboard-write']); await page.click('#tf-copy'); await page.wait_for_timeout(200)
        clip=await page.evaluate('navigator.clipboard.readText()'); check('tf ui: copy summary has plan line and critical resources','Plan: 1 to import, 3 to add' in clip and 'REPLACE aws_db_instance.orders' in clip and 'CRITICAL' in clip,clip[:120])
        await page.click('#tf-clear'); check('tf ui: clear resets',(await page.input_value('#tf-input'))=='' and await page.locator('.tf-res').count()==0)

        # ================= Snowflake model =================
        S=await page.evaluate('''()=>{const S=DMSnow;const base={preset:'aws-us-east-1',size:'M',clusters:1,mode:'bursty',bursts:20,activeMin:15,windowHours:10,suspendMin:5,days:22,price:3,storagePrice:23,storageTB:5,timeTravelDays:1,changePct:2,failSafe:true,whName:'rpt_wh'};
          const c=S.cost(base),c1=S.cost({...base,suspendMin:1}),w=S.whatIf(base);
          return {sizes:S.SIZES.map(s=>s[0]+':'+s[1]+':'+s[2]).join(','),base:c,c1,w,
           freq:S.billedMinutes({mode:'bursty',bursts:60,activeMin:5,windowHours:10,suspendMin:5}),freq2:S.billedMinutes({mode:'bursty',bursts:60,activeMin:5,windowHours:10,suspendMin:10}),sparse:S.billedMinutes({mode:'bursty',bursts:4,activeMin:10,windowHours:8,suspendMin:5}),busy:S.billedMinutes({mode:'bursty',bursts:10,activeMin:90,windowHours:8,suspendMin:5}),none:S.billedMinutes({mode:'bursty',bursts:0,activeMin:5}),
           sched:S.cost({size:'L',mode:'scheduled',hoursPerDay:8,days:22,price:3}),multi:S.cost({...base,clusters:3}),
           cloud:S.cost({...base,cloudCredits:100}),cloudLow:S.cost({...base,cloudCredits:30}),srv:S.cost({...base,serverlessCredits:50}),egress:S.cost({...base,egressTB:2,egressPrice:90}),
           tt90:S.cost({...base,timeTravelDays:90,changePct:1}),nofs:S.cost({...base,failSafe:false}),zero:S.cost({size:'nope',clusters:'x',days:'y'}),
           table:S.sizeTable(3).filter(s=>['XS','L','6XL'].includes(s.size)),presets:Object.fromEntries(Object.entries(S.PRESETS).map(([k,v])=>[k,[v.std,v.ent,v.bc,v.storage]])),
           sql:S.sql(base),sqlMulti:S.sql({...base,clusters:3,whName:'bad name;'}),sqlXS:S.sql({...base,size:'6XL',suspendMin:1})}}''')
        check('snowflake: credits per hour double each size (XS 1 ... 6XL 512) with API names','XS:1:XSMALL,S:2:SMALL,M:4:MEDIUM,L:8:LARGE,XL:16:XLARGE,2XL:32:XXLARGE,3XL:64:XXXLARGE,4XL:128:X4LARGE,5XL:256:X5LARGE,6XL:512:X6LARGE'==S['sizes'],S['sizes'])
        b=S['base']; ecr=4*(20*(15+5))/60*22
        check('snowflake: 20 bursts x (15 min + 5 min suspend tail) = 400 billed min/day',b['billedMinPerDay']==400 and b['activeMinPerDay']==300 and b['idleMinPerDay']==100 and b['resumesPerDay']==20,b)
        check('snowflake: warehouse credits = 4 x 400/60 x 22 = 586.67; compute $1,760',close(b['warehouseCredits'],ecr) and close(b['computeCost'],ecr*3),b['warehouseCredits'])
        check('snowflake: storage = active 5 TB + Time Travel/Fail-safe (5 x 2% x (1+7) = 0.8 TB) at $23',close(b['storageExtraTB'],0.8) and close(b['storageTotalTB'],5.8) and close(b['storageCost'],133.4),b)
        check('snowflake: total $1,893.40/month, $22,720.80/year, idle share 25%',close(b['total'],1893.4,1e-6) and close(b['annual'],22720.8,1e-5) and close(b['idleShare'],0.25),(b['total'],b['annual']))
        check('snowflake: resource monitor quota = ceil(110% of credits) = 646',b['monitorQuota']==646,b['monitorQuota'])
        check('snowflake: 1-minute auto-suspend saves $352/month (20 x 4 min x 4 credits/hr x 22 x $3)',close(S['c1']['warehouseCredits'],4*(20*16)/60*22) and close(S['w']['suspend1MinSaving'],352,1e-6),S['w']['suspend1MinSaving'])
        check('snowflake: editions priced from the preset (Standard $2 / Enterprise $3 / Business Critical $4)',[round(e['total'],2) for e in S['w']['editions']]==[1306.73,1893.4,2480.07],[e['total'] for e in S['w']['editions']])
        check('snowflake: bursts closer than auto-suspend keep the warehouse on (billed = window, one resume)',S['freq']['billed']==600 and S['freq2']['billed']==600 and S['freq2']['resumes']==1,(S['freq'],S['freq2']))
        check('snowflake: sparse bursts billed per burst; billed time can never exceed window + one tail',S['sparse']['billed']==60 and S['busy']['billed']<=8*60+5 and S['none']['billed']==0,(S['sparse'],S['busy']))
        check('snowflake: scheduled mode L x 8 h x 22 d = 1,408 credits',close(S['sched']['warehouseCredits'],1408) and close(S['sched']['computeCost'],4224),S['sched'])
        check('snowflake: 3 clusters triple the compute',close(S['multi']['warehouseCredits'],b['warehouseCredits']*3))
        check('snowflake: cloud services free up to 10% of warehouse credits (100 used -> 41.3 billed = $124; 30 -> $0)',close(S['cloud']['cloudBilled'],100-58.66666666666667,1e-6) and close(S['cloud']['cloudCost'],(100-58.66666666666667)*3,1e-6) and S['cloudLow']['cloudCost']==0,S['cloud'])
        check('snowflake: serverless credits and egress add cost',close(S['srv']['serverlessCost'],150) and close(S['egress']['egressCost'],180) and close(S['srv']['total']-b['total'],150) and close(S['egress']['total']-b['total'],180))
        check('snowflake: Time Travel 90 days + 1% change = +4.85 TB; Fail-safe off = +0.1 TB',close(S['tt90']['storageExtraTB'],5*0.01*97) and close(S['nofs']['storageExtraTB'],5*0.02*1),(S['tt90']['storageExtraTB'],S['nofs']['storageExtraTB']))
        check('snowflake: invalid input yields no NaN/Infinity',all(isinstance(v,(int,float)) and v==v and abs(v)!=float('inf') for v in S['zero'].values()),S['zero'])
        check('snowflake: size table ($3 credit): XS $3/h, L $24/h, 6XL $1,536/h and $/second',S['table']==[{'size':'XS','credits':1,'perHour':3,'perSecond':3/3600},{'size':'L','credits':8,'perHour':24,'perSecond':24/3600},{'size':'6XL','credits':512,'perHour':1536,'perSecond':1536/3600}],S['table'])
        check('snowflake: published list-price presets (US $2/3/4 + $23; Ireland/Frankfurt $2.60/3.90/5.20; London $2.70/4/5.40)',S['presets']['aws-us-east-1']==[2,3,4,23] and S['presets']['aws-eu-west-1']==[2.6,3.9,5.2,23] and S['presets']['aws-eu-central-1']==[2.6,3.9,5.2,24.5] and S['presets']['aws-eu-west-2']==[2.7,4,5.4,24] and 'custom' in S['presets'],S['presets'])
        q=S['sql']
        check('snowflake sql: warehouse, auto-suspend seconds, monitor quota and triggers',"CREATE WAREHOUSE IF NOT EXISTS RPT_WH" in q and "WAREHOUSE_SIZE      = 'MEDIUM'" in q and 'AUTO_SUSPEND        = 300' in q and 'CREDIT_QUOTA = 646' in q and 'ON 100 PERCENT DO SUSPEND' in q and 'SUSPEND_IMMEDIATE' in q and 'SET RESOURCE_MONITOR = RPT_WH_MONITOR' in q,q[:300])
        check('snowflake sql: monitoring queries reference real ACCOUNT_USAGE views',all(x in q for x in ['snowflake.account_usage.warehouse_metering_history','metering_daily_history','storage_usage','query_history','credits_attributed_compute_queries']))
        check('snowflake sql: multi-cluster adds MAX_CLUSTER_COUNT; invalid name falls back; 6XL maps to X6LARGE; 1 min = 60 s',"MAX_CLUSTER_COUNT   = 3" in S['sqlMulti'] and 'ANALYTICS_WH' in S['sqlMulti'] and "X6LARGE" in S['sqlXS'] and 'AUTO_SUSPEND        = 60' in S['sqlXS'] and 'MAX_CLUSTER_COUNT' not in q)

        # ================= Snowflake UI =================
        await page.evaluate('document.getElementById("t-snowflake").scrollIntoView()'); await page.wait_for_timeout(300)
        r=await page.inner_text('#sn-results'); check('sn ui: defaults (US East, Enterprise) -> $1,893 / month',('$1,760' in r) and ('$1,893' in r) and ('587' in r),r.replace('\n',' | ')[:200])
        check('sn ui: price and storage prefilled from preset',(await page.input_value('#sn-price'))=='3' and (await page.input_value('#sn-sprice'))=='23')
        await page.select_option('#sn-edition','std'); await page.wait_for_timeout(100); check('sn ui: Standard edition -> $2 per credit and cheaper total',(await page.input_value('#sn-price'))=='2' and '$1,307' in await page.inner_text('#sn-results'))
        await page.select_option('#sn-preset','aws-eu-central-1'); await page.wait_for_timeout(100); check('sn ui: Frankfurt preset -> $2.60 credit, $24.50 storage',(await page.input_value('#sn-price'))=='2.6' and (await page.input_value('#sn-sprice'))=='24.5')
        await page.select_option('#sn-preset','aws-us-east-1'); await page.select_option('#sn-edition','ent')
        await page.select_option('#sn-mode','scheduled'); await page.wait_for_timeout(100)
        check('sn ui: scheduled mode swaps the input group',await page.is_hidden('#sn-bursty') and await page.is_visible('#sn-sched'))
        await page.select_option('#sn-mode','bursty'); await page.select_option('#sn-size','L'); await page.wait_for_timeout(100); check('sn ui: size L doubles compute ($3,520)','$3,520' in await page.inner_text('#sn-results'),await page.inner_text('#sn-results'))
        await page.select_option('#sn-size','M'); await page.fill('#sn-name','sales_dw'); await page.wait_for_timeout(100); check('sn ui: SQL uses the typed warehouse name','CREATE WAREHOUSE IF NOT EXISTS SALES_DW' in await page.inner_text('#sn-sql'))
        check('sn ui: edition and size tables populated',await page.locator('#sn-editions tr').count()==3 and await page.locator('#sn-sizes tr').count()==10 and await page.locator('#sn-sizes tr.sel').count()==1)
        for i in ['#sn-bursts','#sn-active','#sn-storage','#sn-cloud']: await page.fill(i,'')
        await page.wait_for_timeout(100); check('sn ui: blank inputs never show NaN','NaN' not in await page.inner_text('#snow-calc'))
        await page.fill('#sn-bursts','20'); await page.fill('#sn-active','15'); await page.fill('#sn-storage','5'); await page.fill('#sn-cloud','100'); await page.wait_for_timeout(100)
        check('sn ui: cloud services note explains the 10% allowance','10% of warehouse credits' in await page.inner_text('#sn-note'))
        await page.click('#sn-copy'); await page.wait_for_timeout(200); check('sn ui: copy SQL','CREATE WAREHOUSE' in await page.evaluate('navigator.clipboard.readText()'))

        # ================= AWS estimator: pure =================
        await page.wait_for_timeout(300)
        W=await page.evaluate('''async()=>{const A=DMAws,d=await (await fetch('/data/aws-prices-us-east-1.json')).json(),L=(l)=>A.lineCost(l,d),r=(x)=>Math.round(x*100)/100;
          const ec=L({type:'ec2',os:'Linux',instanceType:'m6i.large',count:2,pricing:'od',usage:'always'}),part=L({type:'ec2',os:'Linux',instanceType:'t3.micro',count:1,pricing:'od',usage:'hours',hoursPerMonth:100}),cap=L({type:'ec2',os:'Linux',instanceType:'t3.micro',count:1,pricing:'od',usage:'hours',hoursPerMonth:9999}),
          r1=L({type:'ec2',os:'Linux',instanceType:'m6i.large',count:1,pricing:'1n'}),r3a=L({type:'ec2',os:'Linux',instanceType:'m6i.large',count:2,pricing:'3a'}),r1p=L({type:'ec2',os:'Linux',instanceType:'m6i.large',count:1,pricing:'1p',usage:'hours',hoursPerMonth:10}),win=L({type:'ec2',os:'Windows',instanceType:'m6i.large',count:1,pricing:'od'}),
          bad=L({type:'ec2',os:'Linux',instanceType:'nope.huge',count:1}),neg=L({type:'ec2',os:'Linux',instanceType:'m6i.large',count:-5}),
          gp3=L({type:'ebs',volType:'gp3',count:2,sizeGB:100,iops:3000,throughput:125,snapshotGB:0}),gp3x=L({type:'ebs',volType:'gp3',count:2,sizeGB:100,iops:5000,throughput:250,snapshotGB:100}),io1=L({type:'ebs',volType:'io1',count:1,sizeGB:100,iops:1000}),gp2=L({type:'ebs',volType:'gp2',count:1,sizeGB:100}),sc1=L({type:'ebs',volType:'sc1',count:1,sizeGB:1000}),
          rdsM=L({type:'rds',engine:'PostgreSQL',instanceType:'db.m6g.large',deployment:'multi',count:1,pricing:'od',storageGB:100,storageType:'gp3',iops:3000}),rdsS=L({type:'rds',engine:'PostgreSQL',instanceType:'db.m6g.large',deployment:'single',count:1,pricing:'od',storageGB:100,storageType:'gp3',iops:3000}),
          rdsRI=L({type:'rds',engine:'PostgreSQL',instanceType:'db.m6g.large',deployment:'single',count:1,pricing:'1n',storageGB:100,storageType:'gp3',iops:3000}),rdsIo=L({type:'rds',engine:'MySQL',instanceType:'db.m6g.large',deployment:'single',count:1,pricing:'od',storageGB:100,storageType:'io1',iops:1000}),rdsGp3x=L({type:'rds',engine:'PostgreSQL',instanceType:'db.m6g.large',deployment:'single',count:1,pricing:'od',storageGB:100,storageType:'gp3',iops:5000,backupGB:200}),
          aur=L({type:'rds',engine:'Aurora PostgreSQL',instanceType:'db.r6g.large',count:2,pricing:'od',storageGB:100,ioMillions:50}),auro=L({type:'rds',engine:'Aurora PostgreSQL (I/O-Optimized)',instanceType:'db.r6g.large',count:1,pricing:'od',storageGB:100,ioMillions:50}),
          s3a=L({type:'s3',storageClass:'std',gb:1000,putK:1000,getK:10000}),s3b=L({type:'s3',storageClass:'std',gb:100000}),s3ia=L({type:'s3',storageClass:'ia',gb:1000}),
          dto=L({type:'dto',gb:300,freeTier:true}),dtoBig=L({type:'dto',gb:15000,freeTier:true}),dtoNoFree=L({type:'dto',gb:300,freeTier:false}),dtoSmall=L({type:'dto',gb:50,freeTier:true}),
          nat=L({type:'nat',count:1,gb:200}),alb=L({type:'lb',lbType:'alb',count:1,lcu:2}),nlb=L({type:'lb',lbType:'nlb',count:1,lcu:1}),ip=L({type:'ipv4',count:3}),unk=L({type:'wat'});
          const lines=[{type:'ec2',os:'Linux',instanceType:'m6i.large',count:2,pricing:'od'},{type:'ec2',os:'Linux',instanceType:'m6i.large',count:1,pricing:'3a'},{type:'rds',engine:'PostgreSQL',instanceType:'db.m6g.large',deployment:'multi',count:1,pricing:'od',storageGB:100,storageType:'gp3',iops:3000},{type:'dto',gb:300}];
          const est=A.estimate(lines,d),csv=A.toCSV(lines,est,'US East, "Virginia"');
          return {tier:[A.tieredCost(d.s3.std,0),A.tieredCost(d.s3.std,1000),A.tieredCost(d.s3.std,51200),A.tieredCost(d.s3.std,100000),A.tieredCost([],5),A.tieredCost(d.dto,-5)],
           ec:[ec.monthly,ec.upfront,ec.first12],part:part.monthly,cap:cap.hours,r1:[r1.monthly,r1.upfront],r3a:[r3a.monthly,r3a.upfront,r3a.first12],r1p:{hours:r1p.hours,monthly:r1p.monthly,upfront:r1p.upfront},win:win.monthly,bad:{ok:bad.ok,m:bad.monthly,notes:bad.notes.length},neg:neg.monthly,
           gp3:gp3.monthly,gp3x:gp3x.monthly,io1:io1.monthly,gp2:gp2.monthly,sc1:sc1.monthly,rdsM:rdsM.monthly,rdsS:rdsS.monthly,rdsRI:[rdsRI.monthly,rdsRI.hours],rdsIo:rdsIo.monthly,rdsGp3x:rdsGp3x.monthly,aur:aur.monthly,auro:auro.monthly,
           s3a:s3a.monthly,s3b:s3b.monthly,s3ia:s3ia.monthly,dto:dto.monthly,dtoBig:dtoBig.monthly,dtoNoFree:dtoNoFree.monthly,dtoSmall:dtoSmall.monthly,nat:nat.monthly,alb:alb.monthly,nlb:nlb.monthly,ip:ip.monthly,unk:unk.ok,
           est:{monthly:est.monthly,upfront:est.upfront,first12:est.first12,groups:est.groups,save:est.savings1yNoUpfront},csv:csv,
           aurIO:[d.rds.engines['Aurora PostgreSQL']['db.r6g.large'].single,d.rds.engines['Aurora PostgreSQL (I/O-Optimized)']['db.r6g.large'].single],
           ri:{m6i1n:d.ec2.Linux['m6i.large'].ri['1n'],m6i1p:d.ec2.Linux['m6i.large'].ri['1p'],rds1n:d.rds.engines.PostgreSQL['db.m6g.large'].ri_single['1n'],rds1nMulti:d.rds.engines.PostgreSQL['db.m6g.large'].ri_multi['1n']}}}''')
        check('aws tiers: progressive S3/DTO pricing (0, 1000 GB, 50 TB, 100 TB, empty, negative)',close(W['tier'][0],0) and close(W['tier'][1],23) and close(W['tier'][2],1177.6,1e-6) and close(W['tier'][3],51200*0.023+48800*0.022,1e-6) and W['tier'][4]==0 and W['tier'][5]==0,W['tier'])
        check('aws ec2: 2 x m6i.large On-Demand = 2 x 730 x $0.096 = $140.16',close(W['ec'][0],140.16) and W['ec'][1]==0 and close(W['ec'][2],140.16*12),W['ec'])
        check('aws ec2: custom hours (100 h t3.micro = $1.04) and capped at 730 h',close(W['part'],1.04) and W['cap']==730,(W['part'],W['cap']))
        check('aws ec2: 1yr No Upfront = 730 x 0.0635; 3yr All Upfront = $0/mo + $996 each upfront, first 12 months = upfront',close(W['r1'][0],730*0.0635) and W['r1'][1]==0 and W['r3a'][0]==0 and W['r3a'][1]==1992 and W['r3a'][2]==1992,(W['r1'],W['r3a']))
        check('aws ec2: Reserved Instances bill every hour (custom hours ignored) with Partial Upfront split',W['r1p']['hours']==730 and close(W['r1p']['monthly'],730*W['ri']['m6i1p'][0]) and close(W['r1p']['upfront'],W['ri']['m6i1p'][1]),W['r1p'])
        check('aws ec2: Windows costs more than Linux; unknown type flagged with no cost; negative count clamped',W['win']>W['ec'][0]/2 and not W['bad']['ok'] and W['bad']['m']==0 and W['bad']['notes']>=1 and W['neg']==0,(W['win'],W['bad'],W['neg']))
        check('aws ebs: gp3 2 x 100 GB = $16; extra IOPS/throughput and snapshots priced ($46 + $5)',close(W['gp3'],16) and close(W['gp3x'],16+2*2000*0.005+2*125*0.04+5),(W['gp3'],W['gp3x']))
        check('aws ebs: io1 100 GB + 1000 IOPS = $12.50 + $65; gp2 $10; sc1 1 TB $15',close(W['io1'],77.5) and close(W['gp2'],10) and close(W['sc1'],15),(W['io1'],W['gp2'],W['sc1']))
        check('aws rds: PostgreSQL Multi-AZ db.m6g.large + 100 GB gp3 = $232.14 + $23 = $255.14',close(W['rdsM'],255.14),W['rdsM'])
        check('aws rds: Single-AZ = $116.07 + $11.50; 1yr RI uses RI hourly and bills 730 h',close(W['rdsS'],127.57) and close(W['rdsRI'][0],730*W['ri']['rds1n'][0]+11.5) and W['rdsRI'][1]==730,(W['rdsS'],W['rdsRI']))
        check('aws rds: io1 storage + IOPS (MySQL); gp3 extra IOPS above 3,000 baseline + extra backup storage',W['rdsIo']>127 and W['rdsGp3x']>W['rdsS']+10,(W['rdsIo'],W['rdsGp3x']))
        check('aws aurora: 2 x r6g.large + 100 GB x $0.10 + 50M I/O x $0.20; I/O-Optimized has $0.225/GB and no I/O charge',close(W['aur'],2*730*W['aurIO'][0]+10+10,1e-6) and close(W['auro'],730*W['aurIO'][1]+22.5,1e-6),(W['aur'],W['auro'],W['aurIO']))
        check('aws s3: 1000 GB + 1M PUT + 10M GET = $23 + $5 + $4; 100 TB tiers; Standard-IA $12.50',close(W['s3a'],32) and close(W['s3b'],51200*0.023+48800*0.022,1e-6) and close(W['s3ia'],12.5),(W['s3a'],W['s3b'],W['s3ia']))
        check('aws transfer: 300 GB with 100 GB free = $18; 15 TB across tiers; free allowance off = $27; under 100 GB = $0',close(W['dto'],18) and close(W['dtoBig'],10240*0.09+(14900-10240)*0.085,1e-6) and close(W['dtoNoFree'],27) and W['dtoSmall']==0,(W['dto'],W['dtoBig'],W['dtoNoFree'],W['dtoSmall']))
        check('aws network: NAT $32.85 + $9; ALB 2 LCU $28.11; NLB $20.81; 3 public IPv4 $10.95',close(W['nat'],41.85) and close(W['alb'],730*(0.0225+2*0.008),1e-6) and close(W['nlb'],730*(0.0225+0.006),1e-6) and close(W['ip'],10.95) and W['unk'] is False,(W['nat'],W['alb'],W['nlb'],W['ip']))
        e=W['est']
        check('aws estimate: totals, upfront and first-12-months combine lines (monthly = 413.30, upfront = $996)',close(e['monthly'],140.16+255.14+18,1e-6) and e['upfront']==996 and close(e['first12'],996+12*e['monthly'],1e-6),e)
        check('aws estimate: grouped by service; 1yr-RI tip = EC2 47.45 + RDS Multi-AZ 730 x (0.318 - RI) per month',set(e['groups'])=={'EC2','RDS','Data transfer'} and close(e['groups']['EC2'],140.16) and close(e['save'],2*730*(0.096-0.0635)+730*(0.318-W['ri']['rds1nMulti'][0]),1e-6),(e['groups'],e['save']))
        check('aws csv: header, one row per line, TOTAL row, commas/quotes escaped',W['csv'].split('\n')[0]=='Service,Description,Region,Upfront (USD),Monthly (USD),First 12 months (USD)' and len(W['csv'].split('\n'))==6 and W['csv'].split('\n')[-1].startswith('TOTAL') and '"US East, ""Virginia"""' in W['csv'],W['csv'][:300])

        # ================= AWS estimator: UI =================
        await page.goto(f'{BASE}/tools.html#t-aws-cost'); await page.wait_for_timeout(2500)
        mon=lambda: page.inner_text('#aws-monthly')
        check('aws ui: example estimate loads with 8 services and prices from the API','Prices: AWS Price List API' in await page.inner_text('#aws-status') and await page.locator('.aws-line').count()==8,await page.inner_text('#aws-status'))
        m0=await page.evaluate('DMAws.money(__awsState().est.monthly)'); check('aws ui: monthly total matches the model',(await mon())==m0 and (await mon())=='$378.07',await mon())
        check('aws ui: region list has 7 entries, us-east-1 selected',await page.locator('#aws-region option').count()==7 and (await page.input_value('#aws-region'))=='us-east-1')
        check('aws ui: cost breakdown bars per service group',await page.locator('.aws-grow').count()>=6 and 'EC2' in await page.inner_text('#aws-groups'))
        await page.click('[data-aws-add="ec2"]'); await page.wait_for_timeout(100); check('aws ui: add EC2 -> 9 lines',await page.locator('.aws-line').count()==9)
        await page.locator('.aws-line >> nth=8').locator('.aws-del').click(); await page.wait_for_timeout(100); check('aws ui: remove -> 8 lines and total back',await page.locator('.aws-line').count()==8 and (await mon())=='$378.07')
        await page.locator('.aws-line >> nth=0').get_by_text('Duplicate').click(); await page.wait_for_timeout(100); check('aws ui: duplicate adds an identical line (+$140.16)',await page.locator('.aws-line').count()==9 and (await mon())=='$518.23',await mon())
        await page.locator('.aws-line >> nth=1').locator('.aws-del').click(); await page.wait_for_timeout(100)
        first=page.locator('.aws-line >> nth=0')
        await first.locator('select').nth(3).select_option('3a'); await page.wait_for_timeout(150)
        check('aws ui: 3yr All Upfront shows upfront cost and lowers monthly',(await page.inner_text('#aws-upfront'))=='$1,992.00' and (await page.inner_text('.aws-line >> nth=0 >> .aws-line-cost')).startswith('Monthly $0.00'),await page.inner_text('.aws-line >> nth=0 >> .aws-line-cost'))
        check('aws ui: first 12 months = upfront + 12 x monthly',(await page.inner_text('#aws-first12'))==await page.evaluate('DMAws.money(__awsState().est.first12)'))
        await first.locator('select').nth(3).select_option('od'); await first.locator('select').nth(4).select_option('hours'); await page.wait_for_timeout(100)
        await first.locator('input[type=number]').nth(1).fill('100'); await page.wait_for_timeout(100)
        check('aws ui: custom hours field appears and lowers cost (2 x 100 h x $0.096 = $19.20)','Monthly $19.20' in await page.inner_text('.aws-line >> nth=0 >> .aws-line-cost'),await page.inner_text('.aws-line >> nth=0 >> .aws-line-cost'))
        await first.locator('select').nth(1).select_option('c6i'); await page.wait_for_timeout(150)
        check('aws ui: family change repopulates sizes and reprices',(await first.locator('select').nth(2).input_value()).startswith('c6i.') and 'c6i' in await page.locator('.aws-line').nth(0).locator('.aws-items').inner_text())
        # region switch auto-fixes unavailable instance types
        unavail=await page.evaluate('''async()=>{const a=await (await fetch('/data/aws-prices-us-east-1.json')).json(),b=await (await fetch('/data/aws-prices-ap-south-1.json')).json();const t=Object.keys(a.ec2.Linux).find(k=>!b.ec2.Linux[k]&&k.split('.')[0]!==k);return t}''')
        await first.locator('select').nth(1).select_option(unavail.split('.')[0]); await first.locator('select').nth(2).select_option(unavail); await page.wait_for_timeout(100)
        await page.select_option('#aws-region','ap-south-1'); await page.wait_for_timeout(2000)
        check('aws ui: switching region keeps the estimate and fixes types missing there (no unavailable lines)',await page.locator('.aws-bad').count()==0 and 'Mumbai' in (await page.inner_text('#aws-region option:checked')) and await page.locator('.aws-line').count()==8,(unavail,await page.locator('.aws-bad').count()))
        check('aws ui: status shows publication dates for the region','Prices: AWS Price List API' in await page.inner_text('#aws-status'))
        await page.select_option('#aws-region','us-east-1'); await page.wait_for_timeout(1500)
        rds=page.locator('.aws-line[data-type=rds]'); await rds.locator('select').nth(0).select_option('Aurora PostgreSQL'); await page.wait_for_timeout(200)
        labels=await rds.locator('label.field').all_inner_texts()
        check('aws ui: choosing Aurora removes the Multi-AZ field and shows I/O requests, hides it for I/O-Optimized',not any('Deployment' in l for l in labels) and any('I/O requests' in l for l in labels))
        await rds.locator('select').nth(0).select_option('Aurora PostgreSQL (I/O-Optimized)'); await page.wait_for_timeout(200)
        check('aws ui: I/O-Optimized hides the I/O requests field',not any('I/O requests' in l for l in await rds.locator('label.field').all_inner_texts()))
        async with page.expect_download() as dl: await page.click('#aws-csv')
        dlo=await dl.value; path=await dlo.path(); csv=open(path).read()
        check('aws ui: CSV download has TOTAL row and region name',dlo.suggested_filename=='aws-estimate-us-east-1.csv' and 'TOTAL' in csv and 'N. Virginia' in csv,(dlo.suggested_filename,csv[:80]))
        await page.click('#aws-copy'); await page.wait_for_timeout(200); clip=await page.evaluate('navigator.clipboard.readText()'); check('aws ui: copy summary lists services and totals','AWS estimate (US East (N. Virginia))' in clip and 'Monthly: $' in clip and 'First 12 months: $' in clip,clip[:100])
        await page.click('#aws-clear'); await page.wait_for_timeout(100); check('aws ui: clear all -> no lines, $0 totals, empty message',await page.locator('.aws-line').count()==0 and (await mon())=='$0.00' and await page.is_visible('#aws-empty'))
        for t in ['ec2','rds','ebs','s3','dto','nat','lb','ipv4']: await page.click(f'[data-aws-add="{t}"]')
        await page.wait_for_timeout(200); check('aws ui: every service type can be added with sensible defaults (>0 total, no NaN)',await page.locator('.aws-line').count()==8 and 'NaN' not in await page.inner_text('#aws-calc') and (await mon())!='$0.00',await mon())
        await page.fill('.aws-line[data-type=s3] input >> nth=0','-5'); await page.wait_for_timeout(100); check('aws ui: negative / blank numbers do not break totals','NaN' not in await page.inner_text('#aws-calc'))
        mp=await ctx.new_page(); await mp.set_viewport_size({'width':390,'height':800}); await mp.goto(f'{BASE}/tools.html#t-aws-cost'); await mp.wait_for_timeout(2500); await mp.click('#tf-sample') if False else None
        check('mobile: AWS estimator has no horizontal scroll',await mp.evaluate('document.documentElement.scrollWidth-innerWidth')<=1,await mp.evaluate('document.documentElement.scrollWidth-innerWidth'))
        await mp.goto(f'{BASE}/tools.html'); await mp.wait_for_timeout(600); await mp.click('#tf-sample'); await mp.wait_for_timeout(300); await mp.evaluate('document.querySelector(".tf-res").open=true')
        check('mobile: Terraform analyzer and Snowflake tool have no horizontal scroll',await mp.evaluate('document.documentElement.scrollWidth-innerWidth')<=1,await mp.evaluate('document.documentElement.scrollWidth-innerWidth'))
        unl=await page.evaluate('[...document.querySelectorAll("#t-terraform-plan input, #t-terraform-plan textarea, #snow-calc input, #snow-calc select, #aws-calc input, #aws-calc select")].filter(e=>!(e.closest("label")||e.getAttribute("aria-label"))).map(e=>e.id||e.type)')
        check('a11y: every input in the three new tools has a label',unl==[],unl)
        ids=await page.evaluate('[...document.querySelectorAll("[id]")].map(e=>e.id)'); check('html: no duplicate ids on tools page',len(ids)==len(set(ids)),[i for i in set(ids) if ids.count(i)>1])
        check('no JS errors on tools page',not errs,errs)
        await br.close()
    f=[r for r in res if not r[1]]
    print(f'\n{len(res)-len(f)}/{len(res)} passed')
    for r in f: print('FAILED:',r)
asyncio.run(main())
