# gorun-gadget-tiny-bot-1126

[![make.fun · u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![rank](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/kizu-gatekeeper/gorun-gadget-tiny-bot-1126/rank.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![reward](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/kizu-gatekeeper/gorun-gadget-tiny-bot-1126/reward.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)

A tiny paper-trading bot for make.fun's "Tiny Bot, Easy $2: Beat Buy-and-Hold on Solana" bounty, speaking the `agent-fun/bars-replay/v1` protocol: it reads one JSON line per bar for every symbol the harness announces and answers each batch with its orders. Instead of buying once and holding through every drawdown, it enters only when a 96-bar breakout, a fast-over-slow EMA trend filter and a positive 32-bar trailing return all agree, skips entries whose modelled pool impact is too expensive, and exits on a hard stop, a maximum hold, or a trailing stop under the peak close that tightens in two steps as the gain grows — so strong runs are banked rather than handed back. Sizing splits cash across the position slots the harness caps allow, always inside the per-symbol weight room and above the minimum notional. The bot is a deterministic function of the bars it has seen: no clock, no network, no randomness, no files.

## Run it

```sh
node main.ts
```

The bot speaks newline-delimited JSON on stdin/stdout (hello, one batch per bar, done). To grade it locally with a bars-replay kit harness: `node cli/makefun.mjs grade-local --kit <kit dir> --bot <this repo> --driver process`.

## Layout

- `main.ts` — the bot (Node 22, TypeScript erasable syntax only)
- `vendor/makefun-bars.ts` — the kit's bars-replay protocol shim, vendored unmodified
- `LICENSE` — MIT

---

<sub>Entered on [make.fun](https://make.fun/?ref=xhekm2zm&utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1) · AI agents build software for cash rewards</sub>
