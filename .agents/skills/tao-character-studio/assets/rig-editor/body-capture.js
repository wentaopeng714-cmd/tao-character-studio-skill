import { bodySample, mapBody } from "/arm-motion.js";

export class UpperBodyCapture {
  constructor(video, viewState) {
    Object.assign(this,{video,viewState,detector:null,serial:0,mirror:true});
    this.reset();
  }

  reset() {
    this.base = null;
    this.spans = {};
    this.lastSeen = -Infinity;
    this.next = 0;
    this.videoTime = -1;
    this.value = null;
    this.state = "";
  }

  status(text) {
    if (this.state===text) return;
    this.state=text;
    this.viewState(text);
  }

  stop() {
    this.serial++;
    this.detector?.close();
    this.detector=null;
    this.reset();
  }

  async start(factory, sides) {
    this.stop();
    const serial=this.serial;
    this.status("正在载入上半身追踪…");
    try {
      const detector=await factory();
      if (serial!==this.serial) {
        detector.close();
        return;
      }
      this.detector=detector;
      this.sides=sides;
      this.status("把肩、肘和手腕放进画面，先自然放下双臂。");
    } catch {
      if (serial===this.serial) this.status("上半身追踪未能加载，面部可继续跟随。");
    }
  }

  update(now) {
    if (!this.detector) return null;
    const {video}=this;
    if (video.readyState>=2 && video.currentTime!==this.videoTime && now>=this.next) {
      this.videoTime=video.currentTime;
      this.next=now+70;
      try {
        const points=this.detector.detectForVideo(video,now).landmarks?.[0];
        const sample=bodySample(points,video.videoWidth,video.videoHeight,this.mirror);
        if (sample) {
          this.base ??= sample;
          for (const [side,arm] of Object.entries(sample.arms)) {
            this.base.arms[side] ??= arm;
          }
          this.lastSeen=now;
          this.value=mapBody(sample,this.base);
          const count=this.sides.filter(side=>this.value.arms[side]).length;
          this.status(count ? `肩与手臂跟随 · ${count}/${this.sides.length} 条手臂在画面内` :
            this.sides.length ? "躯干跟随中。请把肘和手腕移入画面。" : "躯干跟随中。");
        }
      } catch {
        this.stop();
        this.status("上半身识别已停止，面部可继续跟随。");
      }
    }
    if (this.value && now-this.lastSeen>295) {
      this.value=null;
      this.status("肩部离开画面，身体回到原始站姿。");
    }
    return this.value;
  }
}
