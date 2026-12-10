# TAO 角色动画工作室 v0.3

把本文件夹放到项目的 `.agents/skills/`，将角色图片留在同一项目。Antigravity 可以通过内置图像子代理先做一组拆件；有 Gemini API 凭据时可走随包的 Python 入口。Python 工具使用 `requirements.txt` 中的依赖，视频封装另需 FFmpeg 和 ffprobe。

## 模块

| 文件 | 用途 |
|---|---|
| [SKILL.md](SKILL.md) | 六阶段的执行入口和交付标准 |
| [拆件表](references/layer-plan.md) | 基础角色与约 45–50 层精细绑定的拆件、顺序和补绘 |
| [图像生成](references/image-provider.md) | Antigravity、Gemini API、透明 PNG 与按批验收 |
| [配准与 PSD](references/registration-and-psd.md) | 画布坐标、层级、透明边和 PSD 读回 |
| [PSD 自动绑定](references/auto-rig.md) | 导入、锚点拖动、保存并重开，统一的 WebGL2 播放器 |
| [动作与面捕](references/motion-and-face-tracking.md) | 头颈、嘴型、眼白裁切、发梢和摄像头映射 |
| [音画与交付](references/audio-video-and-qa.md) | 配音、音量包络、配乐闪避、镜头、字幕和 MP4 |
| `scripts/` | 图像 API 接入、拆件检查、PSD 打包、离线动作预览和视频封装 |

## 首次试跑

> 使用 tao-character-studio，读取项目中的角色图，保留原画姿态。先用 Nano Banana 3 验证刘海、补全额头后的脸底和后发能否在原位置叠回。检查 PNG 通道，交付原始分层和叠加对照。等这一组对齐后再细拆五官。

已有角色部件时可以直接从 `inspect_layers.py rig` 开始。生成的离线动作检查 HTML 可以验证闭眼、张嘴、歪头、近景和深色背景，也可加入配音。独立工作室按角色安装相应的网格绑定及面捕实现。 `export_video.py` 接受已渲染的连续 PNG 帧和最终混音。

v0.2 用小满的 23 层与花铃的 41 层测试了 PSD 合成读回。花铃 HTML 实际测试了面部近景、深色背景、闭眼、张嘴、歪头和同步字幕。Nano Banana 3 入口按官方文档实现，当前验证范围为请求概要与模拟返回解析，真实图像调用待用你的账号试验。
