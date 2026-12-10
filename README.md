# TAO 角色动画工作室 Skill

面向原创 2D 角色的拆件、PSD 和实时动作工作台。**v0.5** 支持从一张 JPG、PNG 或 WebP 拆件并自动绑骨，再直接开摄像头驱动角色的脸、躯干和可用的肩肘腕。分层 PSD 也可直接导入。锚点可以拖动校准，模型可以保存后重开。

- [Skill 入口](.agents/skills/tao-character-studio/SKILL.md)
- [使用说明和脚本入口](.agents/skills/tao-character-studio/README.md)
- [精细拆件规格](.agents/skills/tao-character-studio/references/layer-plan.md)
- [打开本机绑定台的步骤](.agents/skills/tao-character-studio/references/auto-rig.md)
- [绑定和面捕规范](.agents/skills/tao-character-studio/references/motion-and-face-tracking.md)
- [与原帖及自动绑骨项目的对比](COMPARISON.md)

把仓库作为 Antigravity 或 Codex 的项目打开即可找到工作区级 Skill。用 `scripts/install_tracking.py` 安装一次面捕模型后，摄像头画面在本机浏览器处理。新立绘的云端拆件需要可用的 `GEMINI_API_KEY`，现有分层角色的绑定与跟随可以离线使用。单图批次用模拟返回验证，Nano Banana 3 的真实出图仍需具备模型访问权限的账号实测。[启动、拆件与摄像头操作](.agents/skills/tao-character-studio/references/auto-rig.md)

此仓库收录 Skill 和通用工具，角色原画、PSD、音频和成片保存在各自项目。
