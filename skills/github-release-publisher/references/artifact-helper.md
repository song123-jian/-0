# 产物清单与完整下载校验

`scripts/release_artifacts.py` 只使用 Python 3 标准库。它生成通用辅助清单并读取完整下载流，不登录 GitHub，不上传、删除、发布或修改程序。

## 生成清单

在 Skill 根目录运行，路径和版本按项目替换：

```powershell
python scripts/release_artifacts.py create --release "v2.3.0" --output-dir "C:\build\release-check-v2.3.0" --artifact "Product-Desktop-2.3.exe=C:\build\Product.exe" --artifact "Product-Android-2.3.apk=C:\build\app-release.apk" --base-url "https://github.com/OWNER/DOWNLOAD-REPO/releases/download/v2.3.0/"
```

- `--artifact "公开资产名=本地路径"` 可重复，公开名必须与最终实际资产名完全一致；路径不会进入输出文件。不要使用含凭据或个人信息的资产名。
- `--base-url` 可省略，验证时再提供。参数必须是无认证信息、无查询串的 HTTPS 目录 URL；工具对资产名单独作 URL 编码。
- `--output-dir` 必须不存在，工具防覆盖创建。输出 `release-manifest.json` 与 `SHA256SUMS.txt`。相同输入字节、名称、release 和 URL 生成确定性内容。
- 默认拒绝零字节文件、大小写冲突的公开名和非普通文件。生成后不要修改产物；若发生变更，重新核验并使用新的输出目录。

辅助清单格式：

```json
{
  "schema_version": 1,
  "release": "v2.3.0",
  "artifacts": [
    {
      "name": "Product-Desktop-2.3.exe",
      "size": 123456,
      "sha256": "64位十六进制SHA-256",
      "url": "https://github.com/OWNER/DOWNLOAD-REPO/releases/download/v2.3.0/Product-Desktop-2.3.exe"
    }
  ]
}
```

这不是应用更新接口的规定格式。项目已有 `latest.json` 时按其真实 schema 定向更新，再分别验证；不要用示例字段替换现有协议。

## 校验公开下载

```powershell
python scripts/release_artifacts.py verify --manifest "C:\build\release-check-v2.3.0\release-manifest.json" --report "C:\build\release-verification-v2.3.0.json"
```

也可用 `--base-url` 覆盖所有资产 URL，便于上传后补充最终地址。报告路径必须不存在。工具匿名完整读取每个下载流，不落地保存二进制，核对 HTTP 200、大小及 SHA-256；拒绝 HEAD、部分响应和大小超限，任何资产失败均以非零退出。失败报告保存已完成检查及具体缺口；修正前提后用新报告路径重试。

`--timeout` 默认为 30 秒，表示网络连接及单次套接字读的超时，不是整个大文件的总下载时长。工具不自动重试。中断或无法写出报告不视为验收成功。

仅本地测试可使用 `--allow-local-http`，且只放行 `localhost`、`127.0.0.1`、`::1`。重定向目标也必须符合协议约束。正式公开验证使用 HTTPS；私有下载需使用项目认证工具单独验证，不能由本工具的匿名检查替代。

## 证据边界

- 完整 GET 校验成功只证明该 URL 返回的字节匹配清单，不证明程序功能、签名可信、源码可复建、仓库私有或该 Release 已成为 latest。
- 哈希清单必须来自已确认的本地产物，不能用待验证的远端内容反向充当预期值。
- 工具报告不记录认证信息或重定向后的临时签名 URL；公开资产名及预期哈希会进入报告。项目交接只保留必要证据。
