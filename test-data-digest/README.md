# Agent 测试数据精简包

完整测试数据目录共 **47,850 个文件 / 15.9 GB**，不适合直接放入 GitHub。

这里采用“**指针 + 清单 + 脚本**”的结构：

```text
GitHub                → manifest.json / 脚本 / 摘要
Hugging Face Dataset  → 原始字节（建议 private）
ModelScope（可选）     → 同一份数据的镜像
```

GitHub 不存原始字节，只存可审计的指针和校验信息。

## 目录

```text
test-data-digest/
├── manifest.json            # 指针 + 每个文件的路径/大小/sha256
├── MANIFEST.csv             # 所有人可读的 CSV 索引
├── manifest-summary.json    # 文件数/大小/分类统计
├── scripts/
│   ├── fetch_data.py        # 按 revision 下载并校验
│   ├── verify_data.py       # 校验本地数据
│   └── build_manifest.py    # 从本地目录重建 manifest
└── summaries/               # 各测试方向的聚合结果
```

## 快速开始

### 1. 设置 HF 仓库和 revision

先创建 HF dataset（建议 private）：

```bash
hf auth login
hf repos create Lao0118/agent-test-data --type dataset --private
```

上传完整目录：

```bash
hf upload Lao0118/agent-test-data "C:\Users\潘旭忠\Desktop\Agent测试总库" . --type dataset --private
```

拿到该次上传的 **commit sha**，写进 `manifest.json`：

```json
{
  "sources": {
    "huggingface": {
      "repo": "<your-name>/agent-test-data",
      "repo_type": "dataset",
      "revision": "<commit-sha>"
    }
  }
}
```

不要只写 `main`。tag 可能移动，commit sha 不会。

当前钉死的 revision：

```text
549c00daa2c140e7a6337aada87bc93d075c7e88
```

### 2. 下载并校验

```bash
export HF_TOKEN=...          # Windows: $env:HF_TOKEN="..."
python scripts/fetch_data.py --manifest manifest.json --dest data/raw
python scripts/verify_data.py --manifest manifest.json --data data/raw
```

脚本会：

```text
已存在且 sha256 正确 → 跳过
sha256 不对 → 重下
下载中断 → .part 续传
每个文件下完 → 校验大小和 sha256
```

### 3. 只校验，不下载

```bash
python scripts/verify_data.py --manifest manifest.json --data data/raw
```

## manifest 结构

```json
{
  "schema_version": 1,
  "dataset": "agent-test-data",
  "version": "2026.12.03",
  "sources": {
    "huggingface": {
      "repo": "Lao0118/agent-test-data",
      "repo_type": "dataset",
      "revision": "<commit-sha>"
    }
  },
  "stats": { "files": 47850, "bytes": 17089470269 },
  "files": [
    {
      "path": "Agent拟人化功能测试数据与说明/...",
      "bytes": 12345,
      "sha256": "...",
      "category": "拟人化"
    }
  ]
}
```

## 摘要

| 方向 | 关键结果 |
| --- | --- |
| 拟人化 | 15 人五维评分，均分 8.80/10（见 human_likeness_15.csv） |
| 传话 | 老板→员工 156/160，老板→群聊 156/160；定时 50/50；附件基础 100/100 |
| QQ 署名传话 · 2026 年 12 月 | 模拟收件箱复测旧错例 **165/165**。新指令中，老板发员工 **93/100**、老板发群 **92/100**、员工发老板 **98/100**。285 条送达消息均署名正确、业务正文无遗漏，2 条群消息多带了给助手的交代。[复测报告](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/549c00daa2c140e7a6337aada87bc93d075c7e88/Agent%E4%BC%A0%E8%AF%9D%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/07%20QQ%E7%BD%B2%E5%90%8D%E4%BC%A0%E8%AF%9D/QQ%E7%BD%B2%E5%90%8D%E4%BC%A0%E8%AF%9D%E5%A4%8D%E6%B5%8B%E6%8A%A5%E5%91%8A.html) · [逐条收件与判定](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/549c00daa2c140e7a6337aada87bc93d075c7e88/Agent%E4%BC%A0%E8%AF%9D%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/07%20QQ%E7%BD%B2%E5%90%8D%E4%BC%A0%E8%AF%9D/465%E6%9D%A1%E6%94%B6%E4%BB%B6%E4%B8%8E%E5%88%A4%E5%AE%9A.jsonl) |
| 上下文容量 | 5k/10k/20k 各 1,000 题；reviewed 2,889/3,000 = 96.3% |
| 长期对话记忆 | 全量自动判对 **328/500（65.6%）**。全部 30 道用户偏好原题复测由 11 题提高到 14 题，7 题由错转对、4 题由对转错。[六类成绩](summaries/context_capacity.json) · [全量逐题评分](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/c4bc98e8807b42b23ba439cb36fb6d091afe91dd/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE/LongMemEval-S%E5%85%A8%E9%87%8F500%E9%A2%98%E9%80%90%E9%A2%98%E8%AF%84%E5%88%86.jsonl) · [偏好逐题对照](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/c4bc98e8807b42b23ba439cb36fb6d091afe91dd/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE/LongMemEval-S%E7%94%A8%E6%88%B7%E5%81%8F%E5%A5%BD30%E9%A2%98%E9%80%90%E9%A2%98%E5%AF%B9%E7%85%A7.jsonl) · [Word 报告](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/c4bc98e8807b42b23ba439cb36fb6d091afe91dd/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E4%B8%8A%E4%B8%8B%E6%96%87%E5%AE%B9%E9%87%8F%E6%B5%8B%E8%AF%95%E6%8A%A5%E5%91%8A.docx) |
| 语音识别 | 500 条综合：句 83.2% / 字 97.5%；业务 200 条：句 91.5% / 字 99.45% |
| 银行客服口语 · 2026 年 12 月 | 14 类请求共 100 条，按业务语义通过 **96/100**，1 条明确错误，3 条待核听，0 条触发追问。[Word 报告](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/8bdc7a7de58fa76fbe156ea56b55cc47e6dfe34f/Agent%E5%A4%9A%E6%A8%A1%E6%80%81%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E8%AF%AD%E9%9F%B3%E8%AF%86%E5%88%AB%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Word/%E5%B0%8F%E5%AE%89%E8%AF%AD%E9%9F%B3%E8%AF%86%E5%88%AB%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%8A%A5%E5%91%8A.docx) · [逐句记录和录音](https://huggingface.co/datasets/Lao0118/agent-test-data/tree/8bdc7a7de58fa76fbe156ea56b55cc47e6dfe34f/Agent%E5%A4%9A%E6%A8%A1%E6%80%81%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E8%AF%AD%E9%9F%B3%E8%AF%86%E5%88%AB%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/%E9%93%B6%E8%A1%8C%E5%AE%A2%E6%9C%8D%E8%AF%AD%E4%B9%89%E5%A4%8D%E6%B5%8B100%E6%9D%A1) |
| 文档识别 | PPT 2,000 页 1,950/2,000 = 97.5%；Word/Excel 达到 95% 目标 |
| 汽修识图 · 同图流程对照 | 仅 Flash 84.8%，加图库首图 94.2%。对相同 139 张疑难图，Pro 看原图最终 90.7%，直接追问一次最终 **97.7%**。详见 [逐组结果](summaries/auto_parts.json)。 |
| 汽修识图 · 历史完整 Agent | 有知识库 989/1,000，无知识库 963/1,000。本组使用旧版分流和追问规则。 |
| 四项生成 | 400/400 输出通过；模型调用 500/501；平均 9.6s |

本轮汽修识图的[四组逐题记录](https://huggingface.co/datasets/Lao0118/agent-test-data/tree/14626a0fa8ebc4e43ac9ae244ea3d4150b67bb21/Agent%E5%A4%9A%E6%A8%A1%E6%80%81%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E6%B1%BD%E4%BF%AE%E8%AF%86%E5%9B%BE%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/06%20%E5%8D%83%E5%9B%BE%E8%AF%86%E5%9B%BE%E6%B5%81%E7%A8%8B%E5%AF%B9%E7%85%A7)和[更新后的 Word 报告](https://huggingface.co/datasets/Lao0118/agent-test-data/blob/14626a0fa8ebc4e43ac9ae244ea3d4150b67bb21/Agent%E5%A4%9A%E6%A8%A1%E6%80%81%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/Agent%E6%B1%BD%E4%BF%AE%E8%AF%86%E5%9B%BE%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%95%B0%E6%8D%AE%E4%B8%8E%E8%AF%B4%E6%98%8E/00%20%E6%B1%BD%E4%BF%AE%E8%AF%86%E5%9B%BE%E5%8A%9F%E8%83%BD%E6%B5%8B%E8%AF%95%E6%8A%A5%E5%91%8A.docx)保存在同一数据版本。

## 注意

- 这是**测试归档摘要**，不是线上 SLA，也不代表真实业务场景的稳定准确率。
- 当前 Hugging Face 数据集公开可读。本次上下文评测归档包含 LongMemEval-S 的自动评分、用户偏好同题对照和完整报告。
- 如果 HF 仓库是 private，下载会使用 `hf auth login` 保存的 token；也可以设置 `HF_TOKEN`。不要把 token 写进仓库。
- 公开前必须脱敏：客户姓名、手机号、车牌、VIN、聊天记录。
