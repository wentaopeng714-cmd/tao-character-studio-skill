# 用 Nano Banana 3 拆件

## 选择入口

- Antigravity 优先使用内置图像子代理。产物保存在当前项目目录中，记录实际使用的服务及生成方式。能生成透明 PNG 时先打开文件确认真实 alpha，确认代理是否交付了分开的文件。服务说明见 [Antigravity 的 Nano Banana 3 公告](https://antigravity.google/blog/nano-banana-3/)。
- 用户要求 Python 批处理、可重跑的调用记录，或当前环境没有内置能力时，按授权和凭据使用 [Gemini Interactions API](https://aistudio.google.com/docs/image-generation#layer-decomposition)。官方分层入口是 `v1beta/interactions`，模型 ID 为 `gemini-nano-banana-3`。从环境变量读取密钥。复用旧项目的 `generateContent` 脚本前，先按当前文档更新请求和响应解析。
- 有透明成品时可直接导入并执行相同的验收。输出说明写明拆件来源。本地从原画提取和补绘的图层按实际方式记载。

## 小批量试验

锁定一张基准图后，让模型先交付刘海、补全额头的干净脸底与后发。复杂面部再单独生成左右眼、上下眼皮、连续的唇部状态。用同一张基准图和明确的遮挡边界约束每个请求。几种状态共用双眼内外角和两侧嘴角，透视、光向和画法应与原画一致。

可直接改写的提示词：

> 以所附已定稿立绘为唯一坐标基准。每个指定部件输出为单独 PNG，全画布原坐标、原比例、原视角。制作能在原位叠回的刘海，另做露出被刘海遮住额头的干净脸底，补全后发在耳后和颈后的部分。只在当前部件范围内补绘缺失纹理。保留原角色、线条、光向和肤色。记录返回的分层顺序，每个文件只含指定部件和它应有的透明区域。

Gemini API 文档给出的分层模式每次返回 3–6 个同画布图层，第一张是填补过的背景或底图，其余是透明前景。先按返回顺序留存，再用叠加图确认各文件对应关系。细分部件和互斥表情按需要分组追加。保留模型实际输出的尺寸；应当转换到交付尺寸时，让同一组做相同的缩放和平移并记录原始尺寸。

在分层模式下使用 PNG，并让 `response_format.background` 保持自动以保留底图差异。单件隔离可明确要求 `background: transparent`。用户明确指定纯品红时走独立扣色流程，检查白色衣服、眼睛高光和皮肤亮面，保留应有的半透明边缘。

## 交付前看这四点

- 中性合成能把原画的眼睛、鼻梁、衣领和头型对回去。
- 关闭眼睛时看不到残留虹膜，眼睫和眼皮沿原角色眼角运动。
- 三种嘴型共用唇角，口腔和牙齿在开口范围内。
- 最大预定转头时，发根、下颌、耳根、颈肩有足够的重叠和补绘。

## Python 接入

先离线查看本批的请求概要，再按用户选择提交。接口返回的所有 PNG 按顺序落盘，不在下载步骤里擅自重命名为部件。使用一个未占用的输出目录，保留 `plates.json` 和原始响应以便断点检查。

```bash
python scripts/nano_banana.py plan --image base.png --prompt assets/first-decomposition.txt --expected 4
python scripts/nano_banana.py run --image base.png --prompt assets/first-decomposition.txt --expected 4 --out parts/raw/hair-face-01
python scripts/inspect_layers.py batch parts/raw/hair-face-01 --out parts/checks/hair-face-01
```

相同输出已下载时，可用 `import-response --response response.json --expected 4 --out 新目录` 重新提取并验证。单部件用 `--mode isolate`。模型接口会收取服务侧费用；生成超时后查确认前一次状态，再决定是否重新发送。运行时只从指定环境变量取密钥。
