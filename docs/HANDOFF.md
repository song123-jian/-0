# Scodex 1.3.214 项目交接

本树保留 Windows 桌面源码、开发测试、锁文件和明确的构建资源。实际安装数据、历史测试报告、缓存和旧构建在发行源码范围之外。外层便携 EXE 作为版本发行资产交付。

| 内容 | 位置或行为 |
| --- | --- |
| 源码和应用版本 | 1.3.214，Electron 45.0.0 |
| 用户入口 | [Windows x64 便携发行](https://github.com/song123-jian/-0/releases/tag/v1.3.214) |
| 工具 | 内置 Node.js、Python 和 pip，按系统 PATH 发现 Git |
| 恢复构建 | [构建输入](BUILD_INPUTS.md) |
| 回退 | 通过历史发行标签选择旧包。保留现有用户资料后再切换程序。 |
| 证据与限制 | [发行校验信息](RELEASE.json)和[测试交接](TEST_HANDOFF.md) |
