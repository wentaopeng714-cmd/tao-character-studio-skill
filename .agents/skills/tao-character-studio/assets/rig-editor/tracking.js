import { CameraFaceCapture } from "/face-capture.js";

const directory = "/tracking-runtime";
async function createDetector() {
  const {FilesetResolver, FaceLandmarker} = await import(directory+"/vision_bundle.mjs");
  const files = await FilesetResolver.forVisionTasks(directory+"/wasm");
  const create = delegate => FaceLandmarker.createFromOptions(files,{
    baseOptions:{modelAssetPath:directory+"/face_landmarker.task",delegate},
    runningMode:"VIDEO", numFaces:1, outputFaceBlendshapes:true, outputFacialTransformationMatrixes:true
  });
  try {
    return await create("GPU");
  } catch {
    return create("CPU");
  }
}

export function trackingControls(get, {prepare, frame, neutral}) {
  const video=get("camera-video"),toggle=get("camera-toggle"),status=get("camera-status");
  const mirrors=get("camera-mirror");
  const help = get("camera-help");
  let available=false;
  const availability=fetch("/api/tracking-config").then(r=>r.json()).catch(()=>({enabled:false}));
  const camera=new CameraFaceCapture({video,onState,createDetector});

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
    frame(true);
    camera.start();
  };

  mirrors.onchange=()=>{
    camera.mirror=mirrors.checked;
    video.classList.toggle("mirrored",mirrors.checked);
  };
  get("show-camera").onchange=event=>{get("camera-preview").hidden=!event.target.checked;};
  get("camera-calibrate").onclick=()=>camera.calibrate();
  addEventListener("pagehide",()=>{if(camera.phase!=="off") camera.stop();});

  return {
    get active(){return camera.phase!=="off";},
    stop(){if(camera.phase!=="off") camera.stop();},
    async modelChanged() {
      available=(await availability).enabled;
      toggle.disabled=false;
    },
    update(now){return camera.update(now);}
  };
}
