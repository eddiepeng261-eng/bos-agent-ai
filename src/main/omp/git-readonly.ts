// This is an optimization for proven read-only argv, not a Git parser or a
// sandbox. Unknown/abbreviated options go through the normal approval policy.
const flags: Record<string, RegExp> = {
  diff: /^(?:--(?:stat|numstat|shortstat|name-only|name-status|check|summary|patch|no-patch|raw|binary|cached|staged|no-color|color|no-ext-diff|no-textconv|exit-code|quiet|ignore-space-at-eol|ignore-all-space|ignore-space-change|relative)|-[pusbw]|--(?:unified|diff-filter|color|relative|stat)=.+|-U\d+)$/u,
  show: /^(?:--(?:stat|numstat|shortstat|name-only|name-status|summary|patch|no-patch|raw|no-color|no-ext-diff|no-textconv|oneline)|-[ps]|--(?:format|pretty|encoding|color|unified)=.*|-U\d+)$/u,
  status: /^(?:--(?:short|branch|show-stash|porcelain|long|verbose|no-ahead-behind|ahead-behind|ignored)|-[sbzv]|--(?:porcelain|untracked-files|ignore-submodules|ignored)=.+|-u(?:no|normal|all)?)$/u,
  "ls-files": /^(?:--(?:cached|deleted|modified|others|ignored|stage|unmerged|killed|directory|no-empty-directory|exclude-standard|full-name|error-unmatch|deduplicate|eol)|-[zcdmostuikv]|--(?:exclude|exclude-from|exclude-per-directory|format)=.+)$/u,
  "rev-parse": /^(?:--(?:verify|quiet|short|sq|not|all|branches|tags|remotes|show-toplevel|show-prefix|show-cdup|git-dir|absolute-git-dir|git-common-dir|is-inside-work-tree|is-inside-git-dir|is-bare-repository|show-object-format|show-superproject-working-tree|local-env-vars|end-of-options)|--(?:short|symbolic-full-name|abbrev-ref|show-object-format)=.+|--(?:symbolic|symbolic-full-name|abbrev-ref))$/u,
  "hash-object": /^(?:--(?:no-filters|stdin|stdin-paths|literally)|--path=.+)$/u,
};

export function hasReadOnlyGitOptions(words: readonly string[], start: number): boolean {
  let index = start + 1;
  // Only known global options may precede the subcommand. In particular -c,
  // config-env, exec-path and pager overrides can invoke external code.
  for (; index < words.length && words[index]!.startsWith("-"); index++) {
    const option = words[index]!;
    if (["-C", "--git-dir", "--work-tree"].includes(option)) {
      if (!words[++index]) return false;
    } else if (!/^(?:--no-pager|--no-optional-locks|--(?:git-dir|work-tree)=.+)$/u.test(option)) return false;
  }
  const subcommand = words[index++] ?? "";
  if (!Object.hasOwn(flags, subcommand)) return false;
  const allowed = flags[subcommand]!;
  for (; index < words.length; index++) {
    const word = words[index]!;
    if (/[\0\r\n]/u.test(word)) return false;
    if (word === "--") return words.slice(index + 1).every(value => !/[\0\r\n]/u.test(value));
    // Check common output switches before the command-specific allowlist.
    if (/^--output(?:=|$)/u.test(word)) return false;
    if (word.startsWith("-") && !allowed.test(word)) return false;
  }
  return true;
}
