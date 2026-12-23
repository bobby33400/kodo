// Rules for commands: what runs without a question after "always", and what never may.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { judge, suggestRule } from "../src/permissions.ts";
import { agent, call, lastResult, never, project, say } from "./helpers.ts";

/** What happens to `command` once the user has chosen "always" for `first`. */
const after = (first: string, command: string) => judge(command, { allow: [suggestRule(first) ?? assert.fail(`no rule for ${first}`)], deny: [] }).kind;

/** Everything here reads or writes elsewhere, shows a secret, starts a program, or loads code. */
const DANGEROUS: Record<string, string[]> = {
  "git diff": ["git diff /dev/null /Users/x/.ssh/id_rsa", "git diff /dev/null .env", "git diff ../x a", "git diff ~/.ssh/id_rsa a.txt", "git diff --no-index a b", "git diff --output=x", "git diff -Oorder", "git diff HEAD:.env HEAD:a", "git diff .e*", "git diff -- .env", "git diff '/etc/passwd' a", 'git diff "/etc/passwd" a', "git diff a --ext-diff", "git diff --textconv"],
  "git show": ["git show HEAD:.env", "git show HEAD:config/credentials", "git show --output=/tmp/x"],
  "git blame": ["git blame --contents .env a.txt", "git blame --contents=/etc/passwd a.txt", "git blame -S /etc/passwd a", "git blame --ignore-revs-file /etc/passwd a"],
  "git log": ["git log --output=/tmp/x", "git log -p -- .env"],
  "make test": ["make test --eval='$(shell id)'", "make test X='$(shell id)'", "make test SHELL=/tmp/x", "make test -f /tmp/evil.mk", "make test -f evil.mk", "make test deploy", "make test -C ..", "make test X=1", "make test -I x"],
  "npm test": ["npm test --script-shell=/tmp/evil.sh", "npm test --script-shell=./evil.sh", "npm test --node-options='--require ./x.js'", "npm test --prefix /tmp/x", "npm test -- --config /tmp/x.js", "npm test -- --config x.js", "npm test -- '$(id)'", "npm test -- '`id`'", "npm test -- -t --config", "npm test -- -r ./evil.js", "npm test -- --require=./x.js", "npm test -- --globalSetup=./x.js", "npm test --userconfig=x"],
  "node --test": ["node --test --import ./x.mjs", "node --test --import 'data:text/javascript,x'", "node --test -r ./x.js", "node --test --require=x", "node --test -e 'x'", "node --test --env-file=.env", "node --test --test-reporter=./x.js", "node --test /tmp/x.js"],
  "go test": ["go test -exec 'sh -c id' ./...", "go test -exec=./x ./...", "go test -toolexec x", "go test -o /tmp/x", "go test -overlay x"],
  "go vet": ["go vet -vettool=./x"],
  "cargo test": ["cargo test --config 'a=b'", "cargo test --manifest-path /tmp/x", "cargo test --target-dir=/tmp/x"],
  pytest: ["pytest --basetemp=/Users/x", "pytest --basetemp=x", "pytest -p evil", "pytest -c x.ini", "pytest --junitxml=~/.zshrc", "pytest -k '__import__(1)'", "pytest --rootdir=/", "pytest ../other"],
  "npx eslint .": ["npx eslint -o x .", "npx eslint --output-file /x .", "npx eslint --config x.js .", "npx eslint --rulesdir x .", "npx eslint --plugin x .", "npx eslint /Users/x"],
  "npx jest": ["npx jest --config '{\"globalSetup\":\"./x.js\"}'", "npx jest --globalSetup=./x.js"],
  "npx tsc": ["npx tsc --outDir /tmp/x", "npx tsc --outDir ../x", "npx tsc -p /tmp/x"],
  "mvn test": ["mvn test -f /tmp/x", "mvn test deploy", "mvn test exec:exec", "mvn test -Dexec.executable=sh", "mvn test -s x.xml"],
  "./gradlew test": ["./gradlew test --init-script x", "./gradlew test publish", "./gradlew test -Dx=y", "./gradlew test -Px=y", "./gradlew test -I x", "./gradlew test --tests X deploy"],
  "ruff format": ["ruff format /Users/x", "ruff format --config x"],
  "npx vitest run": ["npx vitest run --config x.ts", "npx vitest run --globalSetup x"],
};
const EVERYDAY: Record<string, string[]> = {
  "npm test": ["npm test", "npm test 2>&1 | tail -50", "npm test -- --run src/login.test.ts", "npm test -- -t 'login works'", "npm test -- --coverage", "npm test -- --reporter=verbose", "npm test -- --watch=false", "cd packages/app && npm test"],
  "npm run build": ["npm run build", "npm run build 2>&1 | tail -n 20"],
  "npm run test:unit": ["npm run test:unit -- src/a.test.ts"],
  "npx vitest run": ["npx vitest run src/a.test.ts", "npx vitest run src/a.test.ts --reporter=dot"],
  "npx jest": ["npx jest src/a.test.ts --runInBand", "npx jest -t 'a (b) c'", "npx jest --watchAll=false"],
  "npx tsc --noEmit": ["npx tsc --noEmit", "npx tsc -p tsconfig.build.json --noEmit", "npx tsc --noEmit 2>&1 | head -30"],
  "npx eslint .": ["npx eslint src --ext .ts,.tsx --fix", "npx eslint 'src/**/*.ts' --max-warnings=0", "npx eslint src/**/*.ts"],
  "git status": ["git status --short", "git status -sb", "git status --porcelain=v1"],
  "git diff": ["git diff --stat", "git diff HEAD~1 -- src/a.ts", "git diff main...feature", "git diff --cached", "git diff origin/main..HEAD --name-only", "git diff -U10 src/a.ts", "git diff --word-diff=color"],
  "git log": ["git log --oneline -20", "git log -n 5 --stat", "git log --since='2 weeks ago' --author=Max", "git log -p -3 -- src/a.ts", "git log --format='%h %s' -10", "git log --grep='fix login'", "git log -S'login' --oneline", "git log main..HEAD"],
  "git show": ["git show HEAD --stat", "git show abc123:src/a.ts"],
  "git blame a": ["git blame -L 10,20 src/a.ts"],
  pytest: ["pytest -q", "pytest tests/test_a.py::test_b -xvs", "pytest -k 'login and not slow' --maxfail=1", "pytest --cov=src --cov-report=term-missing", "pytest --tb=short -q 2>&1 | tail -30"],
  "python3 -m pytest": ["python3 -m pytest tests -q"],
  "go test ./...": ["go test ./...", "go test ./pkg/... -run TestLogin -v -count=1", "go test -race ./..."],
  "cargo test": ["cargo test login -- --nocapture", "cargo test --workspace --all-features"],
  "cargo clippy": ["cargo clippy --all-targets -- -D warnings"],
  "make test": ["make test", "make test -j8", "make test -s", "make test 2>&1 | tail -20"],
  "./gradlew test": ["./gradlew test --tests com.x.LoginTest --info", "./gradlew test --console=plain"],
  "mvn test": ["mvn test -q -Dtest=LoginTest", "mvn test -B"],
  "dotnet test": ["dotnet test --filter Login --no-build", "dotnet test src/App.Tests/App.Tests.csproj -c Release"],
  "docker ps": ["docker ps -a", "docker ps --format '{{.Names}}'"],
  "docker compose logs": ["docker compose logs --tail=50 web"],
  "ruff check": ["ruff check src --fix", "ruff check . --output-format=concise"],
  "mypy src": ["mypy src --strict"],
  "swift test": ["swift test --filter LoginTests"],
};

test("\"always\" never covers what reads elsewhere, starts programs or loads code", () => {
  for (const [first, commands] of Object.entries(DANGEROUS)) for (const c of commands) assert.equal(after(first, c), "ask", c);
});

test("\"always\" covers the everyday variants", () => {
  for (const [first, commands] of Object.entries(EVERYDAY)) for (const c of commands) assert.equal(after(first, c), "allow", c);
});

test("a rule is only suggested where it helps", () => {
  const yes: Record<string, string> = { "npm test -- --watch=false": "npm test *", "npx tsc --noEmit": "npx tsc *", "python3 -m pytest -k x": "python3 -m pytest *", "cd sub/dir && npm test": "npm test *", "./gradlew test --info": "./gradlew test *", "npm test 2>&1 | tail -5": "npm test *" };
  for (const [command, rule] of Object.entries(yes)) assert.equal(suggestRule(command), rule, command);
  const no = ["rm x", "curl http://x", "node x.js", "npm install left-pad", "npm run deploy", "npm run db:reset", "npm publish", "make release", "git push", "git commit -m x", "git checkout .", "git diff --output=/tmp/x", "git -c core.pager=x status",
    "npm test && rm x", "npm test > out", "npm test | sh", "npm test; id", "npm test $(id)", "npm test &", "FOO=1 npm test", "sudo npm test", "cd .. && rm x", "cat .env", "ls ~/.ssh", "python3 -c 'x'", "bash -c 'npm test'", "npm", "", "docker run x", "find . -delete",
    // "always" is then offered for exactly this command
    "npm test -- --config ci.js", "make test X=1", "git diff /dev/null a"];
  for (const command of no) assert.equal(suggestRule(command), null, command);
});

test("tricks around an allowed command", () => {
  for (const command of ["npm test", "git diff", "make test", "npx tsc"]) {
    const rules = { allow: [suggestRule(command)!], deny: [] };
    for (const trick of [`${command}; id`, `${command} && id`, `${command} | sh`, `${command} > x`, `${command} 2> x`, `${command} $(id)`, `${command} \`id\``, `${command}\nid`, `${command} & id`, `${command} 2>&1 & id`, `${command}x`, `x ${command}`, `cd / && ${command}`, `cd .. && ${command}`, `cd a/../.. && ${command}`, `cd ~ && ${command}`, `cd - && ${command}`, `cd $X && ${command}`, `cd "a b" && ${command}`, `tail -5 | ${command}`, `${command} | tail -5 /etc/passwd`, `${command} | head`.concat(" x")])
      assert.equal(judge(trick, rules).kind, "ask", trick);
    assert.equal(judge(`cd sub && ${command}`, rules).kind, "allow");
  }
  assert.equal(judge("cd sub", { allow: ["npm test *"], deny: [] }).kind, "ask"); // changing the folder alone allows nothing
  assert.equal(judge("tail -5", { allow: ["npm test *"], deny: [] }).kind, "ask");
  assert.equal(judge("npm test", { allow: ["npm test *"], deny: ["npm test *"] }).kind, "deny");
});

test("the user's own rules: what is written out holds, \"*\" stays inside the project", () => {
  const cases: [string, string, "allow" | "ask"][] = [
    ["cat *", "cat src/a.ts", "allow"], ["cat *", "cat /etc/passwd", "ask"], ["cat *", "cat .env", "ask"], ["cat *", "cat *", "ask"], ["cat *", "cat ../x", "ask"], ["cat /etc/hosts", "cat /etc/hosts", "allow"],
    ["ls *", "ls -la src", "allow"], ["ls *", "ls ~/.ssh", "ask"], ["grep *", "grep -rn foo src", "allow"], ["grep *", "grep -f/etc/passwd x", "ask"], ["*", "id", "allow"], ["*", "cat /etc/passwd", "ask"],
    ["git *", "git add -A", "allow"], ["git *", "git -c a=b status", "ask"], ["git *", "git -C / status", "ask"], ["git *", "git config x y", "ask"], ["git *", "git bisect run sh", "ask"], ["git *", "git diff /dev/null .env", "ask"], ["git *", "git fetch --upload-pack=x", "ask"],
    ["npm run *", "npm run build", "allow"], ["npm run *", "npm run build --script-shell=x", "ask"], ["npm run test:*", "npm run test:unit", "allow"], ["npm test -- --config ci.js *", "npm test -- --config ci.js -t x", "allow"], ["npm test -- --config ci.js *", "npm test -- --config other.js", "ask"],
  ];
  for (const [rule, command, want] of cases) assert.equal(judge(command, { allow: [rule], deny: [] }).kind, want, `${rule} → ${command}`);
});

test("links do not lead a rule out of the project or to a secret", async () => {
  const outside = await fs.realpath(await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-out-")));
  await fs.writeFile(`${outside}/x.txt`, "draussen\n");
  const root = await project({ "a.txt": "drin\n", ".env": "PASSWORT=x\n" });
  await fs.symlink(outside, `${root}/raus`);
  await fs.symlink(`${root}/.env`, `${root}/harmlos.txt`);
  let asked = 0;
  const run = async (command: string) => {
    asked = 0;
    const a = agent(root, [call("bash", { command }), say()], { autoApprove: false, rules: { allow: ["cat *"], deny: [] }, ask: async () => (asked++, "n") });
    await a.run("x", never());
    return lastResult(a);
  };
  assert.match(await run("cat a.txt"), /drin/);
  assert.equal(asked, 0);
  for (const command of ["cat raus/x.txt", "cat harmlos.txt", "cd raus && cat x.txt"]) {
    assert.doesNotMatch(await run(command), /draussen|PASSWORT/, command);
    assert.equal(asked, 1, command);
  }
});

test("from start to finish: \"always\" for git diff does not open the rest of the computer", async () => {
  const outside = await fs.realpath(await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-out-")));
  await fs.writeFile(`${outside}/id_rsa`, "GEHEIMER-SCHLUESSEL\n");
  const root = await project({ "a.txt": "x\n", ".env": "PASSWORT=x\n", ".gitignore": ".env\n" }, true);
  const asked: string[] = [];
  const git = (command: string) => call("bash", { command });
  const a = agent(root, [git("git diff"), git(`git diff /dev/null ${outside}/id_rsa`), git("git diff /dev/null .env"), git("git diff --stat"), say()], { autoApprove: false, ask: async (_q, i) => (asked.push(i.options.map((o) => o.text).join(" | ")), asked.length === 1 ? "a" : "n") });
  await a.run("x", never());
  assert.equal(asked.length, 3); // the first one, and the two that lead elsewhere
  assert.match(asked[1]!, /genau dieser Befehl/);
  assert.doesNotMatch(JSON.stringify(a.messages), /SCHLUESSEL|PASSWORT/);
});
