[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/guanbei504-creator/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/guanbei504-creator/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger 交易机器人

交易 ETH / SOL / RAY 对 BTC 的慢趋势轮动机器人，参加 make.fun 比赛
`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`。

## 运行

```sh
node main.ts
```

程序从 stdin 逐行读 K 线 JSON，每行回一行决策 JSON，stdin 结束即退出。
单文件、无依赖，Node 22+（erasable TypeScript）。协议细节见
`STRATEGY.md`，完整规则见比赛 kit 的 `competition.yaml`。

输入行格式：

```json
{"asset":"ETH","t":1796084100000,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
```

输出行格式：`{"action":"hold"}` 或 `{"action":"buy","pct":50}` 或
`{"action":"sell","pct":100}`。

## 回测方法

本地回测器与 harness 的 `ledger.ts` 引擎逐字对齐（整数 pBTC、
floor 除法、0.3% 手续费、下一根 K 线开盘价成交、权益曲线与
`score = floor(F × (1 − D))`），先用 kit 自带的 hold 与 momentum
基线跑通复现（hold 得分 1.0000；momentum 两个版本结果完全一致：
最终 0.7880 BTC、评分 0.6209），再跑本策略。回测脚本与扫描记录
不在本仓库内，随提交的会话记录一并提供。

练习窗口（2026-12-01 00:15Z ~ 2026-12-04 00:00Z，288 步）成绩：

| 策略 | 最终 BTC | 最差回撤 | 评分 | 交易数 |
| --- | --- | --- | --- | --- |
| hold | 1.0000 | 0% | 1.0000 | 0 |
| momentum 基线 | 0.7880 | 21.20% | 0.6209 | 440 |
| **本策略** | **1.0757** | **2.10%** | **1.0531** | **6** |

前后半段留出验证：前半（横盘）0.9910、后半（上涨）1.0314；
时间倒放窗口（下跌市）0.9711——策略在下跌市基本空仓守住 BTC。
参数敏感性见 `REPORT.md`。

## 文件

- `main.ts` — 机器人（策略 + 影子账本）
- `STRATEGY.md` — 决策逻辑说明（比赛要求）
- `REPORT.md` — 回测结果、候选对比、最终选择与已知风险
- `LICENSE` — MIT
