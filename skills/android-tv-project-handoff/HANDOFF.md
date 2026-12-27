# Android TV 项目交接 Skill｜项目交接

## 当前状态

`android-tv-project-handoff` 已安装在 Codex 用户级 Skills 目录；[使用说明](SKILL.md)与[界面元数据](agents/openai.yaml)已通过本机加载检查。详细证据见[测试交接](TEST_HANDOFF.md)。本轮只交付 Skill，未修改原项目、APK、测试设备或远端仓库。

## 关键决策

- 沿用已创建的 Skill 目录。早期向 Windows 批处理入口传标准输入或补丁参数未写入；核实底层要求后，改用直接传递 Unicode 参数的原生补丁入口。初始化工具写出的非 UTF-8 界面模板使用 UTF-8 模式重新生成，保留原换行风格。
- 将流程集中到 `SKILL.md`，不绑定原项目路径、网址、设备、账号及构建版本，不额外引入执行脚本。用实际画面和进度作为播放证据，将手机与实体电视验收分开；只按授权范围写入、安装和发布。

## 使用与迁移

在 Codex 中发出：`用 $android-tv-project-handoff 只读检查当前 Android TV 项目，列出换电脑所需的构建和真机补验步骤。` 本地 Skill 不随 Android 工程仓库迁移；换电脑时复制整个 Skill 目录到新电脑的 Codex 用户级 Skills 目录，再核对是否出现同名入口。实际构建和真机播放留给目标 Android 项目的后续任务，不是本 Skill 安装验收的一部分。
