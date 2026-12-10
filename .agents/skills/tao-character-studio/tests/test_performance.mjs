import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const fromAsset = name => readFile(new URL("../assets/rig-editor/" + name, import.meta.url), "utf8");
const config = JSON.parse(await fromAsset("performance-config.json"));
const url = "data:text/javascript;base64," + Buffer.from(await fromAsset("performance.js")).toString("base64");
const { gestureAt, introAt, idleBlink } = await import(url);

assert(gestureAt(config,"listen",.14).gaze < -.55);
assert(Math.abs(gestureAt(config,"listen",.14).yaw) < .05);
assert(gestureAt(config,"listen",.8).roll < -.7);
assert(gestureAt(config,"laugh",.5).jaw > .9);
for (const name of Object.keys(config.gestures)) {
  assert(Object.values(gestureAt(config,name,4)).every(value => value === 0));
}
assert.equal(idleBlink(2.7), 1);
const timeline = {lines:[{start:.2,end:.9,emotion:"listen",text:"你好。"}]};
const envelope = {hop_ms:100,rms_normalized:[0,0,0,.5,1,0,0,0,0,0,0]};
assert.equal(introAt(config,timeline,envelope,.4).caption,"你好。");
assert.equal(introAt(config,timeline,envelope,.4).jaw,1);
assert.equal(introAt(config,timeline,envelope,.6).jaw,0);
assert.equal(introAt(config,timeline,envelope,1.02).caption,undefined);
console.log("Gaze anticipation, gesture recovery, blink and audio-timed captions passed.");
