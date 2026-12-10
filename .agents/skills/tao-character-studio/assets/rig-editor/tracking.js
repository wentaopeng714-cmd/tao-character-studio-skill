import { CameraFaceCapture } from "/face-capture.js";
import { UpperBodyCapture } from "/body-capture.js";

const directory = "/tracking-runtime";
async function createDetector(kind) {
  const {FilesetResolver, FaceLandmarker, PoseLandmarker} = await import(directory+"/vision_bundle.mjs");
  const files = await FilesetResolver.forVisionTasks(directory+"/wasm");
  const face = kind==="face";
  const entry = face ? FaceLandmarker : PoseLandmarker;
  const create = delegate => entry.createFromOptions(files,{
    baseOptions:{modelAssetPath:directory+(face?"/face_landmarker.task":"/pose_landmarker.task"),delegate},
    runningMode:"VIDEO",
    ...(face ? {numFaces:1, outputFaceBlendshapes:true, outputFacialTransformationMatrixes:true}
             : {numPoses:1, minPoseDetectionConfidence:.52, minTrackingConfidence:.50})
  });
  try {
    return await create(face?"GPU":"CPU");
  } catch (error) {
    if (!face) throw error;
    return create("CPU");
  }
}

export function trackingControls(get, {prepare, frame, neutral}) {
  const video=get("camera-video"),toggle=get("camera-toggle"),status=get("camera-status");
  const bodyToggle=get("track-body"), mirrors=get("camera-mirror");
  const help = get("camera-help");
  let available=false, sides=[];
  const availability=fetch("/api/tracking-config").then(r=>r.json()).catch(()=>({enabled:false}));
  const body=new UpperBodyCapture(video,text=>{get("body-status").textContent=text;});
  const camera=new CameraFaceCapture({video,onState,createDetector:()=>createDetector("face")});

  function bodyMode() {
    if (camera.phase!=="active" || !bodyToggle.checked) {
      body.stop();
      get("body-status").textContent="";
      return;
    }
    frame(false);
    body.start(()=>createDetector("body"),sides);
  }
  function onState(state,reason) {
    const active = !["off","error"].includes(state);
    const pending = ["starting","loading"].includes(state);
    toggle.textContent = active ? (pending ? "取消开启" : "关闭摄像头") : "开启摄像头";
    toggle.setAttribute("aria-pressed",String(active));
    get("stage").dataset.camera = active ? "active" : "off";
    status.dataset.state=state;
    get("camera-controls").hidden=!active || pending;
    get("camera-preview").hidden=!active || pending || !get("show-camera").checked;
    get("camera-calibrate").disabled=state!=="tracking";
    get("gesture-wrap").hidden=active;

    const phrases = {
      off:["摄像头已关闭","画面仅在此浏览器处理。"],
      starting:["等待摄像头授权","请在浏览器弹窗中允许摄像头。"],
      loading:["加载本机面捕模型","首次加载需要几秒。"],
      searching:["寻找人脸","脸移入画面后，正视镜头并自然闭嘴。"],
      calibrating:["正在校准正脸","请保持自然表情。"],
      tracking:["实时跟随","转头、眨眼、张嘴或微笑，角色会跟着你。"],
      error:["摄像头启动失败",({
        NotAllowedError:"请在浏览器地址栏允许摄像头，再点击开启。",
        NotFoundError:"没有找到摄像头。接上设备后可以重试。",
        NotReadableError:"摄像头可能断开或被其他应用占用。",
        SecurityError:"请用 Chrome 打开本机的 localhost 地址。"
      })[reason] || "面捕模型加载失败。确认已安装本机面捕组件后重试。"]
    };
    [status.textContent,help.textContent]=phrases[state];
    if (!active) {
      body.stop();
      get("body-status").textContent="";
    } else if (state==="searching" && bodyToggle.checked && !body.state) {
      bodyMode();
    }
  }
  toggle.onclick=()=>{
    if (camera.phase!=="off") {
      camera.stop();
      neutral();
      return;
    }
    if (!available) {
      status.textContent="需要安装本机面捕组件";
      help.textContent="在 Skill 目录运行 python scripts/install_tracking.py 后刷新页面。";
      return;
    }
    if (!prepare()) return;
    frame(!bodyToggle.checked);
    camera.start();
  };

  bodyToggle.onchange=bodyMode;
  mirrors.onchange=()=>{
    camera.mirror=body.mirror=mirrors.checked;
    video.classList.toggle("mirrored",mirrors.checked);
    body.reset();
  };
  get("show-camera").onchange=event=>{get("camera-preview").hidden=!event.target.checked;};
  get("camera-calibrate").onclick=()=>{camera.calibrate();body.reset();};
  addEventListener("pagehide",()=>{if(camera.phase!=="off") camera.stop();});

  return {
    get active(){return camera.phase!=="off";},
    stop(){if(camera.phase!=="off") camera.stop();},
    async modelChanged(model) {
      sides=["L","R"].filter(side=>["shoulder","elbow","wrist"].every(joint=>model.anchors[joint+"_"+side]));
      bodyToggle.checked=sides.length>0;
      available=(await availability).enabled;
      toggle.disabled=false;
    },
    update(now){return {face:camera.update(now),body:body.update(now)};}
  };
}
