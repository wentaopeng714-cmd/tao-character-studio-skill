import { makeUpperBody } from "/arm-motion.js";

const vertexSource = `#version 300 es
in vec2 aPosition;
in vec2 aUV;
uniform vec2 uResolution;
out vec2 uv;
void main(){
  uv = aUV;
  gl_Position = vec4(aPosition.x / uResolution.x * 2.0 - 1.0,
                     1.0 - aPosition.y / uResolution.y * 2.0, 0.0, 1.0);
}`;
const fragmentSource = `#version 300 es
precision mediump float;
in vec2 uv;
uniform sampler2D uTexture;
out vec4 color;
void main(){ color = texture(uTexture, uv); }`;

export const cap = (n, low, high) => Math.max(low, Math.min(high, n));
const smooth = (n) => { n = cap(n, 0, 1); return n * n * (3 - 2 * n); };
const flat = new Set(["background", "credit", "decoration", "unclassified"]);
const limb = new Set(["arm","upper_arm","forearm","hand"]);

export function newPose() {
  return { yaw: 0, pitch: 0, roll: 0, jaw: 0, blink: 0, breath: 0, hair: 0, sway: 0,
           gaze: 0, gazeY: 0, brow: 0, smile: 0, camera: 0, blinkL:null, blinkR:null,
           smileL:0,smileR:0,frownL:0,frownR:0,browL:0,browR:0,wideL:0,wideR:0,
           squintL:0,squintR:0,round:0,press:0,bodyX:0,bodyY:0,bodyRoll:0,arms:{} };
}

function shaderProgram(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}

function grid(layer) {
  const [cols, rows] = layer.mesh;
  const [x, y, w, h] = layer.rect;
  const vertices = new Float32Array((rows + 1) * (cols + 1) * 4);
  const source = new Float32Array(vertices.length / 2);
  const indices = new Uint16Array(cols * rows * 6);
  let offset = 0, index = 0;
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++, offset++) {
      source[offset*2] = x + w*col/cols;
      source[offset*2+1] = y + h*row/rows;
      vertices[offset*4+2] = col/cols;
      vertices[offset*4+3] = row/rows;
      if (col < cols && row < rows) {
        const nextRow = offset + cols + 1;
        indices.set([offset, offset+1, nextRow, offset+1, nextRow+1, nextRow], index);
        index += 6;
      }
    }
  }
  return { vertices, source, indices };
}

function eyeState(states, blink) {
  if (blink > (states.has("half") ? .78 : .63) && states.has("closed")) return "closed";
  if (blink > .34 && states.has("half")) return "half";
  return "open";
}

export function selectLayers(model, pose) {
  const layers = model.layers;
  const eyes = {L:eyeState(model.eyeStates.L,pose.blinkL ?? pose.blink),
                R:eyeState(model.eyeStates.R,pose.blinkR ?? pose.blink)};
  const mouthState = pose.jaw > .56 ? "wide" : pose.jaw > .13 ? "half" : "closed";
  const mean = (name) => (pose[name+"L"]+pose[name+"R"])/2;
  const expressiveMouth = pose.round>.39 ? "round" : pose.jaw<.30 && pose.press>.49 ? "press"
    : pose.jaw<.32 && mean("frown")>.40 ? "frown"
    : Math.max(pose.smile,mean("smile"))>.56 && pose.jaw<.65 ? "smile" : "";
  const mouth = [expressiveMouth,mouthState, mouthState === "wide" ? "open" : "half", "closed", "open"]
    .find(state => model.mouthStates.has(state));
  const visible = [];
  for (const layer of layers) {
    if (!layer.enabled) continue;
    const family = layer.role;
    if (family === "eye") {
      const actual = eyes[layer.side] === "open" && pose["wide"+layer.side]>.66
        && model.eyeStates[layer.side].has("wide") ? "wide" : eyes[layer.side];
      if (layer.state === actual && (actual !== "open" || layer.visible)) visible.push(layer);
    } else if (family === "mouth") {
      if (layer.state === mouth) visible.push(layer);
    } else if (family === "iris") {
      if (eyes[layer.side] === "open" && layer.visible) visible.push(layer);
    } else if (family === "brow") {
      const hasAlternate = model.browStates?.[layer.side].has("confused");
      const alternate = hasAlternate && pose.brow+pose["brow"+layer.side]<-.36;
      if (alternate ? layer.state==="confused" : layer.visible && layer.state!=="confused") visible.push(layer);
    } else if (layer.visible) visible.push(layer);
  }
  return visible;
}

export function presentation(model, pose) {
  const a = model.anchors;
  const [faceX, , faceW, faceH] = model.faceRect;
  const yawDistance = pose.yaw * faceW;
  const pitchDistance = pose.pitch * faceH;
  const theta = pose.roll * .11 + pose.yaw * .024;
  const angleCos = Math.cos(theta), angleSin = Math.sin(theta);
  const neckBottom = Math.max(a.head.y + faceH*.10, a.neck.y);
  const neckTop = a.head.y - faceH*.18;
  const breathY = pose.breath * faceH * .017;
  const headScale = 1 - .105 * pose.yaw * pose.yaw;
  const jawStates = model.mouthStates.size;
  const bodyLocked=pose.bodyLocked === true;
  const {moveTorso,arm} = bodyLocked ? {moveTorso:(x,y)=>[x,y]} : makeUpperBody(model,pose);
  const neckRoot = moveTorso(a.neck.x,a.neck.y);
  const torsoX = neckRoot[0]-a.neck.x, torsoY = neckRoot[1]-a.neck.y;
  const bodyPoint=(x,y)=>{
    const weight = smooth((a.torso.y + faceH*.60 - y) / Math.max(faceH*.9, a.torso.y-a.neck.y));
    return moveTorso(x+yawDistance*.019*weight, y+breathY*.7*weight+pitchDistance*.018*weight);
  };
  return (layer, x, y) => {
    const role = layer.role, side = layer.side;
    const pin = a[layer.binding?.anchor];
    if (flat.has(role)) {
      if (role === "decoration" && !bodyLocked) return [x+pose.sway*faceW*.009, y-pose.breath*faceH*.012];
      return [x,y];
    }
    if (bodyLocked && (limb.has(role) || role === "body")) return [x,y];
    if (limb.has(role)) {
      return arm[side] ? arm[side](x,y,role) : moveTorso(x,y);
    }
    if (role === "body") {
      return bodyPoint(x,y);
    }
    const neckWeight = role === "neck" ? 1 - smooth((y-neckTop)/(neckBottom-neckTop)) : 1;
    const depth = role === "iris" ? .125 : role === "glasses" ? .112 : role === "hair" ? .054 : .085;
    const eye = role === "eye" || role === "iris" ? (pin || a["eye_" + side]) : null;
    if (eye && (role === "iris" || layer.state === "open" || layer.state === "wide")) {
      const eyelid = model.eyeStates[side].has("closed") ? .54 : .78;
      const wide = (layer.state === "wide" ? .13 : .53)*pose["wide"+side];
      const squint = pose["squint"+side]*.30 + .14*Math.max(pose.smile,pose["smile"+side]);
      const openness = cap(1-eyelid*(pose["blink"+side] ?? pose.blink)+wide-squint,.18,1.63);
      const radius = Math.max(1,(model.openEyeHeights?.[side] ?? layer.rect[3])*.46);
      const weight = 1-smooth((Math.abs(y-eye.y)/radius-.42)/.58);
      y += (y-eye.y)*(openness-1)*weight;
      if (role === "eye" && !model.irisSides?.has(side)) x += pose.gaze*faceW*.010;
    }
    if (role === "iris") {
      const rel = 1 - cap(Math.abs(x-eye.x) / Math.max(3,faceW*.19), 0, 1)*.50;
      x += (yawDistance*.027 + pose.gaze*faceW*.030)*rel;
      y += (pitchDistance*.010-pose.gazeY*faceH*.014)*rel;
    }
    if (role === "brow") {
      const raise=cap(pose.brow+pose["brow"+side],-1,1);
      const center=layer.rect[0]+layer.rect[2]*.5;
      const facing=side === "L" ? 1 : -1;
      const tilt=facing*(x-center)/Math.max(1,layer.rect[2]);
      const native=layer.state === "confused" ? .58 : 1;
      y -= faceH*native*(raise*(.046-tilt*.059)+pose.smile*.008);
      x -= facing*faceW*Math.max(0,-raise)*.012;
    }
    if (role === "mouth") {
      const strength = jawStates > 1 ? .10 : .28;
      const mouth = pin || a.mouth;
      const lipSide = x<mouth.x ? "L" : "R";
      const smile = Math.max(pose.smile,pose["smile"+lipSide]);
      const frown = pose["frown"+lipSide];
      const nx = Math.abs(x-mouth.x)/Math.max(1,layer.rect[2]*.50);
      const ny = Math.abs(y-mouth.y)/Math.max(1,layer.rect[3]*.50);
      const border = (1-smooth((nx-.69)/.31))*(1-smooth((ny-.52)/.48));
      const corner = smooth(nx/.65)*border;
      const native = ["round","press","frown","smile"].includes(layer.state) ? .38 : 1;
      y += (y-mouth.y)*border*(pose.jaw*strength-.29*pose.press+.22*pose.round);
      y += native*corner*faceH*(frown*.030-smile*.036);
      x += (x-mouth.x)*border*native*(smile*.22-frown*.08-.37*pose.round-.10*pose.press);
    }
    if (role === "hair") {
      const root = pin || a["hair_" + side];
      const distance = Math.hypot(x-root.x, y-root.y);
      const flex = smooth(distance / Math.max(faceW*.76, layer.rect[3]*.72));
      x += pose.hair * faceW * .045 * flex * Math.max(.2, Math.sign(y-root.y));
      y += pose.hair * faceH * .012 * flex;
    }
    if (role === "ear" || role === "earring") {
      const root = pin || a[role+"_"+side];
      if (root) {
        const dx = x-root.x, dy = y-root.y;
        const angle = pose.hair*(role === "ear" ? .07 : .22);
        x = root.x + dx*Math.cos(angle) - dy*Math.sin(angle);
        y = root.y + dx*Math.sin(angle) + dy*Math.cos(angle);
      }
    }
    const offsetX = x-a.head.x, offsetY = y-a.head.y;
    const turnX = offsetX*headScale*angleCos - offsetY*angleSin;
    const turnY = offsetX*headScale*angleSin + offsetY*angleCos;
    const perspective = cap(1-Math.abs(x-(faceX+faceW/2))/Math.max(faceW,1), .34, 1);
    const moved = [
      x + (turnX-offsetX + yawDistance*depth*perspective)*neckWeight,
      y + (turnY-offsetY + pitchDistance*.072*perspective + yawDistance*offsetX/faceW*.017)*neckWeight
        + breathY*(bodyLocked ? neckWeight : .70+.30*neckWeight),
    ];
    return role === "neck" ? moveTorso(...moved) : [moved[0]+torsoX,moved[1]+torsoY];
  };
}

export function viewport(model, width, height, close) {
  const [x, y, w, h] = close ? model.faceRect : model.contentRect;
  const pad = close ? .31 : .09;
  const s = Math.min(width / (w*(1+pad*2)), height / (h*(1+pad*2)));
  return { s, x: (width-w*s)/2-x*s, y: (height-h*s)/2-y*s };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
    this.ctx = this.gl ? null : canvas.getContext("2d");
    this.backend = this.gl ? "WebGL2 网格" : "Canvas 2D";
    this.layers = [];
    if (this.gl) {
      const gl = this.gl;
      this.program = shaderProgram(gl);
      gl.useProgram(this.program);
      this.array = gl.createVertexArray();
      gl.bindVertexArray(this.array);
      this.vbo = gl.createBuffer();
      this.ibo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      for (const [name, offset] of [["aPosition", 0], ["aUV", 8]]) {
        const attr = gl.getAttribLocation(this.program, name);
        gl.enableVertexAttribArray(attr);
        gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 16, offset);
      }
      this.resolution = gl.getUniformLocation(this.program, "uResolution");
      gl.uniform1i(gl.getUniformLocation(this.program, "uTexture"), 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    }
  }

  async prepare(model) {
    const layers = await Promise.all(model.layers.map(async part => {
      const image = new Image();
      image.src = part.texture;
      await image.decode();
      if (image.naturalWidth !== part.rect[2] || image.naturalHeight !== part.rect[3]) {
        throw new Error(`图层尺寸不匹配：${part.name}`);
      }
      return { ...part, image, ...grid(part) };
    }));
    return layers;
  }

  activate(model, layers) {
    const gl = this.gl;
    if (gl) {
      for (const old of this.layers) gl.deleteTexture(old.gpu);
      for (const layer of layers) {
        layer.gpu = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, layer.gpu);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer.image);
      }
    }
    this.layers = layers;
    this.model = { ...model, layers, eyeStates: { L: new Set(), R: new Set() }, mouthStates: new Set(),
                   irisSides: new Set(), browStates:{ L:new Set(), R:new Set() },openEyeHeights:{} };
    for (const layer of layers) {
      if (!layer.enabled) continue;
      if (layer.role === "eye" && (layer.state !== "open" || layer.visible)) this.model.eyeStates[layer.side].add(layer.state);
      if (layer.role === "eye" && layer.state === "open" && layer.visible) {
        this.model.openEyeHeights[layer.side]=Math.max(this.model.openEyeHeights[layer.side] ?? 0,layer.rect[3]);
      }
      if (layer.role === "iris" && layer.visible) this.model.irisSides.add(layer.side);
      if (layer.role === "mouth") this.model.mouthStates.add(layer.state);
      if (layer.role === "brow") this.model.browStates[layer.side].add(layer.state);
    }
  }

  draw(pose, view, width, height) {
    if (!this.model) return [];
    const bound = presentation(this.model, pose);
    const layers = selectLayers(this.model, pose);
    const gl = this.gl;
    if (gl) {
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.program);
      gl.bindVertexArray(this.array);
      gl.uniform2f(this.resolution, width, height);
      gl.activeTexture(gl.TEXTURE0);
      for (const part of layers) {
        for (let i = 0, j = 0; i < part.source.length; i += 2, j += 4) {
          const [x, y] = bound(part, part.source[i], part.source[i+1]);
          part.vertices[j] = x * view.s + view.x;
          part.vertices[j+1] = y * view.s + view.y;
        }
        gl.bufferData(gl.ARRAY_BUFFER, part.vertices, gl.DYNAMIC_DRAW);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.indices, gl.DYNAMIC_DRAW);
        gl.bindTexture(gl.TEXTURE_2D, part.gpu);
        gl.drawElements(gl.TRIANGLES, part.indices.length, gl.UNSIGNED_SHORT, 0);
      }
    } else {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, width, height);
      for (const part of layers) {
        const [x, y, w, h] = part.rect;
        const [x0,y0] = bound(part,x,y), [x1,y1] = bound(part,x+w,y), [x2,y2] = bound(part,x,y+h);
        this.ctx.setTransform((x1-x0)*view.s/w,(y1-y0)*view.s/w,(x2-x0)*view.s/h,(y2-y0)*view.s/h,
                              x0*view.s+view.x,y0*view.s+view.y);
        this.ctx.drawImage(part.image,0,0);
      }
    }
    return layers;
  }
}
