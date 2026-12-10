// MediaPipe's raw transform is row-major. Camera input is unmirrored.
const faceLimit = (value, min = -1, max = 1) => Math.max(min, Math.min(max, value));
const deadband = (value, margin) => Math.sign(value) * Math.max(0, Math.abs(value) - margin);
export const expressionChannels = ["smileL","smileR","frownL","frownR","browL","browR",
                                   "wideL","wideR","squintL","squintR","round","press"];

function readFace(result) {
  const matrix = result.facialTransformationMatrixes?.[0]?.data;
  if (!result.faceLandmarks?.[0]?.length || !matrix || matrix.length < 16) return null;
  const scores = Object.fromEntries((result.faceBlendshapes?.[0]?.categories ?? [])
    .map(({categoryName, score}) => [categoryName,score]));
  const get = name => scores[name] ?? 0;
  const average = key => (get(key+"Left") + get(key+"Right")) / 2;
  const horizontal = Math.hypot(matrix[0],matrix[4]);
  const degrees = 180/Math.PI;
  const features = {};
  for (const side of ["Left","Right"]) {
    features["smile"+side] = get("mouthSmile"+side);
    features["frown"+side] = get("mouthFrown"+side);
    features["brow"+side] = .48*get("browInnerUp") + .68*get("browOuterUp"+side) - .91*get("browDown"+side);
    features["wide"+side] = get("eyeWide"+side);
    features["squint"+side] = get("eyeSquint"+side);
  }
  return {
    yaw: Math.atan2(-matrix[8],horizontal)*degrees,
    pitch: Math.atan2(matrix[9],matrix[10])*degrees,
    roll: Math.atan2(matrix[4],matrix[0])*degrees,
    jaw: get("jawOpen"),
    blinkLeft: get("eyeBlinkLeft"),
    blinkRight: get("eyeBlinkRight"),
    ...features,
    round: Math.max(get("mouthPucker"),get("mouthFunnel")),
    press: average("mouthPress"),
    gaze: ((get("eyeLookOutRight")-get("eyeLookInRight"))+
           (get("eyeLookInLeft")-get("eyeLookOutLeft")))*.5,
    gazeY: average("eyeLookUp")-average("eyeLookDown")
  };
}

export function mapFace(raw, neutral, mirror) {
  const direction = mirror ? -1 : 1;
  // Screen left corresponds to the user's anatomical left in a mirror.
  const blink = side => faceLimit((raw["blink"+side]-.10)*1.65,0,1);
  const relative = (channel,margin,gain) => faceLimit(deadband((raw[channel] ?? 0)-(neutral[channel] ?? 0),margin)*gain);
  const positive = (channel,margin,gain) => Math.max(0,relative(channel,margin,gain));
  const features = {};
  for (const [screen,side] of [["L", mirror ? "Left" : "Right"],["R",mirror ? "Right" : "Left"]]) {
    features["smile"+screen] = positive("smile"+side,.033,2.7);
    features["frown"+screen] = positive("frown"+side,.043,3.25);
    features["brow"+screen] = relative("brow"+side,.029,2.65);
    features["wide"+screen] = positive("wide"+side,.037,2.9);
    features["squint"+screen] = positive("squint"+side,.064,2.2);
  }
  return {
    yaw: faceLimit(direction*deadband(raw.yaw-neutral.yaw,1.1)/24),
    pitch: faceLimit(-deadband(raw.pitch-neutral.pitch,1.0)/20),
    roll: faceLimit(direction*deadband(raw.roll-neutral.roll,.9)/16),
    jaw: faceLimit((raw.jaw-neutral.jaw-.035)*2.55,0,1),
    blinkL: blink(mirror ? "Left" : "Right"),
    blinkR: blink(mirror ? "Right" : "Left"),
    ...features,
    round: positive("round",.055,2.75),
    press: positive("press",.067,2.9),
    gaze: faceLimit(direction*deadband(raw.gaze-neutral.gaze,.022)*2.35),
    gazeY: faceLimit(deadband(raw.gazeY-neutral.gazeY,.033)*1.65),
  };
}

class CameraFaceCapture {
  constructor({video,onState,createDetector,mediaDevices = globalThis.navigator?.mediaDevices}) {
    Object.assign(this,{video,onState,createDetector,mediaDevices});
    this.session = 0;
    this.phase = "off";
    this.mirror = true;
    this.resetTracking();
  }

  resetTracking() {
    this.raw = null;
    this.neutral = null;
    this.frames = [];
    this.lastVideo = -1;
    this.lastSample = -Infinity;
    this.lastSeen = -Infinity;
    this.latest = null;
    this.waiting = true;
  }

  async start() {
    if (this.phase !== "off") return;
    const id = ++this.session;
    this.phase = "starting";
    this.resetTracking();
    this.onState("starting");
    try {
      if (!this.mediaDevices?.getUserMedia) throw Object.assign(new Error(),{name:"SecurityError"});
      const stream = await this.mediaDevices.getUserMedia({
        video:{facingMode:"user",width:{ideal:480},height:{ideal:360},frameRate:{ideal:30}},
        audio:false
      });
      if (id !== this.session) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      this.stream = stream;
      for (const track of stream.getVideoTracks()) track.addEventListener("ended",()=>{
        if (id === this.session) this.stop("error","NotReadableError");
      },{once:true});
      this.video.srcObject = stream;
      this.onState("loading");
      await this.video.play();
      if (id !== this.session) return;
      const detector = await this.createDetector();
      if (id !== this.session) {
        detector.close();
        return;
      }
      this.detector = detector;
      this.phase = "active";
      this.onState("searching");
    } catch (error) {
      if (id === this.session) this.stop("error",error.name);
    }
  }

  stop(state = "off", reason = "") {
    this.session++;
    this.phase = "off";
    this.stream?.getTracks().forEach(track=>track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.detector?.close();
    this.detector = null;
    this.resetTracking();
    this.onState(state,reason);
  }

  calibrate() {
    if (!this.raw) return;
    this.frames = [];
    this.neutral = null;
    this.latest = null;
    this.onState("calibrating");
  }

  update(now) {
    if (this.phase !== "active") return null;
    if (now-this.lastSample >= 33 && this.video.readyState >= 2 && this.video.currentTime !== this.lastVideo) {
      this.lastVideo = this.video.currentTime;
      this.lastSample = now;
      try {
        this.raw = readFace(this.detector.detectForVideo(this.video,now));
        if (this.raw) {
          if (!this.neutral) {
            if (!this.frames.length) this.onState("calibrating");
            this.frames.push(this.raw);
            if (this.frames.length >= 9) {
              this.neutral = Object.fromEntries(Object.keys(this.raw).map(key=>[
                key,this.frames.reduce((sum,frame)=>sum+frame[key],0)/this.frames.length
              ]));
              this.frames = [];
            }
          }
          if (this.neutral) {
            if (this.waiting || !this.latest) this.onState("tracking");
            this.latest = mapFace(this.raw,this.neutral,this.mirror);
            this.waiting = false;
            this.lastSeen = now;
          }
        } else if (!this.neutral) {
          if (this.frames.length) this.onState("searching");
          this.frames = [];
        }
      } catch (error) {
        this.stop("error",error.name);
      }
    }
    if (this.latest && now-this.lastSeen > 260) {
      this.latest = null;
      this.raw = null;
      this.waiting = true;
      this.onState("searching");
    }
    return this.latest;
  }
}

export { CameraFaceCapture };
