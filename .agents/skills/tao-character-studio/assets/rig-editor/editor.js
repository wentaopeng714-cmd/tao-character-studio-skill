import { Renderer, cap, newPose, viewport } from "/renderer.js";
import { gestureAt, introAt, idleBlink } from "/performance.js";
import { trackingControls } from "/tracking.js";

const get = id => document.getElementById(id);
const screen = get("portrait"), overlay = get("overlay"), pen = overlay.getContext("2d");
const renderer = new Renderer(screen);
const buttons = ["save", "crop", "dark", "mode-edit", "mode-play", "reset", "mesh"];
const controls = ["yaw", "pitch", "roll", "jaw"];
const requiredAnchors = ["head", "neck", "torso", "eye_L", "eye_R", "mouth", "hair_L", "hair_R"];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const drafts = new Map();
const pose = newPose();
const configReady = fetch("/performance-config.json").then(jsonResponse).catch(error => {
  announce(`动作配置无法读取 · ${error.message}`, true);
  return null;
});
const imageReady = fetch("/api/image-config").then(jsonResponse).catch(() => ({enabled:false}));
const voice = get("voice");
const drag = { key: "", pointer: 0, x: 0, y: 0, fromX: 0, fromY: 0, moved: false };
let model, frameView, selected = "", loadCounter = 0, performance;
let reference = "", pendingFile, originalURL, imageRunning = false, voiceSample = "", speech, speechReady;
let edit = true, close = false, elapsed = 0, prevTime = 0, velocity = 0, tail = 0;
let demo = { name: "", elapsed: 0 }, pointer = null, needsDraw = true;
const tracker = trackingControls(get,{
  prepare:()=>{
    if (!model || pendingFile) return false;
    showOriginal(false);
    setMode(false);
    get("follow").checked=false;
    return true;
  },
  frame:value=>{close=value;setPressed("crop",close);needsDraw=true;},
  neutral
});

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
Object.assign(labels,{arm:"手臂",upper_arm:"上臂",forearm:"前臂",hand:"手掌"});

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
  if (Number.isFinite(report.neutralFaceDifference)) {
    const line = document.createElement("p");
    line.textContent = `中性脸部像素差 ${report.neutralFaceDifference}/255${report.reviewRequired ? " · 请对照原画检查" : ""}`;
    diagnostic.append(line);
  }
  if (report.armNote) {
    const line = document.createElement("p");
    line.textContent=report.armNote;
    diagnostic.append(line);
    diagnostic.parentElement.open=true;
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
  if (isEdit) tracker.stop();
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
  voice.pause();
  if (voice.readyState) voice.currentTime = 0;
  get("caption").hidden = true;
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

async function load(obtain, sample = null, source = "自动绑定完成", play = false) {
  const ticket = ++loadCounter;
  clearImage();
  showOriginal(false);
  announce("正在读取并绑定图层…");
  try {
    const candidate = validateModel(await obtain());
    const textures = await renderer.prepare(candidate);
    if (ticket !== loadCounter) return;
    renderer.activate(candidate,textures);
    tracker.stop();
    model = candidate;
    tracker.modelChanged(model);
    get("arm-check").hidden = !["L","R"].some(side => Boolean(model.anchors["wrist_"+side]));
    if (sample) drafts.set(sample.id,model);
    markSample(sample?.id || "");
    reference = sample?.reference ? `/api/sample-media/${sample.id}/reference` : "";
    if (typeof model.reference === "string" && model.reference.startsWith("data:image/png;base64,")) {
      reference = model.reference;
    }
    get("compare").hidden = !reference;
    voice.pause();
    voice.removeAttribute("src");
    voice.load();
    speech = null;
    voiceSample = sample?.voice ? sample.id : "";
    speechReady = voiceSample ? Promise.all(["timeline", "envelope"].map(key =>
      fetch(`/api/sample-media/${voiceSample}/${key}`).then(jsonResponse)
    )).catch(() => null) : null;
    get("intro").hidden = !voiceSample;
    get("model-title").textContent = model.name;
    get("dims").textContent = `${model.width} × ${model.height}`;
    get("empty").hidden = true;
    for (const id of buttons) get(id).disabled = false;
    close = false;
    setPressed("crop", false);
    renderAnchors();
    showLayers();
    setMode(!play);
    if (play && !reduced) demo = {name:"greet",elapsed:0};
    const review = model.report?.armNote ? " · 遮挡与绑定见导入检查"
      : model.report?.reviewRequired ? " · 可对照原画校准锚点" : "";
    announce(`${source} · ${model.layers.length} 层 · ${Object.keys(model.anchors).length} 个锚点${review}`);
  } catch(error) {
    if (ticket === loadCounter) announce(error.message, true);
  }
}

async function jsonResponse(response) {
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "读取失败。");
  return payload;
}

function showOriginal(show, url = reference) {
  const image = get("source-preview");
  if (show && url) image.src = url;
  else image.removeAttribute("src");
  image.hidden = !(show && url);
  setPressed("compare", show && Boolean(url));
  get("empty").hidden = Boolean(model || !image.hidden);
}

function clearImage() {
  get("upload-review").hidden = true;
  pendingFile = null;
  if (originalURL) URL.revokeObjectURL(originalURL);
  originalURL = null;
}

async function chooseImage(file) {
  if (!file || imageRunning) return;
  if (file.size > 15*1024*1024) {
    announce("请选择 15 MB 以内的立绘。", true);
    return;
  }
  const ticket = ++loadCounter;
  clearImage();
  voice.pause();
  pendingFile = file;
  originalURL = URL.createObjectURL(file);
  showOriginal(true, originalURL);
  const settings = await imageReady;
  if (ticket !== loadCounter) return;
  get("upload-review").hidden = false;
  get("run-image").disabled = !settings.enabled;
  get("cancel-image").disabled = false;
  get("upload-note").textContent = settings.enabled
    ? "开始会把立绘发送给 Google Nano Banana 3。拆面部使用 3 次请求，加入手臂使用 4 次，按 API 计费。"
    : "已在本机预览原画。在线拆件当前不可用，可导入拆好的 PSD 或打开绑定模型。";
  announce(`${file.name} · ${settings.enabled ? "等待开始拆件" : "本机原画预览"}`);
}

get("upload").onclick = () => get("illustration").click();
get("illustration").onchange = event => {
  const file = event.target.files[0];
  event.target.value = "";
  chooseImage(file);
};
get("compare").onclick = () => {
  if (!pendingFile) showOriginal(get("source-preview").hidden);
};
get("cancel-image").onclick = () => {
  ++loadCounter;
  clearImage();
  showOriginal(false);
  announce(model ? "已返回绑定预览。" : "上传一张立绘，或打开已保存的角色。");
};
get("run-image").onclick = async () => {
  const file = pendingFile;
  if (!file || imageRunning) return;
  const ticket = ++loadCounter;
  imageRunning = get("run-image").disabled = get("cancel-image").disabled = true;
  try {
    const {job} = await jsonResponse(await fetch("/api/image-import", {
      method:"POST", headers:{"Content-Type":"application/octet-stream", "X-File-Name":encodeURIComponent(file.name),
                              "X-Bind-Arms":get("split-arms").checked ? "1" : "0"}, body:file
    }));
    const deadline = Date.now() + 24*60_000;
    while (Date.now() < deadline) {
      const result = await jsonResponse(await fetch(`/api/image-jobs/${job}`));
      if (ticket !== loadCounter) return;
      if (result.error) throw new Error(result.error);
      if (result.rig) {
        await load(async () => result.rig, null, "单图拆件与自动绑定完成", true);
        return;
      }
      announce(result.phase || "正在拆件…");
      await new Promise(resolve => setTimeout(resolve, 950));
    }
    throw new Error("拆件等待超时，请检查本机服务的任务状态。");
  } catch (error) {
    if (ticket === loadCounter) announce(error.message, true);
  } finally {
    imageRunning = false;
    get("run-image").disabled = get("cancel-image").disabled = false;
  }
};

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
  } else await load(async () => JSON.parse(await file.text()), null, "已恢复保存的绑定");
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
  if (!file) return;
  if (/\.(png|jpe?g|webp)$/i.test(file.name)) chooseImage(file);
  else fileIn(file, file.name.toLowerCase().endsWith(".psd") ? "psd" : "rig");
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

function playGesture(name) {
  if (pendingFile) return;
  showOriginal(false);
  neutral();
  demo = { name, elapsed: 0 };
}
for (const name of ["greet", "listen", "laugh", "blink"]) get(name).onclick = () => playGesture(name);
get("arm-check").onclick = () => {
  playGesture("arm-check");
  close=false;
  setPressed("crop",false);
};
for (const id of controls) get(id).oninput = () => {
  get(id + "-out").textContent = get(id).value;
  voice.pause();
  demo = { name: "", elapsed: 0 };
};
function introLabel() {
  setPressed("intro", !voice.paused);
  get("intro").textContent = voice.paused ? "播放自我介绍" : "暂停自我介绍";
}
voice.onplay = introLabel;
voice.onpause = introLabel;
voice.onended = introLabel;
get("intro").onclick = async () => {
  if (pendingFile || !voiceSample) return;
  if (!voice.paused) { voice.pause(); return; }
  showOriginal(false);
  demo = { name:"", elapsed:0 };
  const ticket = loadCounter;
  if (!voice.getAttribute("src")) voice.src = `/api/sample-media/${voiceSample}/audio`;
  try {
    const [tracks] = await Promise.all([speechReady, voice.play()]);
    if (ticket !== loadCounter) return;
    if (!tracks) throw new Error("这一示例的配音时间轴无法读取。");
    speech = tracks;
  } catch (error) {
    if (ticket !== loadCounter) return;
    voice.pause();
    announce(error.message, true);
  }
};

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
      if (!["face","neck","hair","arm","upper_arm","forearm","hand"].includes(part.role)) continue;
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

function trackPose(now,dt) {
  const {face,body}=tracker.update(now);
  for (const key of ["yaw","pitch","roll","blinkL","blinkR","gaze","gazeY","brow","smile","jaw"]) {
    const rate=key.startsWith("blink") ? 45 : key === "jaw" ? 28 : 17;
    pose[key] = approach(pose[key] ?? 0,face?.[key] ?? 0,rate,dt);
  }
  pose.blink=0;
  pose.camera=0;
  pose.breath=reduced ? 0 : Math.sin(elapsed*1.53)*.55;
  updateBody(body,dt);
  updateHair(dt);
}

function approach(value,target,rate,dt) {
  return value+(target-value)*(1-Math.exp(-dt*rate));
}

function updateBody(body,dt) {
  for (const key of ["bodyX","bodyY","bodyRoll"]) {
    pose[key]=approach(pose[key],body?.[key] ?? 0,12,dt);
  }
  for (const side of ["L","R"]) {
    const current=pose.arms[side] ??= {upper:0,fore:0,hand:0,lift:0};
    const target=body?.arms[side];
    for (const key of ["upper","fore","hand","lift"]) current[key]=approach(current[key],target?.[key] ?? 0,14,dt);
  }
}

function updateHair(dt) {
  const physics=performance?.physics;
  const moving=pose.yaw+pose.roll*.66-pose.pitch*.35;
  velocity+=((physics?.stiffness ?? 46)*(moving-tail)-(physics?.damping ?? 8.8)*velocity)*dt;
  tail+=velocity*dt;
  pose.hair=cap(moving-tail,-1,1);
}

function targetPose(dt,now) {
  elapsed += dt;
  if (edit) return;
  if (tracker.active) {trackPose(now,dt);return;}
  pose.blinkL=pose.blinkR=null;
  pose.gazeY=0;
  demo.elapsed += dt;
  const playing = speech && !voice.paused && !voice.ended;
  const acting = !performance ? {} : playing ? introAt(performance, ...speech, voice.currentTime)
    : gestureAt(performance, demo.name, demo.elapsed);
  const physics = performance?.physics;
  const smooth = (value,target,response) => value + (target-value)*(1-Math.exp(-dt*response));
  const following = pointer && get("follow").checked;
  const targetYaw = following ? pointer[0]*.84 : +get("yaw").value/100 + (acting.yaw ?? 0);
  const targetPitch = following ? pointer[1]*.72 : +get("pitch").value/100 + (acting.pitch ?? 0);
  const targetRoll = +get("roll").value/100 + (acting.roll ?? 0);
  for (const [name,target] of Object.entries({yaw:targetYaw,pitch:targetPitch,roll:targetRoll})) {
    pose[name] = smooth(pose[name],cap(target,-1,1),physics?.headResponse ?? 13);
  }
  pose.gaze = smooth(pose.gaze, following ? pointer[0] : (acting.gaze ?? 0), 26);
  for (const name of ["brow", "smile", "camera"]) {
    pose[name] = smooth(pose[name],acting[name] ?? 0,12);
  }
  const idle = get("idle").checked && !reduced;
  if (demo.name === "arm-check" && demo.elapsed < 2.8) {
    const height=Math.sin(Math.PI*Math.min(1,demo.elapsed/2.75))**1.3;
    const side=model.anchors.wrist_R ? "R" : "L", sign=side === "R" ? -1 : 1;
    updateBody({arms:{[side]:{upper:sign*height,fore:sign*height*1.92,hand:sign*height*(1.90+Math.sin(demo.elapsed*10)*.19),lift:-.15*height}},bodyRoll:.035*height*sign},dt);
  } else updateBody(null,dt);
  updateHair(dt);
  pose.breath = (idle ? Math.sin(elapsed*1.53) : 0) + (acting.breath ?? 0);
  pose.sway = idle ? Math.sin(elapsed*1.07) : 0;
  pose.blink = Math.max(acting.blink ?? 0,idle ? idleBlink(elapsed) : 0);
  const jaw = Math.max(+get("jaw").value/100,acting.jaw ?? 0);
  pose.jaw = smooth(pose.jaw,jaw,jaw>pose.jaw ? (physics?.jawAttack ?? 27) : (physics?.jawRelease ?? 18));
  const caption = get("caption");
  const line = get("source-preview").hidden ? acting.caption ?? "" : "";
  if (caption.textContent !== line) caption.textContent = line;
  caption.hidden = !line;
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
      targetPose(dt,now);
      frameView = viewport(model, width, height, close);
      if (!edit && !reduced && pose.camera) {
        frameView.s *= 1+pose.camera;
        frameView.x += (frameView.x-width/2)*pose.camera;
        frameView.y += (frameView.y-height/2)*pose.camera;
      }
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
    performance = await configReady;
    const samples = await jsonResponse(await fetch("/api/samples"));
    const section = get("samples");
    for (const sample of samples) {
      const button = document.createElement("button");
      button.className = "button small";
      button.dataset.id = sample.id;
      button.setAttribute("aria-pressed", "false");
      button.textContent = sample.name;
      button.onclick = () => load(async () => drafts.get(sample.id) || jsonResponse(await fetch(`/api/sample/${sample.id}`)),sample, drafts.has(sample.id) ? "已恢复本次校准" : "分层 PSD 示例", true);
      section.append(button);
    }
    section.hidden = !samples.length;
    if (samples.length && !loadCounter) section.firstElementChild.click();
  } catch (err) {
    announce(`示例列表无法读取：${err.message}`, true);
  }
}
browseSamples();
