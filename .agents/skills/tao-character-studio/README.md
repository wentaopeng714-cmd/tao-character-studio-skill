# TAO 角色动画工作室 v0.5

把本文件夹放到项目的 `.agents/skills/`，将角色图片留在同一项目。Antigravity 可以通过内置图像子代理先做一组拆件；有 Gemini API 凭据时可走随包的 Python 入口。Python 工具使用 `requirements.txt` 中的依赖，视频封装另需 FFmpeg 和 ffprobe。

## 模块

| 文件 | 用途 |
|---|---|
| [SKILL.md](SKILL.md) | 六阶段的执行入口和交付标准 |
| [拆件表](references/layer-plan.md) | 基础角色与约 45–50 层精细绑定的拆件、顺序和补绘 |
| [图像生成](references/image-provider.md) | Antigravity、Gemini API、透明 PNG 与按批验收 |
| [配准与 PSD](references/registration-and-psd.md) | 画布坐标、层级、透明边和 PSD 读回 |
| [单图与 PSD 自动绑定](references/auto-rig.md) | 单图拆件、动作试演、锚点拖动、保存和重开 |
| [动作与面捕](references/motion-and-face-tracking.md) | 头颈、嘴型、眼白裁切、发梢和摄像头映射 |
| [音画与交付](references/audio-video-and-qa.md) | 配音、音量包络、配乐闪避、镜头、字幕和 MP4 |
| `scripts/` | 图像 API 接入、拆件检查、PSD 打包、离线动作预览和视频封装 |

## 单张立绘试跑

按 [绑定台步骤](references/auto-rig.md) 配置本机服务，上传一张单角色 JPG、PNG 或 WebP。自动绑定后可以开摄像头，实时驱动独立眨眼、张嘴、头部转动与上半身动作。手臂独立拆件通过检查后可编辑肩、肘、腕锚点。保存绑定后可以导出 PSD。已有 PSD 可直接导入。

## 精细拆件试跑

> 使用 tao-character-studio，读取项目中的角色图，保留原画姿态。先用 Nano Banana 3 验证刘海、补全额头后的脸底和后发能否在原位置叠回。检查 PNG 通道，交付原始分层和叠加对照。等这一组对齐后再细拆五官。

已有角色部件时可以直接从 `inspect_layers.py rig` 开始。生成的离线动作检查 HTML 可以验证闭眼、张嘴、歪头、近景和深色背景，也可加入配音。独立工作室按角色安装相应的网格绑定及面捕实现。 `export_video.py` 接受已渲染的连续 PNG 帧和最终混音。

小满的 23 层与花铃的 41 层在同一个播放器中完成了打开 PSD、动作试演与同步字幕验证。单图流程通过模拟返回验收了批次顺序、透明通道、错位拦截与 PSD 读回。真实 Nano Banana 3 出图仍待具备模型访问权限的账号检验。
