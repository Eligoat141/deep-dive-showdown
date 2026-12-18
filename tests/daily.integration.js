const assert = require("node:assert/strict");
const crypto = require("node:crypto");
process.env.DEEPDIVE_REDIS_REST_URL = "https://mock.upstash.io";
process.env.DEEPDIVE_REDIS_REST_TOKEN = "test-token";
process.env.OPENAI_API_KEY = "test-key";

const values = new Map();
const hashes = new Map();
let now = Date.parse("2026-12-18T17:00:00Z");
Date.now = () => now;

function jsonResponse(result) {
  return { ok: true, status: 200, json: async () => [{ result }] };
}
global.fetch = async (url, options = {}) => {
  if (String(url).includes("/pipeline")) {
    const [command] = JSON.parse(options.body);
    const op = command[0];
    if (op === "GET") return jsonResponse(values.get(command[1]) ?? null);
    if (op === "SET") {
      const key = command[1], value = command[2];
      if (command.includes("NX") && values.has(key)) return jsonResponse(null);
      values.set(key, value);
      return jsonResponse("OK");
    }
    if (op === "HGETALL") {
      const map = hashes.get(command[1]) || new Map();
      return jsonResponse(Array.from(map.entries()).flat());
    }
    if (op === "EXPIRE") return jsonResponse(1);
    if (op === "EVAL") {
      const script = command[1];
      const keyCount = Number(command[2]);
      const keys = command.slice(3, 3 + keyCount);
      const args = command.slice(3 + keyCount);
      if (script.includes("rankedAttemptId=ARGV[1]")) {
        const existing = values.get(keys[0]);
        if (existing) {
          const meta = JSON.parse(existing);
          return jsonResponse(JSON.stringify({ existing: meta.rankedAttemptId, alias: meta.alias }));
        }
        values.set(keys[0], JSON.stringify({ rankedAttemptId: args[0], alias: args[1], rankedComplete: false }));
        values.set(keys[1], args[2]);
        return jsonResponse(JSON.stringify({ created: true }));
      }
      if (script.includes('local updated = cjson.decode(ARGV[5])')) {
        const currentRaw = values.get(keys[0]);
        if (!currentRaw) return jsonResponse(JSON.stringify({ error: "MISSING" }));
        const current = JSON.parse(currentRaw);
        if (current.token !== args[0] || current.guestId !== args[1]) return jsonResponse(JSON.stringify({ error: "OWNER" }));
        if (current.status !== "playing") return jsonResponse(JSON.stringify({ error: "DONE" }));
        if (current.roundIndex !== Number(args[2])) return jsonResponse(JSON.stringify({ error: "ROUND" }));
        if (current.deadlineAt < Number(args[3]) && args[6] !== "1") return jsonResponse(JSON.stringify({ error: "TIME" }));
        const updated = JSON.parse(args[4]);
        values.set(keys[0], JSON.stringify(updated));
        if (updated.status === "complete" && updated.ranked === true) {
          const board = hashes.get(keys[1]) || new Map();
          board.set(updated.guestId, JSON.stringify({
            alias: updated.alias, score: updated.score, depth: updated.depth,
            correct: updated.correct, elapsedMs: updated.elapsedMs, completedAt: updated.completedAt
          }));
          hashes.set(keys[1], board);
          const meta = JSON.parse(values.get(keys[3]) || "{}");
          meta.rankedComplete = true;
          values.set(keys[3], JSON.stringify(meta));
          const profile = JSON.parse(values.get(keys[2]) || JSON.stringify({streak:0,totalPoints:0,dives:0,bestScore:0,lastDay:""}));
          if (profile.lastDay !== updated.date) {
            profile.streak = profile.lastDay === args[5] ? profile.streak + 1 : 1;
            profile.totalPoints += updated.score;
            profile.dives += 1;
            profile.bestScore = Math.max(profile.bestScore, updated.score);
            profile.lastDay = updated.date;
            values.set(keys[2], JSON.stringify(profile));
          }
        }
        return jsonResponse(JSON.stringify({ attempt: updated }));
      }
      throw new Error("Unrecognized Redis EVAL script: " + script.slice(0, 80));
    }
    throw new Error("Unrecognized Redis command: " + op);
  }
  if (String(url).includes("api.openai.com")) {
    const payload = JSON.parse(options.body);
    const submitted = JSON.parse(payload.messages[1].content).submitted_answer;
    const typo = submitted.toLowerCase() === "mispelled";
    const valid = submitted.toLowerCase() !== "nope" && !typo;
    const rarity = submitted.toLowerCase().includes("superrare") ? 97 : 78;
    const content = JSON.stringify({
      valid, canonical_answer: submitted.trim(), rarity: valid ? rarity : 0,
      rarity_band: !valid ? "invalid" : rarity >= 94 ? "exceptional" : rarity >= 85 ? "obscure" : rarity >= 66 ? "niche" : rarity >= 46 ? "uncommon" : rarity >= 26 ? "familiar" : rarity >= 11 ? "common" : "obvious",
      reason: valid ? "Valid test answer." : "Does not fit this test prompt.",
      correction_suggestion: typo ? "misspelled answer" : "",
      correction_confidence: typo ? 0.99 : 0
    });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
  }
  throw new Error("Unexpected fetch URL " + url);
};

const handler = require("../api/daily");
function makeRes() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(k,v){this.headers[k]=v;},
    status(n){this.statusCode=n;return this;},
    json(data){this.body=data;return this;},
    end(data){this.body=JSON.parse(data);return this;}
  };
}
function guestCookie(id) {
  const signature = crypto.createHmac("sha256", process.env.DEEPDIVE_REDIS_REST_TOKEN)
    .update("deepdive-daily-guest:" + id).digest("hex");
  return "dd_daily_guest=" + id + "." + signature;
}
async function request(body, headers = {}) {
  const cookie = headers.cookie || (body.guestId ? guestCookie(body.guestId) : "");
  const req = { method:"POST", body, headers: { ...headers, ...(cookie ? { cookie } : {}) } };
  const res = makeRes();
  await handler(req,res);
  if (res.statusCode >= 400) throw new Error("HTTP " + res.statusCode + ": " + JSON.stringify(res.body));
  return res.body;
}
async function main() {
  const guest = "a".repeat(32);
  const info = await request({ action:"info", guestId:guest });
  const realBrowser = "e".repeat(32), spoofedBody = "f".repeat(32);
  const signedInfo = await request({ action:"info", guestId:spoofedBody }, { cookie: guestCookie(realBrowser) });
  assert.equal(signedInfo.alias,"");
  const signedStart = await request({ action:"start", guestId:spoofedBody }, { cookie: guestCookie(realBrowser) });
  assert.equal(signedStart.attempt.alias,signedInfo.alias || signedStart.attempt.alias);
  assert.ok(signedStart.attempt.attemptId);
  assert.equal(handler._test.readGuestCookie({headers:{cookie:guestCookie(realBrowser)}}),realBrowser);
  assert.equal(info.promptCount,7);
  assert.equal(info.secondsPerPrompt,25);
  assert.equal(info.timeZone,"Asia/Shanghai");
  const start = await request({ action:"start", guestId:guest });
  assert.equal(start.attempt.ranked,true);
  assert.equal(start.attempt.roundCount,7);
  assert.equal(start.attempt.round,1);
  const promptSet = start.attempt.currentPrompt;
  assert.ok(promptSet);
  const sameDayGuest = "c".repeat(32);
  const sameDayStart = await request({ action:"start", guestId:sameDayGuest });
  assert.equal(sameDayStart.attempt.currentPrompt, promptSet);
  const resumed = await request({ action:"start", guestId:guest });
  assert.equal(resumed.attempt.attemptId,start.attempt.attemptId);
  assert.equal(resumed.resumed,true);

  const hint = await request({ action:"hint", guestId:guest, attemptId:start.attempt.attemptId, token:start.attempt.token });
  assert.equal(hint.hints.length,3);
  assert.deepEqual(hint.hintDetails.map(item=>item.level),["STARTER","LESS OBVIOUS","DEEP CUT"]);
  assert.equal(hint.message,"These are examples, not the full answer list. Any correct answer still counts.");
  const attemptAfterHint = await request({ action:"get", guestId:guest, attemptId:start.attempt.attemptId, token:start.attempt.token });
  assert.equal(attemptAfterHint.attempt.hintUsed,true);
  const secondHintRes = makeRes();
  await handler({method:"POST",body:{action:"hint",guestId:guest,attemptId:start.attempt.attemptId,token:start.attempt.token},headers:{cookie:guestCookie(guest)}},secondHintRes);
  assert.equal(secondHintRes.statusCode,409);

  const rejected = await request({ action:"submit", guestId:guest, attemptId:start.attempt.attemptId, token:start.attempt.token, round:1, answer:"nope" });
  assert.equal(rejected.verdict.valid,false);
  assert.equal(rejected.attempt.round,1);
  assert.equal(rejected.attempt.score,0);

  const typo = await request({
    action:"submit",guestId:guest,attemptId:start.attempt.attemptId,
    token:start.attempt.token,round:1,answer:"mispelled"
  });
  assert.equal(typo.verdict.valid,false);
  assert.equal(typo.verdict.correction,"misspelled answer");
  assert.equal(typo.verdict.correction_confidence,0.99);
  assert.equal(typo.attempt.round,1);
  assert.equal(typo.attempt.score,0);

  const corrected = await request({
    action:"submit",guestId:guest,attemptId:start.attempt.attemptId,
    token:start.attempt.token,round:1,answer:typo.verdict.correction
  });
  assert.equal(corrected.verdict.valid,true);
  assert.equal(corrected.attempt.round,2);
  let state = corrected.attempt;
  for(let round=2;round<=7;round++){
    now += 1000;
    const answer = round===3 ? "superrare answer" : "answer "+round;
    const result = await request({action:"submit",guestId:guest,attemptId:state.attemptId,token:state.token,round,answer});
    assert.equal(result.verdict.valid,true);
    state = result.attempt;
    assert.equal(state.results.length,round);
    assert.equal(state.correct,round);
  }
  assert.equal(state.status,"complete");
  assert.equal(state.results.length,7);
  assert.equal(state.score,610);
  assert.equal(state.depth,state.score*10);

  const duplicate = await request({action:"submit",guestId:guest,attemptId:state.attemptId,token:state.token,round:7,answer:"replayed answer"});
  assert.equal(duplicate.duplicate,true);
  assert.equal(duplicate.attempt.score,state.score);

  const completedInfo = await request({action:"info",guestId:guest});
  assert.equal(completedInfo.rankedStarted,true);
  assert.equal(completedInfo.rankedComplete,true);
  assert.equal(completedInfo.profile.dives,1);

  const board = await request({action:"leaderboard",guestId:guest});
  assert.equal(board.totalEntries,1);
  assert.equal(board.entries.length,1);
  assert.equal(board.entries[0].alias,state.alias);
  assert.equal(board.yourRank,1);
  assert.equal(board.yourEntry.score,state.score);

  const dailyBoardKey = "deepdive:daily:leaderboard:" + info.date;
  const largeBoard = hashes.get(dailyBoardKey);
  for(let i=0;i<102;i++){
    const id = i.toString(16).padStart(32,"0");
    largeBoard.set(id,JSON.stringify({alias:"Leaderboard diver "+i,score:2000-i,depth:20000-i*10,correct:7,elapsedMs:1000+i,completedAt:now+i}));
  }
  hashes.set(dailyBoardKey,largeBoard);
  const top100 = await request({action:"leaderboard",guestId:guest});
  assert.equal(top100.totalEntries,103);
  assert.equal(top100.entries.length,100);
  assert.equal(top100.entries[0].rank,1);
  assert.equal(top100.entries[99].rank,100);
  assert.equal(top100.yourRank,103);
  assert.equal(top100.yourEntry.rank,103);

  const practice = await request({action:"start",guestId:guest});
  assert.equal(practice.attempt.ranked,false);
  const practiceResult = await request({action:"submit",guestId:guest,attemptId:practice.attempt.attemptId,token:practice.attempt.token,round:1,answer:"practice answer"});
  assert.equal(practiceResult.attempt.ranked,false);
  const boardAfterPractice = await request({action:"leaderboard",guestId:guest});
  assert.equal(boardAfterPractice.totalEntries,103);

  const timeoutGuest = "b".repeat(32);
  const timeoutStart = await request({action:"start",guestId:timeoutGuest});
  now += 26000;
  const timed = await request({action:"timeout",guestId:timeoutGuest,attemptId:timeoutStart.attempt.attemptId,token:timeoutStart.attempt.token,round:1});
  assert.equal(timed.attempt.round,2);
  assert.equal(timed.attempt.results[0].points,0);
  assert.equal(timed.attempt.results[0].valid,false);
  const duplicateTimeout = await request({action:"timeout",guestId:timeoutGuest,attemptId:timeoutStart.attempt.attemptId,token:timeoutStart.attempt.token,round:1});
  assert.equal(duplicateTimeout.duplicate,true);
  assert.equal(duplicateTimeout.attempt.round,2);

  const t = handler._test;
  assert.equal(t.dateKey(Date.parse("2026-12-18T15:59:59Z")),"2026-12-18");
  assert.equal(t.dateKey(Date.parse("2026-12-18T16:00:00Z")),"2026-12-19");
  assert.equal(t.dailyPrompts("2026-12-18").length,7);
  assert.deepEqual(t.dailyPrompts("2026-12-18"),t.dailyPrompts("2026-12-18"));
  assert.notDeepEqual(t.dailyPrompts("2026-12-18"),t.dailyPrompts("2026-12-19"));
  console.log("PASS: daily info, seven shared prompts, fixed Beijing timezone, ranked start, resume, one-use hint, retry and explicit typo suggestion/acceptance, seven correct answers, scoring/depth, idempotency, leaderboard top-100 and rank beyond 100, practice exclusion, timeout, Beijing-midnight rollover, and deterministic shared daily selection.");
}
main().catch(e=>{console.error(e);process.exit(1);});
