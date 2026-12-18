const http=require("node:http"),fs=require("node:fs"),path=require("node:path"),{spawn}=require("node:child_process"),assert=require("node:assert/strict");
let attempt=null,rankedDone=false,hintUsed=false,board=[];
const day="2026-12-18",prompts=Array.from({length:7},(_,i)=>"QA prompt "+(i+1));
function reply(res,status,obj){res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"});res.end(JSON.stringify(obj));}
function publicAttempt(){return {attemptId:attempt.id,token:attempt.token,date:day,alias:attempt.alias,ranked:attempt.ranked,status:attempt.status,round:Math.min(7,attempt.index+1),roundCount:7,score:attempt.score,depth:attempt.depth,correct:attempt.correct,deadlineAt:attempt.status==="complete"?0:attempt.deadlineAt,serverNow:Date.now(),currentPrompt:attempt.status==="complete"?"":prompts[attempt.index],results:attempt.results,hintUsed,elapsedMs:Date.now()-attempt.startedAt};}
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,"http://127.0.0.1");
 if(req.method==="GET"&&u.pathname==="/"){res.writeHead(200,{"content-type":"text/html"});return res.end(fs.readFileSync(path.join(process.cwd(),"index.html")));}
 if(req.method!=="POST")return reply(res,404,{error:"not found"});
 let raw="";for await(const c of req)raw+=c;let b={};try{b=JSON.parse(raw)}catch{}
 if(u.pathname==="/api/validate"){const typo=b.answer.toLowerCase()==="otterr";return reply(res,200,{valid:!!b.answer.trim()&&!typo,canonical_answer:b.answer,rarity:52,reason:typo?"Possible spelling mistake.":"Accepted by browser smoke test.",correction:typo?"Otter":"",correction_confidence:typo?0.99:0});}
 if(u.pathname==="/api/daily"){
  if(b.action==="info")return reply(res,200,{date:day,timeZone:"Asia/Shanghai",promptCount:7,secondsPerPrompt:25,rankedStarted:!!attempt,rankedComplete:rankedDone,alias:attempt?.alias||"",profile:{streak:2,totalPoints:120,bestScore:120,dives:2}});
  if(b.action==="leaderboard")return reply(res,200,{date:day,totalEntries:board.length,entries:board,yourRank:board.length?1:null,yourEntry:board[0]||null});
  if(b.action==="start"){let resumed=false;if(attempt&&attempt.status==="playing")resumed=true;else attempt={id:"test-attempt",token:"test-token",alias:"Bright Manta 42",ranked:!rankedDone,status:"playing",index:0,score:0,depth:0,correct:0,startedAt:Date.now(),deadlineAt:Date.now()+25000,results:[]};return reply(res,200,{attempt:publicAttempt(),resumed});}
  if(!attempt||b.attemptId!==attempt.id||b.token!==attempt.token)return reply(res,401,{error:"expired"});
  if(b.action==="hint"){if(hintUsed)return reply(res,409,{error:"already used"});hintUsed=true;return reply(res,200,{hints:["Common example","Unusual example","Very obscure example"],hintUsed:true,message:"No points penalty"});}
  if(b.action==="submit"){if(Number(b.round)!==attempt.index+1)return reply(res,200,{duplicate:true,attempt:publicAttempt()});if(b.answer.toLowerCase()==="nope")return reply(res,200,{verdict:{valid:false,reason:"Try another answer.",correction:"",correction_confidence:0},attempt:publicAttempt()});if(b.answer.toLowerCase()==="daily corect")return reply(res,200,{verdict:{valid:false,reason:"Possible typo.",correction:"daily correct",correction_confidence:0.99},attempt:publicAttempt()});attempt.results.push({prompt:prompts[attempt.index],answer:b.answer,valid:true,rarity:70,tier:"Deep Cut",points:85,reason:"Accepted"});attempt.score+=85;attempt.depth+=850;attempt.correct++;attempt.index++;if(attempt.index===7){attempt.status="complete";rankedDone=attempt.ranked;if(attempt.ranked)board=[{rank:1,alias:attempt.alias,score:attempt.score,depth:attempt.depth,correct:attempt.correct,elapsedMs:Date.now()-attempt.startedAt}];}else attempt.deadlineAt=Date.now()+25000;return reply(res,200,{verdict:{valid:true,rarity:70,canonical_answer:b.answer},attempt:publicAttempt()});}
  return reply(res,400,{error:"unknown action"});
 }
 if(u.pathname==="/api/rooms")return reply(res,503,{error:"Rooms disabled in smoke tests."});
 return reply(res,404,{error:"not found"});
});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 await new Promise((resolve,reject)=>server.listen(4173,"127.0.0.1",resolve).once("error",reject));
 const chrome=spawn("/usr/bin/chromium",["--headless=new","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--remote-debugging-port=9222","--user-data-dir=/tmp/dd-smoke-"+process.pid,"about:blank"],{stdio:"ignore"});
 try{
  let target=null;
  for(let i=0;i<60&&!target;i++){try{target=await fetch("http://127.0.0.1:9222/json/new?http://127.0.0.1:4173/",{method:"PUT"}).then(r=>r.json());}catch{await sleep(250);}}
  assert.ok(target,"Chromium started");
  let nextId=0;const pending=new Map(),runtimeErrors=[];const ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.addEventListener("open",resolve,{once:true});ws.addEventListener("error",reject,{once:true});});
  ws.addEventListener("message",ev=>{const m=JSON.parse(ev.data);if(m.method==="Runtime.exceptionThrown")runtimeErrors.push(m.params.exceptionDetails?.text||"runtime exception");if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);}});
  const send=(method,params={})=>new Promise((resolve,reject)=>{let id=++nextId;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text||"Browser JS error");return r.result?.value;};
  const wait=async expression=>{const end=Date.now()+9000;while(Date.now()<end){if(await evaluate(expression))return;await sleep(100);}throw new Error("Timeout: "+expression);};
  const click=sel=>evaluate("document.querySelector("+JSON.stringify(sel)+").click()");
  const set=(sel,val)=>evaluate("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");e.value="+JSON.stringify(val)+";e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
  await send("Runtime.enable");await send("Page.enable");await send("Page.navigate",{url:"http://127.0.0.1:4173/"});
  await wait("document.readyState==='complete'");
  assert.ok((await evaluate("document.getElementById('difficultyHelp').textContent")).includes("Around an average player"),"Medium should target an ordinary player");
  await set("#difficulty","easy");assert.ok((await evaluate("document.getElementById('difficultyHelp').textContent")).includes("Below an average player"),"Easy should be below average");
  await set("#difficulty","hard");assert.ok((await evaluate("document.getElementById('difficultyHelp').textContent")).includes("A little above average"),"Hard should be only a little above average");
  await set("#difficulty","medium");
  await wait("document.getElementById('dailyDate').textContent.startsWith('"+day+"')");
  await click("#dailyStart");await wait("!document.getElementById('dailyGamePanel').classList.contains('hidden')");
  await click("#dailyHint");await wait("!document.getElementById('dailyHintOutput').hidden");
  const hints=await evaluate("document.getElementById('dailyHintOutput').innerText");
  assert.ok(hints.includes("STARTER")&&hints.includes("LESS OBVIOUS")&&hints.includes("DEEP CUT"),"Daily hint should label the examples by familiarity");
  await set("#dailyAnswer","nope");await click("#dailySubmit");await wait("document.getElementById('dailyStatus').textContent.includes('Not accepted')");
  await set("#dailyAnswer","daily corect");await click("#dailySubmit");
  await wait("!document.getElementById('spellModal').classList.contains('hidden')");
  assert.equal(await evaluate("document.getElementById('spellSuggestion').textContent"),"daily correct");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  await wait("document.getElementById('spellModal').classList.contains('hidden')");
  assert.equal(await evaluate("document.getElementById('dailyAnswer').value"),"daily corect");
  await click("#dailySubmit");await wait("!document.getElementById('spellModal').classList.contains('hidden')");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
  await wait("document.getElementById('dailyRoundLabel').textContent==='PROMPT 2 OF 7'");
  for(let i=2;i<=7;i++){await set("#dailyAnswer","daily answer "+i);await click("#dailySubmit");if(i<7)await wait("document.getElementById('dailyRoundLabel').textContent==='PROMPT "+(i+1)+" OF 7'");else await wait("!document.getElementById('dailyResultPanel').classList.contains('hidden')");}
  assert.equal(await evaluate("document.getElementById('dailyFinalScore').textContent"),"595 / 700");
  await wait("document.getElementById('dailyFinalRank').textContent.includes('#1')");
  await click("#dailyBackHome");await wait("!document.getElementById('modePanel').classList.contains('hidden')");

  await click(".mode[data-mode='classic']");await set("#matchRounds","1");await set("#playStyle","bot");await set("#difficulty","easy");
  await evaluate("window.__oldRandom=Math.random;Math.random=()=>0.1");
  await click("#start");await wait("!document.getElementById('trivia').classList.contains('hidden')");
  await set("#answer","Otterr");await click("#submit");await wait("!document.getElementById('spellModal').classList.contains('hidden')");
  assert.equal(await evaluate("document.getElementById('spellSuggestion').textContent"),"Otter");
  await click("#keepSpelling");await wait("document.getElementById('status').textContent.includes('Not accepted')");
  await set("#answer","Otterr");await click("#submit");await wait("!document.getElementById('spellModal').classList.contains('hidden')");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
  await wait("!document.getElementById('reveal').classList.contains('hidden')");
  assert.ok((await evaluate("document.getElementById('results').innerText")).includes("No verified answer"));
  await evaluate("Math.random=window.__oldRandom");
  await click("#next");await wait("!document.getElementById('board').classList.contains('hidden')");await click("#reset");await wait("!document.getElementById('setup').classList.contains('hidden')");

  const games=["bubble","tug","golf","reaction","memory","pong"];
  for(const mini of games){
    await click(".mode[data-mode='showdown']");await set("#matchRounds","1");await set("#playStyle","solo");
    await click("[data-mini='"+mini+"']");await click("#start");
    await wait("!document.getElementById('trivia').classList.contains('hidden')");
    await set("#answer","Otter");await click("#submit");await wait("!document.getElementById('miniPanel').classList.contains('hidden')");
    await click("#miniAction");
    if(mini==="bubble"){
      await evaluate("(()=>{const c=document.getElementById('canvas'),r=c.getBoundingClientRect();for(const [x,y] of [[112,143],[246,143],[380,143],[514,143],[648,143],[112,275],[246,275],[380,275],[514,275],[648,275]])c.dispatchEvent(new MouseEvent('click',{clientX:r.left+x*r.width/760,clientY:r.top+y*r.height/420,bubbles:true}));return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'");
    }else if(mini==="tug"){
      await evaluate("(async()=>{for(let i=0;i<55;i++){document.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',bubbles:true}));await new Promise(r=>setTimeout(r,225));if(document.getElementById('miniAction').textContent==='Show results')break;}return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'");
    }else if(mini==="golf"){
      for(let shot=0;shot<3;shot++){
        await evaluate("(()=>{const c=document.getElementById('canvas');c.setPointerCapture=()=>{};const r=c.getBoundingClientRect(),b=window.gball||{x:88,y:210},x=r.left+Math.max(8,b.x-65)*r.width/760,y=r.top+b.y*r.height/420;const init={clientX:x,clientY:y,pointerId:1,bubbles:true};c.dispatchEvent(new PointerEvent('pointerdown',init));c.dispatchEvent(new PointerEvent('pointerup',init));return true})()");
        await sleep(1600);
        if(await evaluate("document.getElementById('miniAction').textContent==='Show results'"))break;
      }
      await wait("document.getElementById('miniAction').textContent==='Show results'");
    }else if(mini==="pong"){
      await evaluate("(async()=>{const c=document.getElementById('canvas');c.setPointerCapture=()=>{};const r=c.getBoundingClientRect();for(let i=0;i<6;i++){const a={clientX:r.left+380*r.width/760,clientY:r.top+356*r.height/420,pointerId:1,bubbles:true};const b={clientX:r.left+380*r.width/760,clientY:r.top+240*r.height/420,pointerId:1,bubbles:true};c.dispatchEvent(new PointerEvent('pointerdown',a));c.dispatchEvent(new PointerEvent('pointerup',b));await new Promise(r=>setTimeout(r,720));if(document.getElementById('miniAction').textContent==='Show results')break;}return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'",7000);
    }else if(mini==="reaction"){
      await wait("document.getElementById('miniStatus').textContent.includes('GO!')",5500);
      await evaluate("(()=>{const c=document.getElementById('canvas'),r=c.getBoundingClientRect();c.dispatchEvent(new MouseEvent('click',{clientX:r.left+r.width/2,clientY:r.top+r.height/2,bubbles:true}));return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'");
    }else{
      await wait("document.getElementById('miniStatus').textContent.includes('repeat the six squares')",5500);
      await evaluate("(async()=>{const c=document.getElementById('canvas'),r=c.getBoundingClientRect(),x=r.left+256*r.width/760,y=r.top+150*r.height/420;for(let i=0;i<9;i++){c.dispatchEvent(new MouseEvent('click',{clientX:x,clientY:y,bubbles:true}));if(document.getElementById('miniAction').textContent==='Show results')break;await new Promise(r=>setTimeout(r,100));}return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'");
    }
    await click("#miniAction");await wait("!document.getElementById('reveal').classList.contains('hidden')");
    const results=await evaluate("document.getElementById('results').innerText");
    const label={bubble:"Bubble Pop",tug:"Tug of War",golf:"Pool Minigolf",reaction:"Reaction Rush",memory:"Memory Grid",pong:"Cup Pong"}[mini];
    assert.ok(results.includes(label),mini+" result label missing");
    console.log("PASS browser mini-game: "+label);
    await click("#next");
    await click("#reset");await wait("!document.getElementById('setup').classList.contains('hidden')");
  }
  // Bot-mode coverage: opponents must make meaningful game-specific plays and report real scores.
  const botCases=["bubble","tug","golf","reaction","memory","pong"];
  for(const mini of botCases){
    await click(".mode[data-mode='showdown']");await set("#matchRounds","1");await set("#playStyle","bot");await set("#difficulty","medium");
    await click("[data-mini='"+mini+"']");
    if(mini==="memory")await evaluate("window.__savedMemoryRandom=Math.random;Math.random=()=>0.1");
    await click("#start");
    await wait("!document.getElementById('trivia').classList.contains('hidden')");
    await set("#answer","Otter");await click("#submit");await wait("!document.getElementById('miniPanel').classList.contains('hidden')");
    await click("#miniAction");
    if(mini==="bubble"){
      await wait("Number(document.getElementById('opponentHud').textContent.replace(/[^0-9]/g,''))>0",2500);
      await evaluate("(async()=>{const c=document.getElementById('canvas'),r=c.getBoundingClientRect(),pts=[[112,143],[246,143],[380,143],[514,143],[648,143],[112,275],[246,275],[380,275],[514,275],[648,275]];for(let pass=0;pass<3;pass++){for(const [x,y] of pts){c.dispatchEvent(new MouseEvent('click',{clientX:r.left+x*r.width/760,clientY:r.top+y*r.height/420,bubbles:true}));await new Promise(r=>setTimeout(r,45));if(document.getElementById('miniAction').textContent==='Show results')return true;}}return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'",9000);
      const scoreLine=await evaluate("document.getElementById('miniStatus').textContent");
      assert.ok(scoreLine.includes('Bot ' ) || scoreLine.includes('BOT ' ),"Bubble bot's result must be reported");
    }else if(mini==="tug"){
      await wait("document.getElementById('opponentHud').textContent.includes('%')",1000);
      const before=await evaluate("document.getElementById('opponentHud').textContent");
      await sleep(850);
      const after=await evaluate("document.getElementById('opponentHud').textContent");
      assert.notEqual(after,before,"Tug bot must actively move the rope");
      await evaluate("(async()=>{for(let i=0;i<55;i++){document.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',bubbles:true}));await new Promise(r=>setTimeout(r,225));if(document.getElementById('miniAction').textContent==='Show results')break;}return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'",15000);
    }else if(mini==="golf"){
      const botStrokes=await evaluate("document.getElementById('opponentHud').textContent");
      assert.ok(botStrokes.includes('STROKES'),"Golf bot must calculate an actual round");
      for(let shot=0;shot<3;shot++){
        await evaluate("(()=>{const c=document.getElementById('canvas');c.setPointerCapture=()=>{};const r=c.getBoundingClientRect(),b={x:88,y:210};const x=r.left+Math.max(8,b.x-65)*r.width/760,y=r.top+b.y*r.height/420;c.dispatchEvent(new PointerEvent('pointerdown',{clientX:x,clientY:y,pointerId:1,bubbles:true}));c.dispatchEvent(new PointerEvent('pointerup',{clientX:x,clientY:y,pointerId:1,bubbles:true}));return true})()");
        await sleep(1600);if(await evaluate("document.getElementById('miniAction').textContent==='Show results'"))break;
      }
      await wait("document.getElementById('miniAction').textContent==='Show results'",7000);
    }else if(mini==="pong"){
      for(let shot=0;shot<6;shot++){
        await evaluate("(()=>{const c=document.getElementById('canvas');c.setPointerCapture=()=>{};const r=c.getBoundingClientRect(),a={clientX:r.left+380*r.width/760,clientY:r.top+356*r.height/420,pointerId:1,bubbles:true},b={clientX:r.left+380*r.width/760,clientY:r.top+240*r.height/420,pointerId:1,bubbles:true};c.dispatchEvent(new PointerEvent('pointerdown',a));c.dispatchEvent(new PointerEvent('pointerup',b));return true})()");
        if(await evaluate("document.getElementById('miniAction').textContent==='Show results'"))break;
        await wait("document.getElementById('progressHud').textContent.includes('BOT TURN')",3500);
        await wait("document.getElementById('progressHud').textContent.includes('YOUR TURN')||document.getElementById('miniAction').textContent==='Show results'",3500);
      }
      await wait("document.getElementById('miniAction').textContent==='Show results'",12000);
    }else if(mini==="reaction"){
      const state=await evaluate("JSON.stringify({target:document.getElementById('opponentHud').textContent,action:document.getElementById('miniAction').textContent,status:document.getElementById('miniStatus').textContent,player:document.getElementById('playerHud').textContent,progress:document.getElementById('progressHud').textContent})"); const target=JSON.parse(state).target;
      assert.ok(Number(target.replace(/[^0-9]/g,''))>0,"Reaction bot target state: "+state);
      await wait("document.getElementById('miniStatus').textContent.includes('GO!')",5500);
      await evaluate("(()=>{const c=document.getElementById('canvas'),r=c.getBoundingClientRect();c.dispatchEvent(new MouseEvent('click',{clientX:r.left+r.width/2,clientY:r.top+r.height/2,bubbles:true}));return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'");
    }else{
      await wait("document.getElementById('miniStatus').textContent.includes('Both players are repeating')",5500);
      await wait("document.getElementById('opponentHud').textContent.includes('PTS')",7000);
      const target=await evaluate("document.getElementById('opponentHud').textContent");
      assert.equal(target,"BOT 950 PTS","Memory bot should actually recall all six steps in the deterministic test");
      await evaluate("(()=>{const c=document.getElementById('canvas'),r=c.getBoundingClientRect(),x=r.left+476*r.width/760,y=r.top+370*r.height/420;for(let i=0;i<2;i++)c.dispatchEvent(new MouseEvent('click',{clientX:x,clientY:y,bubbles:true}));return true})()");
      await wait("document.getElementById('miniAction').textContent==='Show results'",2500);
      await evaluate("Math.random=window.__savedMemoryRandom");
    }
    await click("#miniAction");await wait("!document.getElementById('reveal').classList.contains('hidden')");
    const results=await evaluate("document.getElementById('results').innerText");
    assert.ok(results.includes("Bot:"),mini+" must include a bot result");
    console.log("PASS bot mini-game: "+mini);
    await click("#next");await click("#reset");await wait("!document.getElementById('setup').classList.contains('hidden')");
  }

  // Mobile touch layout: the canvas and primary control must fit an iPhone-sized viewport.
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await click(".mode[data-mode='showdown']");await set("#matchRounds","1");await set("#playStyle","bot");
  await click("[data-mini='pong']");await click("#start");await wait("!document.getElementById('trivia').classList.contains('hidden')");
  await set("#answer","Otter");await click("#submit");await wait("!document.getElementById('miniPanel').classList.contains('hidden')");
  await click("#miniAction");await wait("document.getElementById('miniAction').textContent==='Flick to shoot'");
  const mobile=await evaluate("JSON.stringify({viewport:innerWidth,scroll:document.documentElement.scrollWidth,canvas:document.getElementById('canvas').getBoundingClientRect().width,action:document.getElementById('miniAction').getBoundingClientRect().height,touch:getComputedStyle(document.getElementById('canvas')).touchAction})");
  const mobileLayout=JSON.parse(mobile);
  assert.ok(mobileLayout.scroll<=mobileLayout.viewport+1,"Mini-game must not create horizontal page scrolling on mobile: "+mobile);
  assert.ok(mobileLayout.canvas>=280&&mobileLayout.canvas<=mobileLayout.viewport,"Canvas must fit the mobile viewport: "+mobile);
  assert.ok(mobileLayout.action>=50&&mobileLayout.touch==='none',"Touch controls must be large and gesture-safe: "+mobile);
  assert.equal(await evaluate("document.getElementById('miniTitle').textContent"),"Cup Pong");
  await evaluate("(()=>{const c=document.getElementById('canvas');c.setPointerCapture=()=>{};const r=c.getBoundingClientRect(),a={clientX:r.left+380*r.width/760,clientY:r.top+356*r.height/420,pointerId:1,bubbles:true},b={clientX:r.left+380*r.width/760,clientY:r.top+240*r.height/420,pointerId:1,bubbles:true};c.dispatchEvent(new PointerEvent('pointerdown',a));c.dispatchEvent(new PointerEvent('pointerup',b));return true})()");
  await wait("document.getElementById('playerHud').textContent.startsWith('1 / 6 CUPS')",2500);
  console.log("PASS mobile Cup Pong: responsive board, no horizontal overflow, touch-safe flick control and large action button.");

  assert.deepEqual(runtimeErrors,[],"No uncaught browser JavaScript exceptions");
  console.log("PASS browser smoke: Daily 7-round flow, spelling popup, all six mini-games in solo and bot modes, no uncaught browser exceptions.");
  ws.close();
 }finally{chrome.kill("SIGTERM");server.close();}
})().catch(e=>{console.error(e);process.exit(1);});
