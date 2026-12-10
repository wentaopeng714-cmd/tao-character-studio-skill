"""Track one billable image job at a time on the local player."""
from threading import Lock, Thread
import uuid

from image_to_rig import create
from nano_banana import submit


class ImageJobs:
    def __init__(self, key):
        self.key = key
        self.jobs = {}
        self.lock = Lock()

    def schedule(self, raw, name, *, body_tracking=False):
        if not self.key:
            raise ValueError("这台本机播放器尚未配置 Nano Banana 3，不能为新图片拆件。")
        with self.lock:
            if any(row["status"] == "working" for row in self.jobs.values()):
                raise RuntimeError("有一张立绘正在生成，请等它完成后再上传。")
            while len(self.jobs) >= 3:
                del self.jobs[next(iter(self.jobs))]
            job_id = uuid.uuid4().hex
            self.jobs[job_id] = {"status":"working","phase":"检查立绘"}
        Thread(target=self._run, args=(job_id,raw,name,body_tracking),daemon=True).start()
        return job_id

    def stage(self, job_id, **fields):
        with self.lock:
            self.jobs[job_id].update(fields)

    def get(self, job_id):
        with self.lock:
            row = self.jobs.get(job_id)
            return dict(row) if row else None

    def _run(self, job_id, raw, name, body_tracking):
        try:
            rig = create(raw,name,lambda data:submit(data,self.key),
                         lambda label:self.stage(job_id,phase=label),body_tracking=body_tracking)
        except Exception as exc:
            self.stage(job_id,status="failed",error=str(exc))
        else:
            self.stage(job_id,status="complete",rig=rig)
