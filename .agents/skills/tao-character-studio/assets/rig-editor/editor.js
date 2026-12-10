import { Renderer, cap, newPose, viewport } from "/renderer.js";

const get = id => document.getElementById(id);
const screen = get("portrait"), overlay = get("overlay"), pen = overlay.getContext("2d");
const renderer = new Renderer(screen);
const buttons = ["save", "crop", "dark", "mode-edit", "mode-play", "reset", "mesh"];
const controls = ["yaw", "pitch", "roll", "jaw"];
const requiredAnchors = ["head", "neck", "torso", "eye_L", "eye_R", "mouth", "hair_L", "hair_R"];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const drafts = new Map();
const pose = newPose();
const drag = { key: "", pointer: 0, x: 0, y: 0, fromX: 0, fromY: 0, moved: false };
let model, frameView, selected = "", loadCounter = 0;
let edit = true, close = false, elapsed = 0, prevTime = 0, velocity = 0, tail = 0;
let demo = { name: "", elapsed: 0 }, pointer = null, needsDraw = true;

function announce(text, error = false) {
  get("status").textContent = text;
  get("status").dataset.error = error;
}

function validateModel(rig) {
  const numericRect = rect => Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite)
      && rect[2] > 0 && rect[3] > 0;
  if (rig.schema !== "tao.character-rig/v1") throw new Error("请选择 TAO 保存的绑定模型。");
  if (!Number.isInteger(rig.width) || !Number.isInteger(rig.height)
      || Math.min(rig.width, rig.height) < 1 || Math.max(rig.width, rig.height) > 4096
      || !numericRect(rig.contentRect) || !numericRect(rig.faceRect)) throw new Error("画布或脸部矩形无效。");
  if (typeof rig.name !== "string" || rig.name.length > 100
      || !Array.isArray(rig.layers) || !rig.layers.length || rig.layers.length > 160) {
    throw new Error("模型名称或图层列表无效。");
  }
  for (const key of requiredAnchors) {
    if (!Object.hasOwn(rig.anchors ?? {}, key) || !Object.hasOwn(rig.autoAnchors ?? {}, key)) {
      throw new Error(`绑定缺少锚点 ${key}。`);
    }
  }
  for (const pins of [rig.anchors, rig.autoAnchors]) {
    for (const [key, anchor] of Object.entries(pins)) {
      if (!anchor || typeof anchor.label !== "string" || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)
          || anchor.x < 0 || anchor.y < 0 || anchor.x > rig.width || anchor.y > rig.height) {
        throw new Error(`锚点坐标超出画布：${key}`);
      }
    }
  }
  const ids = new Set();
  let pixels = 0;
  for (const part of rig.layers) {
    if (!part || typeof part.id !== "string" || ids.has(part.id) || typeof part.name !== "string"
        || typeof part.role !== "string" || !["L","R"].includes(part.side) || !numericRect(part.rect)
        || !part.rect.every(Number.isInteger) || !Array.isArray(part.mesh) || part.mesh.length !== 2
        || !part.mesh.every(v => Number.isInteger(v) && v >= 1 && v <= 36)
        || (part.binding && !Object.hasOwn(rig.anchors,part.binding.anchor))
        || typeof part.texture !== "string" || !part.texture.startsWith("data:image/png;base64,")) {
      throw new Error("图层数据格式无效。");
    }
    const [x,y,w,h] = part.rect;
    if (x < 0 || y < 0 || x+w > rig.width || y+h > rig.height) throw new Error("图层超出画布。");
    pixels += w*h;
    ids.add(part.id);
  }
  if (pixels > 64_000_000) throw new Error("模型纹理超出当前容量。");
  return rig;
}

const setPressed = (id, value) => get(id).setAttribute("aria-pressed", value ? "true" : "false");
const labels = { face:"脸底", neck:"脖子", hair:"发束", eye:"眼睛", iris:"虹膜", mouth:"嘴部",
  brow:"眉毛", ear:"耳朵", earring:"耳饰", glasses:"眼镜", feature:"五官", body:"身体", credit:"署名",
  decoration:"装饰", background:"背景", unclassified:"未识别" };

function chooseAnchor(key) {
  selected = key;
  get("coordinates").hidden = !model?.anchors[key];
  for (const button of get("anchors").children) button.setAttribute("aria-pressed", button.dataset.key === key);
  showCoordinates();
  needsDraw = true;
}

function showCoordinates() {
  const a = model?.anchors[selected];
  if (!a) return;
  get("coord-x").value = a.x;
  get("coord-y").value = a.y;
  get("coord-x").max = model.width;
  get("coord-y").max = model.height;
  const row = [...get("anchors").children].find(button => button.dataset.key === selected);
  if (row) row.querySelector(".position").textContent = coordinateLabel(a);
}

const coordinateLabel = a => `${a.x.toFixed(1)}, ${a.y.toFixed(1)}`;
function setAnchor(key, x, y) {
  const anchor = model.anchors[key];
  anchor.x = Math.round(cap(x, 0, model.width) * 10)/10;
  anchor.y = Math.round(cap(y, 0, model.height) * 10)/10;
  showCoordinates();
  needsDraw = true;
}

function showLayers() {
  const report = model.report || {};
  const diagnostic = get("diagnostics");
  diagnostic.replaceChildren();
  for (const [key, message] of [
    ["unclassified", "未识别的图层"],
    ["skipped", "已略过的空层或不可栅格化图层"],
    ["blendApproximations", "以普通透明合成预览的特殊混合层"],
    ["estimatedAnchors", "按脸部比例估计的锚点"],
  ]) {
    const items = Array.isArray(report[key]) ? report[key] : [];
    if (!items.length) continue;
    const line = document.createElement("p");
    line.textContent = `${message}（${items.length}） ${items.join("、")}`;
    diagnostic.append(line);
  }
  get("layer-list").replaceChildren(...model.layers.map(part => {
    const item = document.createElement("li");
    item.textContent = `${part.name} · ${labels[part.role] ?? part.role}`;
    return item;
  }));
  get("parts").hidden = false;
}

function renderAnchors() {
  const list = get("anchors");
  list.replaceChildren();
  for (const [key, anchor] of Object.entries(model.anchors)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "anchor-row";
    button.dataset.key = key;
    const label = document.createElement("span");
    label.textContent = anchor.label;
    const position = document.createElement("span");
    position.className = "position";
    position.textContent = coordinateLabel(anchor);
    button.append(label,position);
    button.onclick = () => chooseAnchor(key);
    list.append(button);
  }
  chooseAnchor("head");
}

function setMode(isEdit) {
  edit = isEdit;
  setPressed("mode-edit", edit);
  setPressed("mode-play", !edit);
  get("stage").dataset.edit = String(edit);
  get("anchors-section").hidden = !edit;
  get("motion-section").hidden = edit;
  pointer = null;
  neutral();
}

function neutral() {
  for (const id of controls) {
    get(id).value = "0";
    get(id + "-out").textContent = "0";
  }
  Object.assign(pose, newPose());
  elapsed = 0; tail = 0; velocity = 0; pointer = null;
  demo = { name: "", elapsed: 0 };
  needsDraw = true;
}

function markSample(id) {
  for (const button of get("samples").children) button.setAttribute("aria-pressed", button.dataset.id === id);
}

async function load(obtain, sample = "", source = "自动绑定完成") {
  const ticket = ++loadCounter;
  announce("正在读取并绑定图层…");
  try {
    const candidate = validateModel(await obtain());
    const textures = await renderer.prepare(candidate);
    if (ticket !== loadCounter) return;
    renderer.activate(candidate,textures);
    model = candidate;
    if (sample) drafts.set(sample,model);
    markSample(sample);
    get("model-title").textContent = model.name;
    get("dims").textContent = `${model.width} × ${model.height}`;
    get("empty").hidden = true;
    for (const id of buttons) get(id).disabled = false;
    close = false;
    setPressed("crop", false);
    renderAnchors();
    showLayers();
    setMode(true);
    announce(`${source} · ${model.layers.length} 层 · ${Object.keys(model.anchors).length} 个锚点 · ${renderer.backend}`);
  } catch(error) {
    if (ticket === loadCounter) announce(error.message, true);
  }
}

async function jsonResponse(response) {
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "读取失败。");
  return payload;
}

async function fileIn(file, path) {
  if (!file) return;
  if (file.size > 100*1024*1024) {
    announce("文件须小于 100 MB。", true);
    return;
  }
  if (path === "psd") {
    await load(async () => jsonResponse(await fetch("/api/import", {
      method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
      body: file
    })));
  } else await load(async () => JSON.parse(await file.text()), "", "已恢复保存的绑定");
}

get("import").onclick = () => get("psd").click();
get("open").onclick = () => get("rig").click();
for (const path of ["psd", "rig"]) get(path).onchange = event => {
  const file = event.target.files[0];
  event.target.value = "";
  fileIn(file, path);
};
const stage = get("stage");
stage.ondragover = event => { event.preventDefault(); stage.classList.add("drop"); };
stage.ondragleave = () => stage.classList.remove("drop");
stage.ondrop = event => {
  event.preventDefault();
  stage.classList.remove("drop");
  const file = event.dataTransfer.files[0];
  if (file) fileIn(file, file.name.toLowerCase().endsWith(".psd") ? "psd" : "rig");
};
get("save").onclick = () => {
  if (!model) return;
  const name = model.name.replace(/[\\/:*?"<>|]/g,"-");
  const file = new Blob([JSON.stringify(model)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.tao-rig.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  announce(`已导出 ${link.download}，可用「打开模型」恢复锚点。`);
};
get("coordinates").onsubmit = event => {
  event.preventDefault();
  if (!selected || !get("coordinates").reportValidity()) return;
  setAnchor(selected, get("coord-x").valueAsNumber, get("coord-y").valueAsNumber);
  announce("锚点已调整，点「保存绑定」导出模型。");
};
get("reset").onclick = () => {
  for (const [key, anchor] of Object.entries(model.autoAnchors)) Object.assign(model.anchors[key],anchor);
  const prior = selected;
  renderAnchors();
  chooseAnchor(prior);
  announce("已恢复自动计算的锚点。");
};
get("crop").onclick = () => { close = !close; setPressed("crop",close); needsDraw = true; };
get("dark").onclick = () => {
  const value = stage.dataset.dark !== "true"; stage.dataset.dark = value; setPressed("dark",value);
};
get("mesh").onchange = () => { needsDraw = true; };
get("mode-edit").onclick = () => setMode(true);
get("mode-play").onclick = () => setMode(false);
get("neutral").onclick = neutral;

for (const id of controls) get(id).oninput = () => {
  get(id + "-out").textContent = get(id).value;
  demo = { name: "", elapsed: 0 };
};
function setSlider(id, value) {
  get(id).value = String(value);
  get(id + "-out").textContent = String(value);
}
get("look-left").onclick = () => { neutral(); setSlider("yaw", -75); setSlider("roll", -20); };
get("look-right").onclick = () => { neutral(); setSlider("yaw", 75); setSlider("roll", 20); };
get("blink").onclick = () => { demo = { name: "blink", elapsed: 0 }; };
get("talk").onclick = () => { demo = { name: "talk", elapsed: 0 }; };

function screenPoint(event) {
  const rect = overlay.getBoundingClientRect();
  return [(event.clientX-rect.left)*overlay.width/rect.width,(event.clientY-rect.top)*overlay.height/rect.height];
}
function hoveredPin(x,y) {
  const scale = overlay.width / overlay.clientWidth;
  const radius = 24*scale;
  let winner = "", distance = radius;
  for (const [key, pin] of Object.entries(model.anchors)) {
    const dx = pin.x*frameView.s+frameView.x-x, dy = pin.y*frameView.s+frameView.y-y;
    const d = Math.hypot(dx,dy);
    if (d < distance) { winner = key; distance = d; }
  }
  return winner;
}
function applyPointer(event) {
  const [x,y] = screenPoint(event);
  if (drag.key) {
    if (drag.pointer !== event.pointerId || (!event.buttons && event.pointerType === "mouse")) return;
    const dx = x-drag.x, dy = y-drag.y;
    if (!drag.moved && Math.hypot(dx,dy) < 4*overlay.width/overlay.clientWidth) return;
    drag.moved = true;
    setAnchor(drag.key,drag.fromX+dx/frameView.s,drag.fromY+dy/frameView.s);
  } else if (!edit && get("follow").checked) pointer = [2*x/overlay.width-1, 1-2*y/overlay.height];
}
overlay.onpointerdown = event => {
  if (!model || !frameView || !event.isPrimary || event.button !== 0) return;
  if (edit) {
    const [x,y] = screenPoint(event);
    const key = hoveredPin(x,y);
    if (!key) return;
    Object.assign(drag,{key,pointer:event.pointerId,x,y,fromX:model.anchors[key].x,fromY:model.anchors[key].y,moved:false});
    chooseAnchor(key);
    overlay.setPointerCapture(event.pointerId);
    stage.classList.add("dragging");
  } else if (get("follow").checked) applyPointer(event);
};
overlay.onpointermove = event => {
  if (model && frameView) applyPointer(event);
};
overlay.onpointerleave = () => { if (!drag.key) pointer = null; };
function finishDrag(event) {
  if (!drag.key || drag.pointer !== event.pointerId) return;
  drag.key = "";
  stage.classList.remove("dragging");
  if (drag.moved) announce("锚点已调整，点「保存绑定」导出模型。");
}
overlay.onpointerup = finishDrag;
overlay.onpointercancel = finishDrag;
overlay.onlostpointercapture = finishDrag;

function drawOverlay(layers, view, ratio) {
  pen.setTransform(1,0,0,1,0,0);
  pen.clearRect(0,0,overlay.width,overlay.height);
  if (!edit) return;
  if (get("mesh").checked && renderer.gl) {
    pen.strokeStyle = "#2e83a882";
    pen.lineWidth = ratio;
    for (const part of layers) {
      if (!["face","neck","hair"].includes(part.role)) continue;
      pen.beginPath();
      for (let i = 0; i < part.indices.length; i += 3) {
        const a = part.indices[i]*4,b = part.indices[i+1]*4,c = part.indices[i+2]*4;
        pen.moveTo(part.vertices[a],part.vertices[a+1]);
        pen.lineTo(part.vertices[b],part.vertices[b+1]);
        pen.lineTo(part.vertices[c],part.vertices[c+1]);
        pen.closePath();
      }
      pen.stroke();
    }
  }
  const point = key => [model.anchors[key].x*view.s+view.x, model.anchors[key].y*view.s+view.y];
  const parent = { head:"neck", neck:"torso", eye_L:"head", eye_R:"head", mouth:"head", hair_L:"head", hair_R:"head",
    ear_L:"hair_L", ear_R:"hair_R", earring_L:"head", earring_R:"head" };
  pen.lineWidth = 1.2*ratio;
  pen.strokeStyle = "#1f665fc4";
  pen.setLineDash([4*ratio,4*ratio]);pen.beginPath();
  for (const [key, parentKey] of Object.entries(model.joints ?? parent)) {
    if (!model.anchors[key] || !model.anchors[parentKey]) continue;
    pen.moveTo(...point(key));pen.lineTo(...point(parentKey));
  }
  pen.stroke();pen.setLineDash([]);
  const keys = Object.keys(model.anchors).filter(key => key !== selected);
  if (selected) keys.push(selected);
  for (const key of keys) {
    const [x,y] = point(key);
    pen.beginPath();pen.arc(x,y,(key === selected ? 7 : 4.6)*ratio,0,Math.PI*2);
    pen.fillStyle = key === selected ? "#c45732" : "#335e54";pen.fill();
    pen.strokeStyle = "#fff9ec";pen.lineWidth = 1.6*ratio;pen.stroke();
  }
}

function targetPose(dt) {
  elapsed += dt;
  if (edit) return;
  const lerp = Math.min(1, dt*10);
  const targetYaw = pointer && get("follow").checked ? pointer[0] : +get("yaw").value / 100;
  const targetPitch = pointer && get("follow").checked ? pointer[1] : +get("pitch").value / 100;
  const targetRoll = +get("roll").value / 100;
  pose.yaw += (targetYaw-pose.yaw)*lerp;
  pose.pitch += (targetPitch-pose.pitch)*lerp;
  pose.roll += (targetRoll-pose.roll)*lerp;
  const idle = get("idle").checked && !reduced;
  const moving = pose.yaw+pose.roll*.55;
  velocity += (49*(moving-tail)-12*velocity)*dt;tail += velocity*dt;
  pose.hair = cap(moving-tail,-1,1);
  pose.breath = idle ? Math.sin(elapsed*1.67) : 0;
  pose.sway = idle ? Math.sin(elapsed*1.18) : 0;
  demo.elapsed += dt;
  const period = elapsed % 4.7;
  const autoBlink = idle && period > 4.50 ? Math.sin(Math.PI*(period-4.50)/.20) : 0;
  pose.blink = demo.name === "blink" && demo.elapsed < .32 ? Math.sin(Math.PI*demo.elapsed/.32) : autoBlink;
  const talk = demo.name === "talk" && demo.elapsed < 2.6
    ? Math.abs(Math.sin(demo.elapsed*13))*(.43+.49*Math.abs(Math.sin(demo.elapsed*3.5))) : 0;
  pose.jaw += (Math.max(+get("jaw").value/100,talk)-pose.jaw)*Math.min(1, dt*20);
}

function render(now) {
  const dt = cap((now-(prevTime || now))/1000,0,.035);
  prevTime = now;
  if (model) {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const width = Math.max(1,Math.round(screen.clientWidth*ratio)),height = Math.max(1,Math.round(screen.clientHeight*ratio));
    if (screen.width !== width || screen.height !== height) {
      for (const c of [screen, overlay]) { c.width = width; c.height = height; }
      needsDraw = true;
    }
    if (!edit || needsDraw) {
      targetPose(dt);
      frameView = viewport(model, width, height, close);
      const layers = renderer.draw(pose,frameView,width,height);
      drawOverlay(layers,frameView,ratio);
      needsDraw = false;
    }
  }
  requestAnimationFrame(render);
}
requestAnimationFrame(render);

async function browseSamples() {
  try {
    const samples = await jsonResponse(await fetch("/api/samples"));
    const section = get("samples");
    for (const sample of samples) {
      const button = document.createElement("button");
      button.className = "button small";
      button.dataset.id = sample.id;
      button.setAttribute("aria-pressed", "false");
      button.textContent = sample.name;
      button.onclick = () => load(async () => drafts.get(sample.id) || jsonResponse(await fetch(`/api/sample/${sample.id}`)),sample.id, drafts.has(sample.id) ? "已恢复本次校准" : "自动绑定完成");
      section.append(button);
    }
    section.hidden = !samples.length;
    if (samples.length) section.firstElementChild.click();
  } catch (err) {
    announce(`示例列表无法读取：${err.message}`, true);
  }
}
browseSamples();
