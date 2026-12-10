import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

// Import the actual browser module without depending on Node's .js mode.
const source = await readFile(new URL("../assets/rig-editor/renderer.js", import.meta.url), "utf8");
const armSource = await readFile(new URL("../assets/rig-editor/arm-motion.js", import.meta.url), "utf8");
const asModule = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const { bodySample,mapBody } = await import(asModule(armSource));
const { newPose, presentation } = await import(asModule(source.replace("/arm-motion.js",asModule(armSource))));
const make = (x,y) => ({x,y});
const anchors = {
  head:make(180,204), neck:make(170,246), torso:make(180,350),
  eye_L:make(140,160), eye_R:make(225,145), mouth:make(182,184),
  hair_L:make(114,97), hair_R:make(250,98),
};
const fixture = {anchors, faceRect:[105,92,160,120], mouthStates:new Set(["closed","wide"]),
                 eyeStates:{L:new Set(["open","closed"]),R:new Set(["open"])}};
const face = {role:"face",side:"L",rect:[105,92,160,120],binding:{anchor:"head"}};
const neck = {role:"neck",side:"L",rect:[145,188,80,68],binding:{anchor:"neck"}};
const hair = {role:"hair",side:"L",rect:[77,93,120,120],binding:{anchor:"hair_L"}};
const calm = newPose();
assert.deepEqual(presentation(fixture,calm)(face,160,142),[160,142]);
const turn = {...calm,yaw:.8,roll:.5};
assert.notDeepEqual(presentation(fixture,turn)(face,160,142),[160,142]);
assert.deepEqual(presentation(fixture,turn)(neck,165,250),[165,250]);
const before = presentation(fixture,{...turn,hair:.6})(hair,145,160);
const edited = structuredClone(fixture);
edited.anchors.hair_L.x += 50;
assert.notDeepEqual(presentation(edited,{...turn,hair:.6})(hair,145,160),before);
const saved = JSON.parse(JSON.stringify(edited.anchors));
assert.equal(saved.hair_L.x,164);
Object.assign(fixture.anchors,{shoulder_L:make(115,258),elbow_L:make(115,307),wrist_L:make(115,366)});
const arm = {role:"arm",side:"L",rect:[98,248,35,150]};
const body = {role:"body",side:"L"};
const rotated = presentation(fixture,{...calm,arms:{L:{upper:Math.PI/2,fore:Math.PI/2,hand:Math.PI/2}}});
assert.deepEqual(rotated(arm,115,258),[115,258]);
assert.deepEqual(rotated(arm,115,307).map(Math.round),[66,258]);
assert.deepEqual(rotated(arm,115,366).map(Math.round),[7,258]);
assert.deepEqual(presentation(fixture,calm)(arm,104,330),[104,330]);
assert.deepEqual(presentation(fixture,{...calm,bodyX:.5,bodyRoll:.2})(body,180,600),[180,600]);
const pixels = [];
for (const [i,x,y] of [[11,.35,.4],[12,.65,.4],[13,.30,.63],[14,.70,.63],[15,.29,.83],[16,.71,.83]]) {
  pixels[i]={x,y,visibility:1};
}
const neutral = bodySample(pixels,640,480,false);
const live = bodySample(pixels.map((p,i)=>i===15 ? {...p,x:.10,y:.56} : p),640,480,false);
assert(Math.abs(mapBody(live,neutral).arms.R.fore)>.4);
assert.equal(mapBody(live,neutral).arms.L.fore,0);
assert.equal(bodySample(pixels.map((p,i)=>i===15 ? {...p,visibility:.07} : p),640,480,false).arms.R,undefined);
assert(Math.abs(bodySample(pixels,640,480,true).arms.L.upper+neutral.arms.R.upper-Math.PI)<1e-9);
console.log("Neutral registration, head turn, fixed neck base and edited hair anchors passed.");
