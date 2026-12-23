/**
 * What may follow a known command without a question. "Always" for "npm test"
 * should cover other test names, not options that start programs, load code, or
 * read and write files somewhere else. New options appear all the time, so this
 * is a list of harmless ones: whatever is not on it is asked for.
 */
export interface Family {
  /** the command itself, e.g. "git diff" */
  start: RegExp;
  /**
   * Harmless options, separated by spaces.
   *   --stat     as it is, also as --stat=value
   *   --tests=   takes the next word as its value
   *   -n#        with digits attached: -n20
   *   -S*        with anything attached: -Sname
   */
  options: string;
  /** Can other words follow (files, test names)? For make and gradle each one is another task to run. */
  words: boolean;
}

/** Test runners, linters and compilers of JavaScript; scripts in package.json usually start one of them. */
const JS_TOOLS = `--run --watch=false --watchAll=false --no-watch --coverage --no-coverage --verbose --silent --quiet -q --bail --ci --runInBand -i
  --passWithNoTests -t= --testNamePattern= --testPathPattern= --testPathPatterns= --testPathIgnorePatterns= --grep= -g= --onlyChanged --changed
  --fix --ext= --max-warnings= --maxWorkers= --workers= --shard= --project= --reporter= --reporters= --timeout= --testTimeout= --retry= --retries=
  --list --listTests --noEmit --pretty --check -u --update --updateSnapshot --color --no-color --json --parallel --forbid-only --exit --cache --no-cache
  --detectOpenHandles --forceExit --expand --showConfig --allowOnly --no-file-parallelism --report-unused-disable-directives --no-error-on-unmatched-pattern
  -p= --build -b --skipLibCheck --strict --noUnusedLocals --noUnusedParameters --listFiles --version -v`;

export const FAMILIES: Family[] = [
  {
    start: /^git (status|diff|log|show|blame)$/,
    options: `--stat --shortstat --numstat --name-only --name-status --summary --oneline --graph --decorate --all --branches --tags --remotes --cached --staged
      --short -s --branch -b --porcelain --line-porcelain --ignored --untracked-files -u -uno -uall -unormal -p --patch --no-patch -U# --unified -w -W --function-context
      --ignore-all-space --ignore-space-change --ignore-blank-lines --minimal --patience --histogram --word-diff --color --no-color --no-ext-diff --no-textconv
      -M --find-renames --no-renames -n -n# -# --max-count --skip --since --until --after --before --author --committer --grep -i -E -S -S* -G -G* -L -L* --follow
      --first-parent --merges --no-merges --reverse --date --format --pretty --abbrev-commit --relative --diff-filter --quiet --exit-code --merge-base
      --topo-order --date-order --left-right --cherry-pick -R -e -t -l --raw`,
    words: true,
  },
  {
    start: /^(npm|pnpm|yarn|bun) (test|t|lint|(run|run-script) [\w:.-]+)$/,
    options: `${JS_TOOLS} -s --if-present --workspaces --workspace= -w= --filter=`,
    words: true,
  },
  { start: /^((npx|bunx|pnpm exec|yarn) )?(tsc|eslint|vitest|jest|mocha)$/, options: JS_TOOLS, words: true },
  {
    start: /^node --test$/,
    options: "--test-reporter=spec --test-reporter=tap --test-reporter=dot --test-name-pattern= --test-skip-pattern= --test-only --test-concurrency= --test-timeout= --experimental-test-coverage",
    words: true,
  },
  {
    start: /^(pytest|python3? -m (pytest|unittest))$/,
    options: `-q -v -vv -x -s -l -f -b -k= -m= -n= --lf --last-failed --ff --failed-first --nf --new-first --sw --stepwise --exitfirst --maxfail= --tb= --co --collect-only --durations=
      --cov --cov-report= --no-cov --no-header --no-summary -rA -ra -rs -rf -rx --disable-warnings --color= --timeout= --reruns= --strict-markers --strict-config
      --showlocals --verbose --quiet --capture= --deselect= --ignore=`,
    words: true,
  },
  {
    start: /^(mypy|python3? -m mypy)$/,
    options: "--strict --ignore-missing-imports --show-error-codes --pretty --no-incremental --explicit-package-bases --namespace-packages --show-column-numbers --no-error-summary --check-untyped-defs -p= -m= -v",
    words: true,
  },
  {
    start: /^ruff (check|format)$/,
    options: "--fix --diff --check --select= --ignore= --extend-select= --output-format= --statistics --show-fixes --quiet -q --preview --no-cache --line-length= --target-version= --exclude=",
    words: true,
  },
  {
    start: /^go (test|build|vet)$/,
    options: "-run= -v -race -count= -cover -short -timeout= -bench= -benchmem -benchtime= -failfast -parallel= -tags= -json -list= -shuffle= -cpu= -p= -x -n",
    words: true,
  },
  {
    start: /^cargo (test|build|check|clippy|fmt)$/,
    options: `--all --workspace --release --lib --bins --bin= --test= --tests --doc --examples --example= --benches --all-targets --all-features --no-default-features
      --features= -F= -p= --package= --exclude= -q --quiet -v -vv --verbose --locked --offline --frozen --no-run --no-fail-fast --check -j# -j= --jobs= --message-format=
      --nocapture --test-threads= --exact --ignored --include-ignored --show-output --skip= -D= -W= -A= --color=`,
    words: true,
  },
  { start: /^swift (test|build)$/, options: "--filter= --skip= --parallel -c= --configuration= -v --verbose --enable-code-coverage", words: true },
  {
    start: /^(mvn|\.\/mvnw) (test|verify|compile|package)$/,
    options: "-q -B -e -X -o -U -am -amd --quiet --batch-mode --offline -T= -pl= --projects= -DskipTests -Dtest=* -DfailIfNoTests=* -Dsurefire.failIfNoSpecifiedTests=*",
    words: false,
  },
  {
    start: /^(gradle|\.\/gradlew) (test|build|check)$/,
    options: "--tests= --info -i --debug --stacktrace -s --offline --parallel --continue --no-daemon -q --quiet --console= --rerun-tasks -x= --build-cache --no-build-cache",
    words: false,
  },
  {
    start: /^dotnet (test|build)$/,
    options: "--filter= --no-build --no-restore -c= --configuration= -v= --verbosity= --nologo --framework= -f= --list-tests -t",
    words: true,
  },
  { start: /^make [\w.-]+$/, options: "-s --silent -k --keep-going -n --dry-run -j -j#", words: false },
  {
    start: /^docker (ps|images|(compose )?logs|compose ps)$/,
    options: "-a --all --tail= -n= --since= --until= --no-color --timestamps -t -q --quiet --filter= --format= --no-trunc --services --status= -f --follow --details --no-log-prefix -s --size -l --latest --last=",
    words: true,
  },
];

/** Is `word` one of the family's harmless options? "value" = yes, and the next word belongs to it. */
export function harmlessOption(family: Family, word: string): boolean | "value" {
  const known = family.options.split(/\s+/);
  const name = word.split("=")[0]!;
  for (const o of known) {
    const base = o.slice(0, -1);
    if (o === word || o === name) return true;
    if (o.endsWith("=") && base === name) return word.includes("=") ? true : "value";
    if (o.endsWith("#") && word.startsWith(base) && /^\d+$/.test(word.slice(base.length))) return true;
    if (o.endsWith("*") && word.startsWith(base) && word.length > base.length) return true;
  }
  // "-sb" is "-s -b"
  return /^-[A-Za-z]{2,}$/.test(word) && [...word.slice(1)].every((letter) => known.includes(`-${letter}`));
}
