# Architecture

`taizn` keeps CLI wiring thin and runs packaging, device control, and portal inspection as Effect programs over external Tizen and TV boundaries.

```mermaid
flowchart LR
  CLI["CLI (src/taizn.ts, src/cli.ts)"]
  Schema["Config and env schemas (src/config.ts, src/env.ts)"]

  subgraph Programs["Effect programs"]
    Sdk["SDK install and backup (src/sdk.ts)"]
    Tizen["Package, sign, install, launch (src/tizen.ts, src/assets.ts, src/xml.ts)"]
    Proof["Prove and validate (src/probe.ts, src/inspect.ts)"]
    Remote["TV remote and scripts (src/remote.ts, src/tv-script.ts)"]
    Seller["Seller Office read-only (src/seller.ts)"]
  end

  subgraph External["External boundaries"]
    Tools["Tizen Studio CLI (tizen, sdb)"]
    Tv["Samsung TV (SDB :26101, info :8001, remote wss://:8002)"]
    Chrome["Human Chrome profile (127.0.0.1 DevTools)"]
    Local["Consumer .taizn/ state and artifacts"]
  end

  CLI --> Schema --> Programs
  Sdk --> Tools
  Tizen --> Tools & Local
  Proof --> Tools & Local
  Remote --> Tv & Local
  Seller --> Chrome & Local
  Tools --> Tv
```

- **Schema boundary:** [`src/config.ts`](https://github.com/putdotio/taizn/blob/main/src/config.ts) and [`src/env.ts`](https://github.com/putdotio/taizn/blob/main/src/env.ts) parse `taizn.json` and `TAIZN_*` before implementation code runs; child processes never receive `TAIZN_*`.
- **Self-description:** [`src/describe.ts`](https://github.com/putdotio/taizn/blob/main/src/describe.ts) publishes the machine-readable command contract returned by `taizn describe`.
- **Safety boundaries:** [`docs/seller-office.md`](./seller-office.md) stays read-only on a human-owned Chrome profile; [`docs/tv-remote.md`](./tv-remote.md) owns remote pairing and key scripts.
