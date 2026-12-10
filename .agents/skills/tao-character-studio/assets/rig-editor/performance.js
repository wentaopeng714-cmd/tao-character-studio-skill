// Each keyframe is [time in seconds, value]. The return pose is neutral.
const hold = (points, time) => {
  const next = points.findIndex(([end]) => end > time);
  if (next < 1) return next === 0 ? points[0][1] : points.at(-1)[1];
  const [start, from] = points[next-1];
  const [end, to] = points[next];
  const t = (time-start)/(end-start);
  return from + (to-from)*t*t*(3-2*t);
};

const read = (tracks, time) => Object.fromEntries(
  Object.entries(tracks).map(([name, points]) => [name, hold(points,time)])
);

export function gestureAt(config, name, time) {
  const clip = config.gestures[name];
  return clip ? read(clip, time) : {};
}

export function introAt(config, timeline, envelope, time) {
  const line = timeline.lines.find(({start,end}) => time >= start-.15 && time < end+.18);
  if (!line) return {};
  const {start,end,emotion,text} = line;
  const progress = Math.max(0, Math.min(1, (time-start+.15)/(end-start+.33)));
  const sampled = read(config.emotions[emotion] ?? config.emotions.hello, progress);
  if (time < start || time >= end) return sampled;
  const position = time*1000/envelope.hop_ms;
  const from = Math.floor(position);
  const fraction = position-from;
  const a = envelope.rms_normalized[from] ?? 0;
  const b = envelope.rms_normalized[from+1] ?? a;
  const volume = a + (b-a)*fraction;
  return { ...sampled, jaw:Math.min(1,Math.max(0,volume-.055)*1.6), caption:text };
}

export function idleBlink(time) {
  return hold([[0,0],[2.6,0],[2.685,1],[2.726,1],[2.88,0],[6.81,0],[6.9,1],[7.07,0]],time%8.9);
}
