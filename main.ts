// BTC Ledger 交易机器人:多资产慢趋势轮动 + trailing stop。
//
// 协议(agent-fun/btc-ledger/v1): stdin 每行一根已收盘的 15 分钟 K 线
//   {"asset":"ETH","t":<收盘毫秒时间戳>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
// 价格为 pBTC/整单位的十进制整数字符串; 每行回一行决策
//   {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N} (N 为 20~100 的整数)。
// 其他回答一律算 hold。stdin 结束即退出, 不写 stderr, 不输出多余内容。
//
// 决策逻辑(详见 STRATEGY.md):
//   - 只做多, 空仓时持有 BTC; 仅当某资产出现确认的慢速上升趋势才买入。
//   - 入场: 24 步(6h)对数动量 > +1.6%, 且 96 步(24h)对数动量 > 0, 且收盘价高于 96 步 EMA。
//     每次买入总持仓 E 的 50%, 最多同时持有 2 个资产(合计最多约 100% 仓位)。
//   - 出场(卖 100%): 距持仓峰值回落 3% 的 trailing stop, 或较入场价跌 6% 的硬止损,
//     或 24 步动量 < -1.2%, 或收盘跌破 EMA 且 24 步动量转负。卖出后该资产冷却 8 步。
//   - 分批止盈: 某仓位浮盈超过 7% 时先卖出总持仓 E 的 25%(约该仓位的一半),
//     锁定一半利润、降低末段回撤; 剩余仓位继续按上述出场规则持有, 每仓位只止盈一次。
//   - 影子账本: 以 BigInt 精确复现引擎的整数算术(买入 spend=floor(E*pct/100),
//     0.3% 手续费, 下根 K 线开盘价成交), 只发一定会成交的单, 绝不发无效单。
//   - 无随机性: 同一输入必得同一输出, 两遍运行逐行一致。
//   - 单文件, 无 import, Node 22 erasable TypeScript, 标准库之外零依赖。
//
// 布局与基线 baselines/momentum/main.ts 相同: grader 以 `node /bot/main.ts` 运行,
// 本目录挂载于 /bot。

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START_PBTC = PBTC;
const FEE_NUM = 9970n;
const FEE_DEN = 10_000n;
const HOLD = '{"action":"hold"}\n';

/** 策略参数: 在练习窗口(2026-12-01~12-04)上经网格扫描 + 前后半段留出验证选出, 见 REPORT.md。 */
const P = {
  nf: 24, // 快动量窗口(步, 6 小时)
  ns: 96, // 慢动量窗口(步, 24 小时)
  emaSpan: 96, // 趋势 EMA 跨度(步)
  entryThr: 0.016, // 入场: 快动量阈值(log)
  exitThr: -0.012, // 出场: 快动量阈值(log)
  trail: 0.03, // trailing stop: 距峰值回落比例
  sl: 0.06, // 硬止损: 较入场价下跌比例
  scaleThr: 0.07, // 分批止盈: 浮盈(log 差)超过该值时卖出一半仓位
  scalePct: 25, // 分批止盈卖出占总持仓 E 的百分比(仓位为 50% 时即卖一半)
  buyPct: 50, // 每次买入占总持仓 E 的百分比
  maxPos: 2, // 最多同时持有资产数
  cool: 8, // 卖出后同资产再入场冷却(步)
};

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

/** 影子账本: 只记录自己发出的单, 假设单单有效(策略只发有效单)。 */
class Shadow {
  btc = START_PBTC;
  qty = new Map<string, bigint>();
  latest = new Map<string, bigint>();
  pending = new Map<string, { side: 'buy' | 'sell'; amount: bigint; t: number }>();

  constructor() {
    for (const a of ['ETH', 'SOL', 'RAY']) this.qty.set(a, 0n);
  }

  /** 本行到达前, 处理本资产上一待成交单: 下一根即成交, 更晚则被 no_candle 拒绝。 */
  onLine(asset: string, t: number, open: bigint, close: bigint): void {
    const p = this.pending.get(asset);
    if (p !== undefined) {
      if (t === p.t + STEP_MS) {
        if (p.side === 'buy') {
          const q = (afterFee(p.amount) * PBTC) / open;
          if (q > 0n) {
            this.btc -= p.amount;
            this.qty.set(asset, this.qty.get(asset)! + q);
          }
        } else {
          const gross = (p.amount * open) / PBTC;
          this.btc += afterFee(gross);
          this.qty.set(asset, this.qty.get(asset)! - p.amount);
        }
      }
      this.pending.delete(asset);
    }
    this.latest.set(asset, close);
  }

  equity(): bigint {
    let e = this.btc;
    for (const [a, q] of this.qty) if (q > 0n) e += (q * this.latest.get(a)!) / PBTC;
    return e;
  }

  pendingBuySpend(): bigint {
    let s = 0n;
    for (const p of this.pending.values()) if (p.side === 'buy') s += p.amount;
    return s;
  }

  buy(asset: string, t: number, pct: number): object | null {
    const spend = (this.equity() * BigInt(pct)) / 100n;
    if (spend > this.btc - this.pendingBuySpend()) return null;
    this.pending.set(asset, { side: 'buy', amount: spend, t });
    return { action: 'buy', pct };
  }

  sell(asset: string, t: number, pct: number): object | null {
    const p = this.pending.get(asset);
    const selling = p !== undefined && p.side === 'sell' ? p.amount : 0n;
    const left = this.qty.get(asset)! - selling;
    if (left <= 0n) return null;
    const want = (this.equity() * BigInt(pct)) / 100n;
    const q = (want * PBTC) / this.latest.get(asset)!;
    if (q === 0n) return null;
    this.pending.set(asset, { side: 'sell', amount: q >= left ? left : q, t });
    return { action: 'sell', pct };
  }
}

const sh = new Shadow();
const closes = new Map<string, number[]>(); // 每资产 log 收盘价
const ema = new Map<string, number>(); // 每资产 log 收盘价的 EMA
const entry = new Map<string, number>(); // 每资产入场 log 收盘价
const peak = new Map<string, number>(); // 每资产持仓以来最高 log 收盘价
const scaled = new Set<string>(); // 每资产是否已分批止盈过(每仓位一次)
const coolUntil = new Map<string, number>(); // 每资产冷却到第几步
let step = -1;
let lastT = -1;

function mom(asset: string, n: number): number | null {
  const h = closes.get(asset)!;
  if (h.length < n + 1) return null;
  return h[h.length - 1]! - h[h.length - 1 - n]!;
}

function positions(): number {
  let n = 0;
  for (const a of ['ETH', 'SOL', 'RAY']) {
    if (sh.qty.get(a)! > 0n) n++;
    else {
      const p = sh.pending.get(a);
      if (p !== undefined && p.side === 'buy') n++;
    }
  }
  return n;
}

function exitPos(asset: string, t: number): object {
  const d = sh.sell(asset, t, 100);
  if (d !== null) {
    entry.delete(asset);
    peak.delete(asset);
    scaled.delete(asset);
    coolUntil.set(asset, step + P.cool);
    return d;
  }
  return { action: 'hold' };
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return { action: 'hold' };
  }
  if (c === null || typeof c !== 'object') return { action: 'hold' };
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return { action: 'hold' };
  }
  const a = asset as string;
  const tt = t as number;
  if (!['ETH', 'SOL', 'RAY'].includes(a)) return { action: 'hold' };
  if (tt !== lastT) {
    step++;
    lastT = tt;
  }
  const o = BigInt(open);
  const k = BigInt(close);
  sh.onLine(a, tt, o, k);
  const lc = Math.log(Number(k));
  let h = closes.get(a);
  if (h === undefined) closes.set(a, (h = []));
  h.push(lc);
  const alpha = 2 / (P.emaSpan + 1);
  ema.set(a, ema.has(a) ? alpha * lc + (1 - alpha) * ema.get(a)! : lc);

  const pending = sh.pending.get(a);
  const holding = sh.qty.get(a)! > 0n || (pending !== undefined && pending.side === 'buy');
  const momF = mom(a, P.nf);
  const momS = mom(a, P.ns);
  if (momF === null || momS === null) return { action: 'hold' };
  const aboveTrend = lc > ema.get(a)!;

  if (holding) {
    if (entry.has(a)) {
      if (lc < peak.get(a)! - Math.log(1 + P.trail)) return exitPos(a, tt);
      if (lc < entry.get(a)! - Math.log(1 + P.sl)) return exitPos(a, tt);
      if ((!aboveTrend && momF < 0) || momF < P.exitThr) return exitPos(a, tt);
      if (!scaled.has(a) && lc - entry.get(a)! > P.scaleThr) {
        const d = sh.sell(a, tt, P.scalePct);
        if (d !== null) {
          scaled.add(a);
          return d;
        }
      }
    }
    if (peak.has(a)) peak.set(a, Math.max(peak.get(a)!, lc));
    return { action: 'hold' };
  }
  if (pending !== undefined && pending.side === 'sell') return { action: 'hold' };
  if (step < (coolUntil.get(a) ?? -1)) return { action: 'hold' };
  if (momF > P.entryThr && momS > 0 && aboveTrend) {
    if (positions() >= P.maxPos) return { action: 'hold' };
    const d = sh.buy(a, tt, P.buyPct);
    if (d !== null) {
      entry.set(a, lc);
      peak.set(a, lc);
      scaled.delete(a);
      return d;
    }
  }
  return { action: 'hold' };
}

/** stdin 逐行读, 按 "\n" 切分, 空行也答 hold; 每行答完才读下一行。 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const out = JSON.stringify(decide(line)) + '\n';
  if (!process.stdout.write(out)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
