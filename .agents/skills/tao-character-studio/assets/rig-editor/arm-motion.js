const clamp = (value,lo,hi) => Math.max(lo,Math.min(hi,value));
const ease = value => {const t=clamp(value,0,1);return t*t*(3-2*t);};
const angle = (x,y) => Math.atan2(y,x);
const signedAngle = a => Math.atan2(Math.sin(a),Math.cos(a));

export function makeUpperBody(model, pose) {
  const {anchors:a} = model;
  const faceW = model.faceRect[2], faceH = model.faceRect[3];
  const torsoWidth = Math.abs((a.shoulder_R?.x ?? 0)-(a.shoulder_L?.x ?? 0)) || faceW*1.25;
  const shoulderHeight = (a.neck.y+a.head.y)*.5 + faceH*.34;
  const upperRoll = pose.bodyRoll ?? 0;
  const moveTorso = (x,y) => {
    const inset = ease((a.torso.y+faceH*.5-y)/Math.max(faceH,a.torso.y-shoulderHeight+faceH*.5));
    const turn = upperRoll*inset;
    const rx = x-a.torso.x, ry = y-a.torso.y;
    return [
      x + (pose.bodyX ?? 0)*torsoWidth*.34*inset + rx*(Math.cos(turn)-1) - ry*Math.sin(turn),
      y + (pose.bodyY ?? 0)*faceH*.17*inset + rx*Math.sin(turn) + ry*(Math.cos(turn)-1)
    ];
  };
  const arm = {};
  for (const side of ["L","R"]) {
    const shoulder = a["shoulder_"+side], elbow = a["elbow_"+side], wrist = a["wrist_"+side];
    if (shoulder && elbow && wrist) {
      arm[side] = chain(shoulder,elbow,wrist,pose.arms?.[side],moveTorso,upperRoll,faceH);
    }
  }
  return {moveTorso, arm};
}

function rotation(source, target, radians) {
  const c=Math.cos(radians),s=Math.sin(radians);
  return (x,y) => [target[0]+(x-source.x)*c-(y-source.y)*s,target[1]+(x-source.x)*s+(y-source.y)*c];
}

function chain(shoulder,elbow,wrist,motion,torso,roll,faceHeight) {
  const ax=elbow.x-shoulder.x,ay=elbow.y-shoulder.y;
  const bx=wrist.x-elbow.x,by=wrist.y-elbow.y;
  const upperLength=Math.hypot(ax,ay), foreLength=Math.hypot(bx,by);
  if (Math.min(upperLength,foreLength)<1) return torso;
  const attach=torso(shoulder.x,shoulder.y);
  attach[1]+=(motion?.lift ?? 0)*faceHeight*.12;
  const upper=motion?.upper ?? 0, fore=motion?.fore ?? 0;
  const hand=motion?.hand ?? fore;
  const r0=rotation(shoulder,attach,upper+roll);
  const r1=rotation(elbow,r0(elbow.x,elbow.y),fore+roll);
  const r2=rotation(wrist,r1(wrist.x,wrist.y),hand+roll);
  const hinge=(x,y,joint,inX,inY,outX,outY,radius) => {
    let nx=inX+outX,ny=inY+outY;
    let mag=Math.hypot(nx,ny);
    if (mag<.12) {nx=inX;ny=inY;mag=1;}
    return ease(.5+((x-joint.x)*nx+(y-joint.y)*ny)/(2*radius*mag));
  };
  const seam=Math.max(2,Math.min(upperLength,foreLength)*.21);
  return (x,y,role) => {
    if (role==="upper_arm") return r0(x,y);
    if (role==="forearm") return r1(x,y);
    if (role==="hand") return r2(x,y);
    const nearElbow=hinge(x,y,elbow,ax/upperLength,ay/upperLength,bx/foreLength,by/foreLength,seam);
    const nearWrist=hinge(x,y,wrist,bx/foreLength,by/foreLength,bx/foreLength,by/foreLength,seam);
    const p=r0(x,y), q=r1(x,y), r=r2(x,y);
    return p.map((value,i) => (value*(1-nearElbow)+q[i]*nearElbow)*(1-nearWrist)+r[i]*nearWrist);
  };
}

export function bodySample(points, videoWidth, videoHeight, mirror) {
  if (!points || !videoWidth || !videoHeight) return null;
  const seen = p => p && p.visibility >= .56 && p.x > -.03 && p.y > -.03 && p.x < 1.03 && p.y < 1.03;
  if (!seen(points[11]) || !seen(points[12])) return null;
  const p = index => ({x:(mirror ? 1-points[index].x : points[index].x)*videoWidth,
                       y:points[index].y*videoHeight});
  const left = mirror ? 11 : 12, right = mirror ? 12 : 11;
  const a=p(left),b=p(right);
  const width=Math.hypot(b.x-a.x,b.y-a.y);
  if (width<videoWidth*.07) return null;
  const result = {x:(a.x+b.x)/2,y:(a.y+b.y)/2,width,roll:angle(b.x-a.x,b.y-a.y),arms:{}};
  for (const [side,index] of [["L",left],["R",right]]) {
    if (![index+2,index+4].every(id=>seen(points[id]))) continue;
    const shoulder=p(index),elbow=p(index+2),wrist=p(index+4);
    if (Math.min(Math.hypot(elbow.x-shoulder.x,elbow.y-shoulder.y),
                 Math.hypot(wrist.x-elbow.x,wrist.y-elbow.y)) < width*.13) continue;
    const upper=angle(elbow.x-shoulder.x,elbow.y-shoulder.y);
    const fore=angle(wrist.x-elbow.x,wrist.y-elbow.y);
    // The pose model's index point provides palm direction only when reliable.
    const indexPoint=index+8;
    const finger=seen(points[indexPoint]) ? p(indexPoint) : wrist;
    const hand = Math.hypot(finger.x-wrist.x,finger.y-wrist.y)>width*.08
       ? angle(finger.x-wrist.x,finger.y-wrist.y) : null;
    result.arms[side]={upper,fore,hand,y:shoulder.y-result.y};
  }
  return result;
}

export function mapBody(input, neutral) {
  const width = neutral.width;
  const roll = clamp(signedAngle(input.roll-neutral.roll),-.22,.22);
  const result = {
    bodyX:clamp((input.x-neutral.x)/width,-.6,.6),
    bodyY:clamp((input.y-neutral.y)/width,-.7,.7), bodyRoll:roll, arms:{}
  };
  for (const side of ["L","R"]) {
    const arm=input.arms[side], rest=neutral.arms[side];
    if (!arm || !rest) continue;
    const upper=clamp(signedAngle(arm.upper-rest.upper-roll),-2.18,2.18);
    const fore=clamp(signedAngle(arm.fore-rest.fore-roll),-2.65,2.65);
    const hand=arm.hand===null || rest.hand===null ? fore :
      fore+clamp(signedAngle((arm.hand-arm.fore)-(rest.hand-rest.fore)),-.65,.65);
    result.arms[side]={upper,fore,hand,lift:clamp((arm.y-rest.y)/width,-.65,.65)};
  }
  return result;
}
