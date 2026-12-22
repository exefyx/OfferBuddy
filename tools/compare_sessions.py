"""本地运维工具：从已启动的 OfferBuddy 后端导出两场面试的耗时与用量对照。

在仓库根目录运行 python tools/compare_sessions.py 1 2
需要本机 Docker 访问权限。可用 --container 指定后端容器，--output 指定新文件。
"""

import argparse
from html import escape
import json
from pathlib import Path
import subprocess


STYLE = """
:root{color-scheme:light;font:16px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:#172d32;background:#f4f6f5}
*{box-sizing:border-box}body{max-width:1000px;margin:auto;padding:40px 20px 64px}
h1{font-size:clamp(26px,4vw,42px);margin:0}h2{font-size:20px;margin:34px 0 10px}
p{color:#435b60;margin:6px 0 18px}table{width:100%;border-collapse:collapse;background:white;
border:1px solid #cddad7;table-layout:fixed;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:10px 14px;border-bottom:1px solid #dce5e2;overflow-wrap:anywhere}
thead th{background:#183d43;color:white}thead th:nth-child(3){background:#285d58}
tbody th{font-weight:550}tbody tr:nth-child(even){background:#f8faf9}
@media(max-width:550px){body{padding:22px 10px}td,th{padding:8px 6px;font-size:14px}}
"""


def table(left, right, rows, label):
    header = f"<tr><th scope='col'>{label}</th><th scope='col'>会话 #{left['id']}</th><th scope='col'>会话 #{right['id']}</th></tr>"
    body = []
    for title, a, b in rows:
        body.append(f"<tr><th scope='row'>{escape(title)}</th><td>{escape(a)}</td><td>{escape(b)}</td></tr>")
    return "<table><thead>" + header + "</thead><tbody>" + "".join(body) + "</tbody></table>"


def elapsed(ms):
    return f"{ms / 1000:,.3f} 秒"


def summary(s):
    slowest = max(s["events"], key=lambda event: event["ms"], default=None)
    return {
        "会话状态": {"finished": "已完成", "active": "进行中", "creating": "准备中",
                   "failed": "创建失败", "abandoned": "已中止"}.get(s["status"], s["status"]),
        "轮次预算": str(s["budget"]),
        "模型": "、".join(s["models"]) or "无用量记录",
        "开练准备耗时": f"{s['prepare']:,.2f} 秒" if s["prepare"] is not None else "未记录",
        "最慢单次节点": f"{slowest['node']} · {elapsed(slowest['ms'])}" if slowest else "未记录",
        "有用量记录的模型调用": str(s["calls"]),
        "输入 Token": f"{s['input']:,}" if s["calls"] else "未记录",
        "输出 Token": f"{s['output']:,}" if s["calls"] else "未记录",
        "估算费用（人民币）": f"¥{s['cost']:,.4f}" if s["calls"] else "未记录",
    }


def timings(events):
    groups = {}
    for event in events:
        groups.setdefault(event["node"], []).append(event["ms"])
    return {name: f"{len(values)} 次 · 最长 {elapsed(max(values))}" for name, values in groups.items()}


def scoring_events(events):
    return [elapsed(e["ms"]) + (" · 异常" if e["outcome"] == "error" else "")
            for e in events if e["node"] == "follow_up_and_score"]


def render(left, right):
    a, b = summary(left), summary(right)
    overview = table(left, right, [(k, a[k], b[k]) for k in a], "指标")
    a, b = timings(left["events"]), timings(right["events"])
    node_rows = [(k, a.get(k, "—"), b.get(k, "—")) for k in sorted(a.keys() | b.keys())]
    nodes = table(left, right, node_rows, "引擎节点") if node_rows else "<p>两场均无节点耗时记录。</p>"
    x, y = scoring_events(left["events"]), scoring_events(right["events"])
    turns = [(f"第 {i+1} 次", x[i] if i < len(x) else "—", y[i] if i < len(y) else "—")
             for i in range(max(len(x), len(y)))]
    scoring = table(left, right, turns, "记录顺序") if turns else "<p>两场均无追问与评分耗时记录。</p>"
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>面试对照 · #{left['id']} / #{right['id']}</title><style>{STYLE}</style></head><body><main>
<h1>两场面试的耗时与用量</h1>
<p>会话 #{left['id']} 与 #{right['id']} · 本地采集快照</p>
{overview}
<p>开练耗时取自创建 trace 的总计时。Token 和费用按整场用量记录汇总，金额采用应用记录的估算值。</p>
<h2>追问与评分</h2><p>按该节点在各自 trace 中的出现顺序排列。每次耗时覆盖并行执行的追问判断和评分。</p>
{scoring}
<h2>节点明细</h2><p>每场读取引擎日志末尾最多 200 行。节点可嵌套，逐项耗时不能相加为整场耗时。破折号表示当前窗口没有记录。</p>
{nodes}</main></body></html>"""


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("sessions", type=int, nargs=2, metavar="ID")
    parser.add_argument("--container", default="offerbuddy-local-backend-1")
    parser.add_argument("--output", type=Path, help="新 HTML 文件路径")
    args = parser.parse_args()
    left, right = args.sessions
    if min(left, right) < 1 or left == right:
        parser.error("请指定两个不同的正整数会话编号")
    destination = args.output or Path(f"compare-{left}-{right}.html")
    collector = Path(__file__).with_name("session_compare") / "collect.py"
    try:
        result = subprocess.run(["docker", "exec", "-i", "-w", "/app", "--", args.container,
                                 "python", "-", str(left), str(right)], input=collector.read_bytes(),
                                capture_output=True, timeout=60)
        if result.returncode:
            message = result.stderr.decode("utf-8", errors="replace").strip().splitlines()
            parser.exit(1, (message[-1] if message else "Docker 采集失败") + "\n")
        report = render(*json.loads(result.stdout))
        with destination.open("x", encoding="utf-8") as output:
            output.write(report)
    except FileExistsError:
        parser.exit(1, f"文件已存在，请用 --output 指定新路径：{destination}\n")
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, f"生成报告失败：{exc}\n")
    print(f"已生成 {destination.resolve()}")


if __name__ == "__main__":
    main()
