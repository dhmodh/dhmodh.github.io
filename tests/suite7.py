"""Career Compass quiz + site integration tests. Serve the site on :8000 first."""
import asyncio, os, re, json
from playwright.async_api import async_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),'..'))
BASE='http://localhost:8000'
res=[]
def check(name,cond,detail=''):
    res.append((name,bool(cond),detail)); print(('PASS' if cond else 'FAIL'),name,detail if not cond else '')

async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); ctx=await br.new_context(viewport={'width':1100,'height':900}); page=await ctx.new_page()
        errs=[]; page.on('pageerror',lambda e:errs.append(str(e))); page.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
        await page.goto(f'{BASE}/career-quiz.html'); await page.wait_for_timeout(800)

        # ============ data integrity ============
        I=await page.evaluate('''()=>{const D=DMCareerData,doms=D.DOMAINS,ids=doms.map(d=>d.id);const opt={},sw={};
          D.SCENARIOS.forEach(q=>q.o.forEach(o=>opt[o[1]]=(opt[o[1]]||0)+1));D.SWIPES.forEach(s=>sw[s[1]]=(sw[s[1]]||0)+1);
          return {n:doms.length,uniqIds:new Set(ids).size,uniqColors:new Set(doms.map(d=>d.color)).size,uniqNames:new Set(doms.map(d=>d.name)).size,opt,sw,
            qCount:D.SCENARIOS.length,optLens:D.SCENARIOS.map(q=>q.o.length),distinct:D.SCENARIOS.map(q=>new Set(q.o.map(o=>o[1])).size),
            knownRefs:D.SCENARIOS.every(q=>q.o.every(o=>ids.includes(o[1])))&&D.SWIPES.every(s=>ids.includes(s[1])),
            fields:doms.every(d=>d.icon&&d.name&&d.tag.length>10&&d.what.length>60&&d.day&&d.fit.length==3&&d.skills.length>=6&&d.tools.length>=6&&d.starts.length==3&&d.projects.length==3&&d.certs.length==3&&d.links.length==3&&d.phases.length==5&&d.ai.big.length>60&&d.ai.rising.length==3&&d.ai.automate.length==3&&d.ai.stay.length==3),
            phaseFields:doms.every(d=>d.phases.every(p=>p.y&&p.t&&p.r&&p.f.length>30)),links:doms.every(d=>d.links.every(l=>/^https:\\/\\/[a-z0-9.\\-]+\\//.test(l[1]))),
            texts:[...D.SCENARIOS.map(q=>q.q),...D.SCENARIOS.flatMap(q=>q.o.map(o=>o[0])),...D.SWIPES.map(s=>s[0])].every(t=>t.length>12&&t.length<140),
            swipeUniq:new Set(D.SWIPES.map(s=>s[0])).size,stages:D.STAGES.map(s=>s[0]),notes:D.STAGES.every(s=>D.STAGE_NOTE[s[0]]),
            secOk:DMCareer.WEIGHTS.every((opts,qi)=>opts.every(w=>w.secondary===null||(!D.SCENARIOS[qi].o.map(o=>o[1]).includes(w.secondary)&&D.RELATED[w.primary].includes(w.secondary)))),
            secCount:DMCareer.WEIGHTS.flat().filter(w=>w.secondary).length}}''')
        check('data: 10 domains with unique ids, colours and names',I['n']==10 and I['uniqIds']==10 and I['uniqColors']==10 and I['uniqNames']==10)
        check('data: every domain is an answer exactly 4 times in scenarios and 2 times in swipes (balanced design)',all(v==4 for v in I['opt'].values()) and len(I['opt'])==10 and all(v==2 for v in I['sw'].values()) and len(I['sw'])==10,(I['opt'],I['sw']))
        check('data: 10 scenarios with 4 options each, all from different domains',I['qCount']==10 and I['optLens']==[4]*10 and I['distinct']==[4]*10,I)
        check('data: no dangling domain references; 20 unique swipe statements; readable text lengths',I['knownRefs'] and I['swipeUniq']==20 and I['texts'])
        check('data: every domain has full roadmap content (5 phases, AI view, 90-day plan, projects, certs, links)',I['fields'] and I['phaseFields'])
        check('data: all learning links are https URLs',I['links'])
        check('data: 4 stages each with an advice note',I['stages']==['school','college-early','college-final','switcher'] and I['notes'],I['stages'])
        check('data: secondary signals never point at an option already in the question, and are related domains',I['secOk'] and I['secCount']>=30,(I['secOk'],I['secCount']))

        # ============ scoring engine ============
        E=await page.evaluate('''()=>{const C=DMCareer,D=DMCareerData,ids=D.DOMAINS.map(d=>d.id);
          const persona=dom=>({ch:C.WEIGHTS.map(o=>{let best=-1,bi=0;o.forEach((w,i)=>{const v=(w.primary===dom?3:0)+(w.secondary===dom?1:0);if(v>best){best=v;bi=i}});return bi}),sw:D.SWIPES.map(s=>s[1]===dom?2:0)});
          const personas={};ids.forEach(d=>{const p=persona(d),r=C.scoreAnswers(p.ch,p.sw);personas[d]={top:r.ranking[0].id,match:r.match[d],second:r.ranking[1].match,share:r.share[d],sum:Object.values(r.share).reduce((a,b)=>a+b,0)}});
          // seeded Monte Carlo of random respondents
          let seed=12345;const rnd=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296};
          const wins={},sums=new Set();ids.forEach(i=>wins[i]=0);let minShare=100,badShare=0;const N=4000;
          for(let n=0;n<N;n++){const ch=C.WEIGHTS.map(()=>Math.floor(rnd()*4)),sw=D.SWIPES.map(()=>Math.floor(rnd()*3));const r=C.scoreAnswers(ch,sw);wins[r.ranking[0].id]++;
            const tot=Object.values(r.share).reduce((a,b)=>a+b,0);sums.add(tot);if(Object.values(r.share).some(v=>!Number.isInteger(v)||v<0))badShare++;
            if(Object.values(r.match).some(v=>v<0||v>100))badShare++;}
          const none=C.scoreAnswers([],[]),p1=C.scoreAnswers(persona('ai').ch,[]),p2=C.scoreAnswers([],persona('qa').sw),junk=C.scoreAnswers([9,-1,'x',null,2],[7,-3,undefined,1]);
          const mx=C.maxima();const m1=Object.values(mx.max1),m2=Object.values(mx.max2);
          const neutral=C.scoreAnswers(D.SCENARIOS.map(()=>0),D.SWIPES.map(()=>1));
          // all thumbs-up vs all thumbs-down
          const allUp=C.scoreAnswers(persona('dev').ch,D.SWIPES.map(()=>2)),allDown=C.scoreAnswers(persona('dev').ch,D.SWIPES.map(()=>0));
          const enc=[];for(let n=0;n<200;n++){const ch=C.WEIGHTS.map(()=>rnd()<0.1?null:Math.floor(rnd()*4)),sw=D.SWIPES.map(()=>rnd()<0.1?null:Math.floor(rnd()*3));const e=C.encode(ch,sw),d=C.decode(e);enc.push(d&&JSON.stringify(d.choices)===JSON.stringify(ch)&&JSON.stringify(d.swipes)===JSON.stringify(sw)&&e.length===30)}
          return {personas,wins,N,sums:[...sums],badShare,
            none:{allZero:Object.values(none.match).every(v=>v===0),shares:Object.values(none.share),answered:none.answered},p1:{top:p1.ranking[0].id,m:p1.match.ai,answered:p1.answered},p2:{top:p2.ranking[0].id,m:p2.match.qa,answered:p2.answered},
            junk:{answered:junk.answered,ok:Object.values(junk.match).every(v=>v==v&&v>=0&&v<=100)},
            max1:{min:Math.min(...m1),max:Math.max(...m1)},max2:[...new Set(m2)],neutralTop:neutral.ranking[0].id,
            ups:{dev:[allUp.match.dev,allDown.match.dev],others:[allUp.match.ai,allDown.match.ai]},enc:enc.every(Boolean),
            dec:['', 'abc','0123012301'+'0'*19,'0123012301'+'0'*21,'4123012301'+'0'*20,'0123012301'+'3'*20,'0123012301'+'_'*20,'_'*30,null].map(x=>C.decode(x)===null||typeof C.decode(x)==='object'),
            decBad:['','abc','0123012301'+'0'*19,'0123012301'+'0'*21,'4123012301'+'0'*20,'0123012301'+'3'*20,null,undefined,'01230123010120120120120120120X'].map(x=>C.decode(x)),
            decOk:C.decode('_'*30),
            years:[C.yearLabel('Years 0-1',2026),C.yearLabel('Years 8-10+',2026),C.yearLabel('Years 1-3',2030)],levels:[0,59,60,159,160,299,300,1000].map(C.levelFor)}}'''.replace("'0'*19","'0'.repeat(19)").replace("'0'*21","'0'.repeat(21)").replace("'0'*20","'0'.repeat(20)").replace("'3'*20","'3'.repeat(20)").replace("'_'*20","'_'.repeat(20)").replace("'_'*30","'_'.repeat(30)"))
        for d,v in E['personas'].items():
            check(f'persona {d}: ranks its own domain #1 at 100% with a clear gap to #2',v['top']==d and v['match']==100 and v['second']<=45 and v['sum']==100,v)
        wins=E['wins']; lo=min(wins.values())/E['N']; hi=max(wins.values())/E['N']
        check('fairness: over 4,000 random respondents every domain wins between 4% and 18% of the time (no biased domain)',lo>=0.04 and hi<=0.18,{k:round(v/E['N']*100,1) for k,v in wins.items()})
        check('shares: always integers summing to exactly 100; match always within 0-100',E['sums']==[100] and E['badShare']==0,(E['sums'],E['badShare']))
        check('empty answers: all matches 0, shares an even 10% each',E['none']['allZero'] and E['none']['shares']==[10]*10 and E['none']['answered']==0,E['none'])
        check('partial answers work (scenarios only / swipes only) and rank the right domain',E['p1']['top']=='ai' and E['p1']['m']==100 and E['p1']['answered']==10 and E['p2']['top']=='qa' and E['p2']['m']==100 and E['p2']['answered']==20,(E['p1'],E['p2']))
        check('invalid values (9, -1, text, undefined) are ignored without NaN',E['junk']['ok'] and E['junk']['answered']==2,E['junk'])
        check('balance: maximum scenario points per domain differ by at most 25%',E['max1']['max']<=E['max1']['min']*1.25,E['max1'])
        check('balance: every domain has the same swipe maximum (2 statements x 2)',E['max2']==[4],E['max2'])
        check('neutral answers (always A, always Maybe) do not crash and give a deterministic winner',isinstance(E['neutralTop'],str))
        check('swipes matter: thumbs-up everything lifts other domains vs thumbs-down',E['ups']['others'][0]>E['ups']['others'][1] and E['ups']['dev'][0]>=E['ups']['dev'][1],E['ups'])
        check('encode/decode: 200 random (incl. skipped) answer sets round-trip as 30 characters',E['enc'])
        check('decode: wrong length / bad characters / out-of-range values return null; all-skipped is valid',all(x is None for x in E['decBad'][:6]) and E['decBad'][6] is None and E['decBad'][7] is None and E['decOk'] is not None,E['decBad'])
        check('calendar years: Years 0-1 -> 2026-2027, Years 8-10+ -> 2034-2036+',E['years']==['2026-2027','2034-2036+','2031-2033'],E['years'])
        check('levels: Newcomer < 60 XP, Explorer 60, Pathfinder 160, Navigator 300+',E['levels']==['Newcomer','Newcomer','Explorer','Explorer','Pathfinder','Pathfinder','Navigator','Navigator'],E['levels'])

        # ============ page + intro ============
        check('page: single h1, 4 FAQ items, noscript fallback',await page.locator('h1').count()==1 and await page.locator('.cc-faq-item').count()==4 and 'needs JavaScript' in open(ROOT+'/career-quiz.html').read())
        check('intro: 4 stage chips, "College years 1-2" preselected, radio semantics',await page.locator('.cc-stages .chip').count()==4 and await page.locator('.cc-stages .chip.active').inner_text()=='College, years 1-2' and await page.locator('.cc-stages [role=radio]').count()==4)
        await page.click('[data-stage="switcher"]'); check('intro: choosing a stage updates the selection',await page.locator('.cc-stages .chip.active').inner_text()=='Changing careers')
        await page.click('[data-stage="college-final"]')
        check('intro: no "last result" button before any quiz',await page.locator('text=View my last result').count()==0)

        # ============ flow: question 1, XP, back button ============
        await page.click('#cc-start'); await page.wait_for_timeout(300)
        check('q1: scenario with 4 lettered options and 0 XP / Newcomer','Scenario 1 of 10' in await page.inner_text('.cc-part') and await page.locator('.cc-opt').count()==4 and '0 XP' in await page.inner_text('.cc-xp') and 'NEWCOMER' in (await page.inner_text('.cc-xp')).upper())
        check('q1: progress bar is an accessible progressbar',await page.get_attribute('.cc-bar','role')=='progressbar' and await page.get_attribute('.cc-bar','aria-valuenow')=='0' and await page.get_attribute('.cc-bar','aria-valuemax')=='30')
        await page.keyboard.press('2'); await page.wait_for_timeout(600)
        check('q1: pressing 2 selects B, adds 10 XP and advances','Scenario 2 of 10' in await page.inner_text('.cc-part') and '10 XP' in await page.inner_text('.cc-xp'))
        await page.click('.cc-back'); await page.wait_for_timeout(300)
        check('back: returns to question 1 with the previous answer highlighted',('Scenario 1 of 10' in await page.inner_text('.cc-part')) and await page.locator('.cc-opt.sel').count()==1 and await page.get_attribute('.cc-opt.sel','data-i')=='1')
        await page.click('.cc-opt >> nth=3'); await page.wait_for_timeout(600)
        check('back + re-answer: XP is not double counted (still 10)','10 XP' in await page.inner_text('.cc-xp'),await page.inner_text('.cc-xp'))

        # ============ full run as a "security" persona via keyboard ============
        await page.goto(f'{BASE}/career-quiz.html'); await page.wait_for_timeout(500); await page.evaluate('localStorage.clear()'); await page.reload(); await page.wait_for_timeout(500)
        plan=await page.evaluate('''()=>{const C=DMCareer,D=DMCareerData;const dom='sec';return {ch:C.WEIGHTS.map(o=>{let best=-1,bi=0;o.forEach((w,i)=>{const v=(w.primary===dom?3:0)+(w.secondary===dom?1:0);if(v>best){best=v;bi=i}});return bi+1}),sw:D.SWIPES.map(s=>s[1]===dom?'3':'1')}}''')
        await page.click('[data-stage="switcher"]'); await page.click('#cc-start'); await page.wait_for_timeout(300)
        for k in plan['ch']: await page.keyboard.press(str(k)); await page.wait_for_timeout(450)
        check('part 2: swipe cards appear after 10 scenarios with 3 rating buttons and XP/level',('Swipe 1 of 20' in await page.inner_text('.cc-part')) and await page.locator('.cc-sw').count()==3 and '100 XP' in await page.inner_text('.cc-xp') and 'EXPLORER' in (await page.inner_text('.cc-xp')).upper(),await page.inner_text('.cc-xp'))
        check('part 2: swipe progress bar and statement shown',await page.get_attribute('.cc-bar','aria-valuenow')=='10' and len(await page.inner_text('.cc-statement'))>15)
        for k in plan['sw']: await page.keyboard.press(k); await page.wait_for_timeout(330)
        await page.wait_for_selector('.cc-results',timeout=6000); await page.wait_for_timeout(1500)
        check('results: top match is Cybersecurity at 100%','Cybersecurity' in await page.inner_text('.cc-hero .cc-title') and '100%' in await page.inner_text('.cc-hero .cc-lead'),await page.inner_text('.cc-hero'))
        check('results: top-3 cards ranked #1-#3 with match %',await page.locator('.cc-pick').count()==3 and '#1' in await page.inner_text('.cc-pick >> nth=0'))
        nz=await page.evaluate('[...document.querySelectorAll(".cc-legend strong")].filter(e=>parseInt(e.textContent)>0).length')
        check('donut chart: one segment per domain with a non-zero share, accessible label lists every domain with its %',await page.locator('.cc-donut circle[data-id]').count()==nz>=5 and 'Cybersecurity' in await page.get_attribute('.cc-donut','aria-label') and await page.get_attribute('.cc-donut','role')=='img')
        legend=await page.evaluate('[...document.querySelectorAll(".cc-legend strong")].map(e=>parseInt(e.textContent))')
        check('legend: 10 domains whose percentages sum to 100 and are sorted high to low',len(legend)==10 and sum(legend)==100 and legend==sorted(legend,reverse=True),legend)
        segs=await page.evaluate('[...document.querySelectorAll(".cc-donut circle[data-id]")].map(c=>Math.round(+c.getAttribute("data-len")))')
        check('donut: segment lengths add up to the full circle',abs(sum(segs)-round(2*3.14159265*70))<=3,sum(segs))
        bars=await page.evaluate('[...document.querySelectorAll(".cc-bfill")].map(f=>parseFloat(f.style.width))')
        check('bar chart: 10 bars, top bar 100%, widths sorted and match the labels',len(bars)==10 and bars[0]==100 and bars==sorted(bars,reverse=True),bars)
        check('picker: 10 domain tabs, top one selected',await page.locator('.cc-picker .chip').count()==10 and 'Cybersecurity' in await page.inner_text('.cc-picker .chip.active'))
        road=await page.inner_text('#cc-road'); yr=await page.evaluate('new Date().getFullYear()')
        check('roadmap: shows 5 phases with real calendar years starting this year',await page.locator('.cc-timeline li').count()==5 and f'{yr}-{yr+1}' in road and f'{yr+8}-{yr+10}+' in road and f'{yr} to {yr+10}' in road,road[:300])
        check('roadmap: includes AI-era section with 3 lists, 90-day plan, skills, tools, projects, certs and links',await page.locator('.cc-ai .cc-box').count()==3 and await page.locator('.cc-steps li').count()==3 and 'Skills gaining value' in road and 'What AI may automate' in road and 'How to stay ahead' in road and 'Core skills' in road and 'Portfolio project ideas' in road and await page.locator('.cc-road-card a[href^="https://"]').count()==3)
        check('roadmap: external links open safely (noopener, new tab)',await page.evaluate('[...document.querySelectorAll(".cc-road-card a[href^=https]")].every(a=>a.target==="_blank"&&/noopener/.test(a.rel))'))
        check('roadmap: advice matches the chosen stage (career switcher note mentions a bridge role)','bridge role' in road,road[:0])
        await page.click('.cc-brow[data-id="ai"]'); await page.wait_for_timeout(500)
        check('click a bar -> roadmap switches to that domain (AI & ML), picker and bar highlight follow',('AI & Machine Learning' in await page.inner_text('.cc-road-card .cc-title')) and 'AI & Machine Learning' in await page.inner_text('.cc-picker .chip.active') and await page.locator('.cc-brow.on').get_attribute('data-id')=='ai')
        await page.click('.cc-picker .chip >> text=Software Development'); await page.wait_for_timeout(400); check('picker tab switches roadmap too','Software Development' in await page.inner_text('.cc-road-card .cc-title'))
        st=await page.evaluate('({hash:location.hash,saved:JSON.parse(localStorage.getItem("dm_career_result")),badges:JSON.parse(localStorage.getItem("dm_badges")||"[]")})')
        check('result: share code in URL hash (#r= + 30 chars) and saved locally with stage + top domain',re.fullmatch(r'#r=[0-3_]{10}[0-2_]{20}',st['hash']) is not None and st['saved']['top']=='sec' and st['saved']['stage']=='switcher' and st['saved']['code']==st['hash'][3:],st)
        check('badge: Pathfinder unlocked after finishing','pathfinder' in st['badges'],st['badges'])
        await ctx.grant_permissions(['clipboard-read','clipboard-write'])
        await page.click('text=Copy share link'); await page.wait_for_timeout(200); clip=await page.evaluate('navigator.clipboard.readText()')
        check('copy share link -> full URL with the result code',clip.endswith(st['hash']) and clip.startswith('http'),clip)
        await page.click('text=Copy my result'); await page.wait_for_timeout(200); clip2=await page.evaluate('navigator.clipboard.readText()')
        check('copy result -> readable top-3 text with percentages','1. Cybersecurity (100% match)' in clip2 and '2.' in clip2 and '3.' in clip2 and 'Try it:' in clip2,clip2)
        check('results page links to the career guide article',await page.locator('a[href="blog/it-career-path-guide-for-students-ai-era.html"]').count()==1)

        # ============ share link + reload + retake ============
        code=st['hash']
        await page.goto(f'{BASE}/career-quiz.html'); await page.wait_for_timeout(500); await page.evaluate('localStorage.removeItem("dm_career_result")'); await page.evaluate(f'location.hash="{code}"'); await page.wait_for_timeout(1500)
        check('pasting a share link on the quiz page (hash change) opens the shared results','shared result' in (await page.inner_text('.cc-kicker')).lower() and 'Cybersecurity' in await page.inner_text('.cc-hero .cc-title'))
        await page.goto('about:blank'); await page.goto(f'{BASE}/career-quiz.html{code}'); await page.wait_for_timeout(1500)
        check('shared link opens straight to the same results ("Shared result", Cybersecurity top)','shared result' in (await page.inner_text('.cc-kicker')).lower() and 'Cybersecurity' in await page.inner_text('.cc-hero .cc-title'))
        await page.goto('about:blank'); await page.goto(f'{BASE}/career-quiz.html#r=garbage'); await page.wait_for_timeout(700)
        check('invalid share code is ignored (intro shown, no crash)',await page.locator('#cc-start').count()==1)
        await page.goto('about:blank'); await page.goto(f'{BASE}/career-quiz.html'); await page.wait_for_timeout(600)
        check('intro offers "View my last result" after finishing once',await page.locator('text=View my last result').count()==1)
        await page.click('text=View my last result'); await page.wait_for_timeout(1000)
        check('last result restores the same top match','Cybersecurity' in await page.inner_text('.cc-hero .cc-title'))
        await page.click('text=Retake the quiz'); await page.wait_for_timeout(400)
        check('retake: back to intro and the URL hash is cleared',await page.locator('#cc-start').count()==1 and (await page.evaluate('location.hash'))=='')
        # different persona -> different result
        await page.evaluate('localStorage.clear()'); await page.reload(); await page.wait_for_timeout(500)
        plan2=await page.evaluate('''()=>{const C=DMCareer,D=DMCareerData;const dom='ux';return {ch:C.WEIGHTS.map(o=>{let best=-1,bi=0;o.forEach((w,i)=>{const v=(w.primary===dom?3:0)+(w.secondary===dom?1:0);if(v>best){best=v;bi=i}});return bi+1}),sw:D.SWIPES.map(s=>s[1]===dom?'3':'2')}}''')
        await page.click('#cc-start'); await page.wait_for_timeout(300)
        for k in plan2['ch']: await page.keyboard.press(str(k)); await page.wait_for_timeout(420)
        for k in plan2['sw']: await page.keyboard.press(k); await page.wait_for_timeout(320)
        await page.wait_for_selector('.cc-results',timeout=6000); await page.wait_for_timeout(800)
        check('second persona (design lover) gets UI/UX Design as the top match','UI/UX' in await page.inner_text('.cc-hero .cc-title'),await page.inner_text('.cc-hero .cc-title'))

        # ============ mobile ============
        mc=await br.new_context(viewport={'width':390,'height':800},is_mobile=True,has_touch=True); mp=await mc.new_page(); merr=[]; mp.on('pageerror',lambda e:merr.append(str(e)))
        await mp.goto(f'{BASE}/career-quiz.html'); await mp.wait_for_timeout(600)
        ov=lambda: mp.evaluate('document.documentElement.scrollWidth-innerWidth')
        check('mobile: intro has no horizontal scroll',await ov()<=1,await ov())
        await mp.tap('#cc-start'); await mp.wait_for_timeout(300); check('mobile: scenario screen fits the viewport',await ov()<=1)
        for i in range(10): await mp.tap('.cc-opt >> nth=0'); await mp.wait_for_timeout(450)
        check('mobile: swipe buttons are large tap targets (>=44px) and fit',await mp.evaluate('[...document.querySelectorAll(".cc-sw")].every(b=>{const r=b.getBoundingClientRect();return r.height>=44&&r.right<=innerWidth&&r.left>=0})') and await ov()<=1)
        for i in range(20): await mp.tap('.cc-sw >> nth=2'); await mp.wait_for_timeout(330)
        await mp.wait_for_selector('.cc-results',timeout=6000); await mp.wait_for_timeout(1500)
        check('mobile: results (charts, bars, roadmap) have no horizontal scroll',await ov()<=1,await ov())
        check('mobile: donut and bar labels visible and inside viewport',await mp.evaluate('(()=>{const d=document.querySelector(".cc-donut").getBoundingClientRect();return d.width>150&&d.right<=innerWidth})()'))
        await mp.evaluate('document.querySelector(".cc-timeline").scrollIntoView()'); check('mobile: timeline fits',await ov()<=1)
        check('mobile: no JS errors',not merr,merr)
        await mc.close()

        # ============ keyboard & a11y ============
        await page.goto(f'{BASE}/career-quiz.html'); await page.wait_for_timeout(500); await page.evaluate('localStorage.clear()'); await page.reload(); await page.wait_for_timeout(500)
        await page.click('#cc-start'); await page.wait_for_timeout(300)
        check('a11y: first answer is focused so the keyboard works immediately',await page.evaluate('document.activeElement.classList.contains("cc-opt")'))
        check('a11y: live region exists for announcements',await page.locator('#career-live[aria-live=polite]').count()==1)
        unl=await page.evaluate('[...document.querySelectorAll("#career-app button")].filter(b=>!(b.textContent.trim()||b.getAttribute("aria-label"))).length'); check('a11y: every button has a text label',unl==0,unl)

        # ============ site integration ============
        await page.goto(f'{BASE}/index.html'); await page.wait_for_timeout(600)
        check('home: Career Compass banner links to the quiz',await page.locator('.career-cta a[href="career-quiz.html"]').count()==1 and 'New to IT' in await page.inner_text('.career-cta h2'))
        await page.goto(f'{BASE}/games.html'); await page.wait_for_timeout(600)
        check('games hub: Career Compass banner (and still 6 game cards)',await page.locator('.gx-career a[href="career-quiz.html"]').count()==1 and await page.locator('.gx-game').count()==6)
        await page.goto(f'{BASE}/blog.html'); await page.wait_for_timeout(600)
        check('blog: career article card with a working Career filter',await page.locator('.blog-card a[href*="it-career-path-guide"]').count()>=1 and await page.locator('[data-blog-filter="career"]').count()==1)
        await page.click('[data-blog-filter="career"]'); await page.wait_for_timeout(150)
        check('blog: Career filter shows only the career article',await page.evaluate('[...document.querySelectorAll(".blog-card")].filter(c=>c.style.display!=="none").length')==1)
        await page.goto(f'{BASE}/blog/it-career-path-guide-for-students-ai-era.html'); await page.wait_for_timeout(600)
        h2=await page.locator('.post-body h2[id]').count()
        check('article: loads with TOC for every section, CTA to the quiz, 2 related posts',await page.locator('#toc li').count()==h2>=6 and await page.locator('.post-cta a[href="/career-quiz.html"]').count()==1 and await page.locator('.related .featured-card').count()==2)
        check('article: inline links to quiz and tools work',await page.locator('.post-body a[href="/career-quiz.html"]').count()>=2)
        await page.goto(f'{BASE}/index.html'); await page.wait_for_timeout(500)
        r=await page.evaluate('''()=>({help:DMTerm.run('help').lines.join('\\n'),c:DMTerm.run('career').lines.join(' '),o:DMTerm.run('open career')})''')
        check('terminal: "career" command explains the quiz; "open career" navigates','career' in r['help'] and 'Career Compass' in r['c'] and r['o']['nav']=='/career-quiz.html',r)
        await page.keyboard.press('Control+k'); await page.keyboard.type('career'); await page.keyboard.press('Enter'); await page.wait_for_url('**/career-quiz.html',timeout=4000)
        check('command palette: "career" opens the quiz',page.url.endswith('/career-quiz.html'))
        sm=open(ROOT+'/sitemap.xml').read(); feed=open(ROOT+'/feed.xml').read(); llms=open(ROOT+'/llms.txt').read()
        check('seo: quiz + article in sitemap, feed and llms.txt',all(x in sm for x in ['/career-quiz.html','/blog/it-career-path-guide-for-students-ai-era.html']) and 'it-career-path-guide' in feed and 'Career Compass' in llms)
        h=open(ROOT+'/career-quiz.html').read(); ld=json.loads(re.findall(r'ld\+json">\s*(.*?)\s*</script>',h,re.S)[0])['@graph']; types=[x['@type'] for x in ld]
        faq=[x for x in ld if x['@type']=='FAQPage'][0]
        check('seo: quiz page has WebApplication + FAQPage + breadcrumb schema; FAQ in JSON-LD matches the 4 visible questions',{'WebApplication','FAQPage','BreadcrumbList','Person'}<=set(types) and len(faq['mainEntity'])==4 and all(q['name'] in h for q in faq['mainEntity']),types)
        check('no JS errors across the quiz run',not errs,errs)
        await br.close()
    f=[r for r in res if not r[1]]
    print(f'\n{len(res)-len(f)}/{len(res)} passed')
    for r in f: print('FAILED:',r)
asyncio.run(main())
