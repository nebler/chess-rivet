import { Chess } from "chess.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";

const dir = resolve(".data/jom/0a72634bc174e5585ae65c69a6be3d89cb15b8f3/kunang");
const { localEngine } = await import(dir + "/test/rivet/local.ts");
const { computerCall } = await import(dir + "/src/actor/errors.ts");
const { createClient } = await import(createRequire(dir + "/package.json").resolve("rivetkit/client"));
const distro = resolve(process.env.KUNANG_DISTRO || (process.env.JOM_DIR || "../jom") + "/kunang/.cache/alpine.erofs");
assert.equal(createHash("sha256").update(readFileSync(distro)).digest("hex"), "2b4d5ce3a4eaec57d772bce26d15647b1fd9fd48d52eeb2563b3a1bd66735115");
const engine = await localEngine({ KUNANG_DISTRO: distro, KUNANG_TEST_SLOTS: "2", KUNANG_TEST_IDLE_MS: "60000" });
const treeId = "rook-" + randomUUID();
let client;
async function call(branch, name, args, scope = "exec") {
  const guest = client.computer.getOrCreate([treeId,branch], { createWithInput: {treeId,branch,owner:"test",net:"off"} });
  return computerCall(() => guest.action({name, args:[{ grant: treeId+"/"+branch+":"+scope, ...args }]}));
}
async function exec(branch, script) {
  const callId = randomUUID();
  for (let i=0;i<60;i++) {
    let result = await call(branch, "exec", {callId,argv:["sh","-ec","cd /work\n"+script],timeoutMs:20000,waitMs:5000});
    while (result._tag === "Running") result = await call(branch,"execResult",{callId,waitMs:5000});
    if (result._tag === "Queued") { await delay(result.retryAfterMs); continue; }
    assert.equal(result._tag, "Done");
    assert.equal(result.exitCode, 0, Buffer.from(result.stderr,"base64").toString());
    return Buffer.from(result.stdout,"base64").toString().trim();
  }
  throw Error("Guest never became ready");
}
async function search(branch, chess, depth) {
  const pos = (piece,color) => {
    const [file,rank] = chess.findPiece({type:piece,color})[0];
    return 8*(Number(rank)-1)+"abcdefgh".indexOf(file);
  };
  const query = [pos("k","w"),pos("r","w"),pos("k","b"),Number(chess.turn()==="w"),depth].join(" ");
  const out = await exec(branch, "timeout 15 sh -ec 'echo "+query+" > input; cat output'");
  const [pid,marker,seq,nodes,hits,score,move] = out.split(" ");
  assert.ok(chess.moves({verbose:true}).some(m=>m.lan===move), out);
  return {pid,marker,seq:+seq,nodes:+nodes,hits:+hits,score:+score,move};
}
const connect = () => createClient({endpoint:engine.endpoint,encoding:"json"});
try {
  await engine.start();
  client = connect();
  const program = readFileSync(new URL("./rook.awk",import.meta.url),"utf8");
  await exec("0", `cat >rook.awk <<'AWK'
${program}
AWK
mkfifo input output
setsid sh -c 'exec awk -v pid=$$ -v marker=$(od -An -N4 -tx1 /dev/urandom | tr -d " ") -f rook.awk' </dev/null >log 2>&1 &`);
  const root = new Chess("7k/8/6K1/8/8/8/8/R7 w - - 0 1");
  const warm = await search("0",root,3);
  assert.equal(warm.move, "a1a8");
  const kids = await call("0","fork",{opId:"fork-rook",forkPoint:"warm",children:["0.1"]},"fork");
  assert.equal(kids[0].branch,"0.1");
  const trials = [];
  for (const [branch,move] of [["0","a1b1"],["0.1","g6f6"]]) {
    const board = new Chess(root.fen());
    board.move(move);
    const cached = await search(branch,board,2);
    assert.deepEqual(cached,{...cached,pid:warm.pid,marker:warm.marker,seq:2,nodes:warm.nodes,hits:warm.hits+1});
    const deeper = await search(branch,board,3);
    assert.ok(deeper.nodes>warm.nodes);
    trials.push({branch,move,cached,deeper});
  }
  assert.notEqual(trials[0].deeper.nodes, trials[1].deeper.nodes);
  const start = engine.logs.length;
  for (const {branch} of trials) await call(branch,"release",{});
  // The harness emits this after commit. release alone is not a storage receipt.
  const saved = () => trials.every(({branch})=>engine.logs.slice(start).some(e=>e.event==="saved" && e.key===treeId+"~"+branch));
  for (let i=0;i<300 && !saved();i++) await delay(100);
  assert.ok(saved());
  await client.dispose();
  await engine.restart();
  client = connect();
  for (const trial of trials) {
    const board = new Chess(root.fen());
    board.move(trial.move);
    const restored = await search(trial.branch,board,3);
    assert.deepEqual(restored,{...trial.deeper,seq:4,hits:trial.deeper.hits+1});
    trial.restored = restored;
  }
  console.log(JSON.stringify({fen:root.fen(),warm,trials},null,2));
} finally {
  await client?.dispose();
  await engine.close();
}
