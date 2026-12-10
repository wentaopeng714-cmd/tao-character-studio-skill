# 从单图或 PSD 自动绑定，再手动校准

## 打开本机绑定台

在仓库根目录运行以下命令。

```bash
cd .agents/skills/tao-character-studio
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/serve_rig.py
```

打开绑定台。服务只监听回环地址。导入 PSD 和打开已保存的模型在本机进行，纹理和坐标保存在导出的模型文件里。[绑定台](http://127.0.0.1:8785/)

## 上传一张立绘

在运行服务的环境设置 `GEMINI_API_KEY`，并使用 `.venv/bin/python scripts/serve_rig.py --gemini` 启动。支持单角色 JPG、PNG 和 WebP，边长 128–4096 像素，文件不超过 15 MB。

1. 点「上传立绘」或把图片拖到舞台，先在本机看到原画。
2. 点「开始拆件」后，工作台把图片提交到 Google Gemini。它最多生成三批 PNG，依次检查头颈、眼睛开闭和三态口型。每批使用同一张参考画布。模型可能收取 API 费用。
3. 校验通过后自动进入动作试演。用「看原画」核查角色还原，打开面部近景查看眼、嘴和下颌。锚点可调整后保存。返回为空、比例改变、部件错位或像素差过大时，界面会反馈哪一步失败。

首次试跑可以从正面或轻微侧脸、五官可见的单人立绘开始。复杂遮挡和强侧脸要特别检查还原和回弹。小满、花铃本地样例来自已有分层 PSD。单图入口已用模拟返回测试，Nano Banana 3 的实际出图差异待实测。[Google 原生分层文档](https://aistudio.google.com/docs/image-generation#layer-decomposition)

## 导入、试动、保存

1. 点击「导入 PSD」，或者把分层文件拖到舞台。绑定台保留图层顺序、可见性和原画布位置，识别脸底、颈、身体、眼、虹膜、嘴、发束和常见配件。打开「导入检查」查看无法识别的图层及推测的锚点。
2. 在「锚点校准」中拖动彩色点。面板可直接输入原画布的像素坐标。选中近景可检查眼、嘴、发根，深色背景用来查透明边。点「恢复自动」可返回本次导入时的坐标。
3. 在「动作试演」里点打招呼、侧耳听、笑一下或眨眼，检查视线、表情、头颈连接和发梢回弹。可用滑块停在某个姿势。检查头落回中性后部件能叠回原位。
4. 点击「保存绑定」导出 `.tao-rig.json`。从「打开模型」重新导入，查看之前的手调坐标能否恢复。保存文件含纹理、图层、网格规格、锚点及父级关系，用同一个播放器打开不同角色。

PSD 需要有区分清楚的部件。比如 `head_face` / `脸部`、`neck` / `脖子`、`eye_L_open`、`eye_L_closed`、`mouth_closed`、`mouth_half`、`mouth_wide`、`hair_lock_R`。左右按画面两侧判断。同一侧的隐藏差分仍保留，动画对应状态时才会显示。将不会运动的背景、署名放独立层。中性脸底应补全五官下方和刘海遮住的区域。

## 批处理

```bash
python scripts/bind_psd.py path/to/character.psd --name "角色名" --out path/to/character.tao-rig.json
python scripts/serve_rig.py --sample "角色 A=path/to/a.psd" --sample "角色 B=path/to/b.psd"
python scripts/image_to_rig.py path/to/photo.png --out path/to/character.tao-rig.json
python scripts/pack_psd.py --rig path/to/character.tao-rig.json --out path/to/psd-output
```

传入 `--sample` 后，角色切换按钮会显示在舞台上方。用同样的 `角色名=路径` 格式指定 `--sample-reference` 可启用原画对照，同时指定 `--sample-audio`、`--sample-timeline` 和 `--sample-envelope` 可启用自我介绍。播放器用实际音频时钟读取字幕和音量包络。动作关键帧、镜头幅度和弹簧参数见 `assets/rig-editor/performance-config.json`。

PSD 转换会生成 `character.psd`、中性合成图和读回报告。可动锚点保存于 `.tao-rig.json`。

## 当前范围

绑定台为 2.5D 立绘绑定头、颈、身体、眼、嘴和发束。锚点来自图层名称和 Alpha 轮廓。它保留原画姿势，适合小幅转头和表情试演。生成批次提供五官和后发被盖住的区域。单图模型中的眼白与虹膜通常在同一层，精细视线需要独立的虹膜层。透明组、像素蒙版和按组隐藏的差分经过测试。依赖复杂图层混合、调整层或效果的 PSD 应先烘焙有关部件。导入检查会标记未识别层、略过层和特殊混合层。

像素尺寸上限 4096×4096，单 PSD 上传上限 100 MB。WebGL2 模式显示真实三角网格，Canvas 2D 回退使用分层仿射变换。绑定台提供指针和滑块动作。摄像头面捕、全身四肢加权 IK、配音渲染分别使用相应工作室或成片流程。

交互参考了 [KomaRig](https://github.com/haskaomni/koma-rig) 的自动锚点、拖拽校准和模型保存流程。TAO 的 PSD 导入、数据格式、界面和网格实现为独立代码。

## 本地回归

在装有依赖的环境中运行 `python -m unittest discover -s tests`，检查 PSD 导入、单图模拟响应、配准校验和 PSD 导出。运行 `node tests/test_renderer.mjs` 和 `node tests/test_performance.mjs` 检查网格变形、动作收势、眨眼和音频时间轴。
