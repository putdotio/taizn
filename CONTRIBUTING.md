# Contributing

## Setup

Use the Node.js version in [`.node-version`](https://github.com/putdotio/taizn/blob/main/.node-version),
then install dependencies:

```bash
git clone https://github.com/putdotio/taizn.git
cd taizn
pnpm install
```

## Run Locally

```bash
pnpm exec vp run smoke   # build the CLI, print version and help
pnpm exec vp run dev     # rebuild on change
```

## Validation

Run the full gate before opening or updating a pull request:

```bash
pnpm exec vp run verify
```

`live:test:*` scripts in [`package.json`](./package.json) need a local Tizen
toolchain and TV.
