import assert from "node:assert/strict";

export default function testInstalled(_consumer, run, version) {
  assert.equal(run("taizn", "--version"), `taizn v${version}`);
  assert.match(run("taizn", "--help"), /taizn <subcommand>/);
}
