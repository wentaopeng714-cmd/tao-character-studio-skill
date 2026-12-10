# TAO 角色动画工作室 v0.2 对比

核对日期为 2026 年 12 月 10 日。以 v0.2 的 Git 提交 `fccec52` 为基准。对照范围是仓库说明、公开源码与发布帖。各项目未在同一张原画上做耗时、帧率和画质横评。

## 对照结论

**最明显的差距在于从命名图层自动生成一份可继续编辑的绑定。** TAO v0.2 的清单保存 PNG、位置、层序、状态和支点。用户已经能生成透明图层检查、可编辑 PSD、带配音的动作预览和视频封装。接下来需要把自动或半自动锚点提取、网格绑定、统一控制参数和手调结果汇入同一份可重用模型。

小满和花铃的本地项目都做过针对单角色的 WebGL2 工作室与面捕，GitHub 上的独立 Skill 可直接构建的是 Canvas 动作检查页。只有跨角色通用的部分才计入 Skill 的现有能力。Native Nano Banana 3 目前通过离线请求和回包解析，真实调用未测。

来源：[TAO v0.2 提交](https://github.com/wentaopeng714-cmd/tao-character-studio-skill/commit/fccec521983dcefb82b9e621848d775601983da9)

## 原帖的 Skill 与完整工程

| 环节 | TAO v0.2 | LangCore Live2D Studio | 差距 |
|---|---|---|---|
| 拆件与配准 | 有基础及约 45–50 层拆件表、分组提示词、PNG 检查和 PSD 回读。23 层与 41 层本地素材通过。 | 原帖展示经过实际生成与配准的 47 部件角色，附部件提取脚本、运行素材与配置。 | 用真实 Nano Banana 3 输出跑通从基准图到角色动作，增加眼口关键点偏移和局部单件重做证据。 |
| 头颈和五官变形 | Canvas 做小幅侧倾、位移和三态表情切换，头部支点由清单提供。 | WebGL2 上以贝塞尔网格表达连续形变，通过身体、颈部与头部的变形链共同驱动；眼白裁切虹膜与高光。 | 把每层的父级、三角网格、裁切关系和参数映射变成可保存数据。增加连续偏航和俯仰，而不是只有屏幕侧倾。 |
| 眼与嘴 | 睁眼、闭眼和三态嘴，口型随干声音量变化。 | 眼白、虹膜、高光和睫毛拆层；口腔、牙齿、舌头分别驱动，支持多种口部形态。 | 优先补眼白裁切与稳定的眼角轨迹。需要精细说话时接音素时间轴，补圆唇、唇角和开口之间的变化。 |
| 物理与面捕 | 简单发梢弹簧和饰品摆动。角色样例中的独立面捕模块还未变成通用入口。 | 多段摆链、头发与饰品跟随，以及本地 MediaPipe 面捕、滤波和参数面板。 | 同一套角色参数供浏览器、相机和离线渲染使用。再加可调的发根和发梢、面捕校准及真人或模拟验收。 |
| 编辑与交付 | 可交付可重开的 PSD、透明部件、离线动作检查页。MP4 工具接受已渲染的帧与混音。 | 提供移动与桌面可用的工作室、图层检查界面、参数调试与静态部署。 | 增加可拖拽校准和保存手调结果。让 Skill 产出一个可独立加载的角色包，再为作品版保留配音、字幕、镜头与视频交付。 |

来源：[原作者 X 帖](https://x.com/misakagogogo/status/2130546112713179347) · [LangCore Agent Skill](https://github.com/Misakago/langcore-live2d-studio/blob/main/.agents/skills/nb3-live2d-studio/SKILL.md) · [WebGL 变形实现](https://github.com/Misakago/langcore-live2d-studio/blob/main/src/engine/webglRenderer.ts)

## 近期 X 上的两个绑骨候选

### KomaRig

12 月 9 日有 X 发布帖。同样使用 Nano Banana 3，公开工程把图像入口、自动预估锚点、部件网格、弹簧和校准 UI 接在一起。源码中，视觉模型输出头、眼、嘴、颈和发根坐标；服务可回退默认锚点，用户可在画布上改。资产包保存部件深度、支点、头部跟随比例、物理权重与网格细分。它的长处是生成后可马上试动和纠偏，适合作为 TAO 的操作流程对照。这里讨论的是基于锚点与网格的 2.5D 绑定。加权全身骨架另看 Rev2D 或 PSD2Live。

来源：[KomaRig X 原帖](https://x.com/iamai_omni/status/2130515288827592842) · [GitHub 和资产包说明](https://github.com/haskaomni/koma-rig) · [锚点与拆件实现](https://github.com/haskaomni/koma-rig/blob/main/server/nanoBanana.ts) · [网格渲染实现](https://github.com/haskaomni/koma-rig/blob/main/src/engine/live2dRenderer.ts)

### LivLiv-R3-NB

同期发布的产品把 Nano Banana 3 与自有绑定服务连接，宣传从一张原画生成可动角色，再到 WorkSpace 细调眼、眉、嘴和饰品。60 秒、60 FPS 是发布方的说法，当前未做实测。官方组织的公开工程可查到播放器和舞台，不能据此认定 R3-NB 生成器也以相同方式开源。可以参考它从原画到动作编辑的操作路径。

来源：[LivLiv-R3-NB 发布帖](https://x.com/livliv_ai/status/2130591919608930664) · [LivLiv 公开仓库](https://github.com/livliv-dev) · [LivLiv 产品说明](https://livliv.ai/)

## 如果你说的是骨架和蒙皮

- **Iki** 更贴近本机浏览器的自动绑定需求。它从命名的 PSD 或 PNG 推断部件几何与变形器，可导出 `.iki`。已分层素材能在浏览器本地绑定。接入时要检查左右约定，TAO 以屏幕左右命名，Iki 以角色自身左右命名，两者需要转换。另需核对脸底与眼白蒙版，不能只批量重命名。来源：[Iki 的 PSD 导入和命名规范](https://github.com/zeikar/iki#auto-rig-layers-you-already-have)。
- **Rev2D** 和 **PSD2Live** 更能回答全身关节的问题。Rev2D 的格式包含骨骼、权重网格、IK 与参数关键形，同一个模型可以给编辑器、CLI 和 MCP 使用。PSD2Live 从分层 PSD 生成网格和变形器，能在画布上调肘膝、骨骼和权重，提供独立运行时。官方列出的桌面预编译包为 Windows。来源：[Rev2D 的绑定与格式](https://github.com/RevStudio/Rev2D) · [PSD2Live 的自动骨架和发布包](https://github.com/tsunehimatoi/psd2live)。
- **OctoRig Studio** 是这一周出现的另一个“自动绑骨”线索。它对 Blender 中的 3D 网格预测骨架与蒙皮权重，输入是三维模型，与 TAO 的分层立绘输入属于不同管线。来源：[OctoRig Studio](https://github.com/Octonove/octorig-studio) · [12 月 7 日报道](https://www.blendernation.com/2026/12/07/octorig-studio-an-open-source-unirig-blender-toolkit-for-body-and-facial-character-animation/)。

## 建议的验收顺序

1. 固定两份角色基准，先把额头、刘海、脸底和眼口差分用 Nano Banana 3 跑通。保存原始返回、叠图、问题位置和单件重做结果。层数由要演的动作决定。
2. 做一个“命名 PNG 或分层 PSD → 可调锚点 → 可加载模型”的入口。第一版交付头、颈、躯干、眉眼与嘴型，再加一段发梢。用同一个阅读器打开两份不同角色，没有代码特判才算泛化通过。
3. 用户有抬臂、屈肘、弯膝等要求时，加入独立关节、权重和 IK，用源图叠合及极限姿势检查漂移。待两个角色都稳定后再扩充面捕、动作时间轴与口型时序。

若复用 LangCore 的代码，检查 AGPL-3.0 的分发义务；它的原角色美术另有许可。可把 MIT 的 Iki 或 KomaRig 当作可替换的技术候选，继续保留 TAO 的角色验收、PSD 与成片流程。来源：[LangCore 代码及美术许可](https://github.com/Misakago/langcore-live2d-studio/blob/main/ASSETS_LICENSE.md)。
