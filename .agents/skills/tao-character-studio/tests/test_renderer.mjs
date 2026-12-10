import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

// Import the actual browser module without depending on Node's .js mode.
const source = await readFile(new URL("../assets/rig-editor/renderer.js", import.meta.url), "utf8");
const { newPose, presentation } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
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
console.log("Neutral registration, head turn, fixed neck base and edited hair anchors passed.");
