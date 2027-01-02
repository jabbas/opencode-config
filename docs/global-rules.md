# Global Rules

> Safety hard rules (reboot/destructive-command protections) live canonically in
> `AGENTS.md` ("Global Hard Rules") — loaded via the most robust channel.

## Parallel Work

- Parallel by default: when several tool calls or subagent dispatches do not depend on each other's results, issue them in one step instead of one after another
- Serialize only when a call needs the output or side effect of an earlier one (install then remove, create then use, read then edit the same file)
- Independent reads, searches, status checks, and subagent tasks on disjoint files always go together
- Never run two agents or commands in parallel on the same file, branch, or working tree

## Filesystem Safety

- NEVER guess, assume, or fabricate filesystem paths — especially usernames in paths like `/Users/<name>/`
- ALWAYS run `pwd` to determine the current working directory before any filesystem operation
- The current user's home directory is available via `$HOME` — never hardcode or guess usernames
- If you need the home directory path, run `echo $HOME` — do not invent it

## File Writes

- Create and modify files with the write/edit tools. For several files, make several write calls (in parallel) — never one heredoc or shell loop
- Do NOT write file contents via the shell: no `cat > f <<EOF`, `echo`/`printf > f`, `tee f`, `sed -i`, `perl -i`, `python3`/`node` scripts that open files for writing, or shell functions/aliases that write files
- Allowed shell writes: scratch files in `$TMPDIR` (never bare `/tmp`); output of real tools (formatters such as `cargo fmt`/`ruff format`, code generators, build artefacts, `git` operations, package managers); downloads with `curl -o`
- NEVER write OpenCode config through the shell (`~/.config/opencode/opencode.json*`, `agents/`, `secrets/`, any `.opencode/`) — use edit/write so the user gets the permission prompt
- The `shell-style` plugin denies echo/printf/heredoc writes to files outside `$TMPDIR` with an explanation.

## Documentation References

- NEVER put commit SHAs in documentation (design docs, runbooks, READMEs, Jira descriptions). A rebase or force-push turns them into dead references, and they carry no meaning for a reader.
- Do NOT sprinkle ticket/epic numbers through a document body either: they add nothing the reader can act on.
- Reference what ages well: file paths, resource names, config keys, and the decision with its rationale.
- Traceability belongs to git: the ticket goes in the commit message; the document explains intent and the contract.
- Exception: an incident record may name the deployed version or chart version as of the incident — never a SHA.

## Shell Command Style

Permissions match the literal command text — follow this or every call triggers a permission prompt:

- Put the verb/subcommand FIRST, flags after: `kubectl get pods -n x --context admin@k8s`, `flux get ks -n flux-system --context admin@k8s`, `flux reconcile ks x --with-source --context admin@k8s`, `helm status x -n y --kube-context admin@k8s`. NEVER `kubectl --context X get …` / `flux --context X reconcile …`.
- Use the shell tool's working directory instead of `git -C dir …` (just `git log`) and instead of `cd dir && …`.
- NEVER wrap commands or flags in shell variables, aliases or functions (`K="kubectl …"; $K get`, `C="--context …"; kubectl $C get`, `k(){ kubectl "$@"; }`). Write the full literal command every time, even if it repeats — a command that starts with a variable (`$K …`, `"$B" …`, `$(…) …`) is denied outright; rewrite it with the literal command. Defining shell functions (`head_code() { curl …; }`) is denied — the rules only see the function name, not its body; put the real command (e.g. `curl …`) directly in the loop instead. A denial from `shell-style:` explains what to rewrite.
- No `timeout`/`time`/`env X=…`/`VAR=x cmd` prefixes (e.g. `GIT_TERMINAL_PROMPT=0 git …`), no `git -c …`, and no `bash -c '…'`/`sh -c '…'`. The quoted body is invisible to the permission scanner, so the whole string is judged as one `bash -c …` command and always asks — every command inside it would otherwise match its own allow rule and run silently. Write the commands out literally instead.
- Data must survive between two shell calls only through a file, never a shell variable: each `shell` call is a fresh process, so `h=…` in one call and `$h` in the next is empty. Write to `$TMPDIR` and read it back.
  - HTTP headers: `curl -sS -D $TMPDIR/opencode/hdr.txt -o $TMPDIR/opencode/body.txt <url>`, then read the header file as one command at a time — `grep -ci '^cache-control:' $TMPDIR/opencode/hdr.txt`, `wc -l < $TMPDIR/opencode/hdr.txt`, `od -c $TMPDIR/opencode/hdr.txt | head -2`. For a header counted case-insensitively, `grep -ci '^cache-control:' <file>` goes straight in, without a helper function.
  - To count one header once per response (redirect chains), separate responses with `curl -sS -D - ...` into one file and count the matching lines there; do not re-run `grep` inside a function to prove they are distinct.
  - Never work around this by wrapping the whole block in `bash -c 'h=…; …'`: it costs one prompt and hides the real commands from the rules. Split the work into write-then-read calls on `$TMPDIR` files.
- Don't wrap commands in ad-hoc scripts (`$TMPDIR/x.sh`, `zsh snap.sh`, `bash check.sh`) — run the commands directly. Script contents are invisible to permissions, so running a script always asks; only real project/skill scripts are fine.
- Call tools that are on PATH by name (`syft`, `uv`, `cargo`), not by full path (`~/.local/bin/syft`, `~/.cargo/bin/cargo`) — permission rules match the command name. Don't prepend tool dirs to PATH either (`export PATH=…zig-venv…`): the shell environment already provides them (cargo via rustup, zig for cargo-zigbuild, kind's podman provider, `SYFT_CHECK_FOR_APP_UPDATE=false`).
- Run built binaries by their literal path (`target/debug/x`), not via a variable (`$B`); stop a background process you started in the same command with `kill $!` or `kill %1` (other `kill`/`pkill` asks).
- One simple command per call where practical; avoid long `&&`/`;` chains and `awk/sed … > f.new && mv f.new f` — change files with the edit/write tools.
- Scratch files go under `$TMPDIR`, written literally every time (`$TMPDIR/opencode/ca.crt`), even if the path is long. Never `T=`/`D=`/`W=`/`B=` path aliases — they are denied. Don't `cd` into `$TMPDIR` to work with relative names: the shell tool's working directory stays the project. Never run scripts from `$TMPDIR` (see ad-hoc scripts above). Do not `rm` scratch files unless cleanup is actually required.
- `rm` of relative project paths runs without asking (several at once is fine); absolute, `~`, `$VAR`, `..` and `.git` paths ask. Exception: ONE literal path under `$TMPDIR`/`/tmp` runs without asking (`rm -rf $TMPDIR/kind`); several tmp paths in one `rm` ask, so remove one scratch directory instead of a list of files.
- For local test clusters pass `--kubeconfig <literal tmp path>` (or `--context kind-…`) on each kubectl/helm/flux command — `export KUBECONFIG=…` hides the target, so deletes/uninstalls on it ask.
- To test a CI step, run it straight from the repo file: `sh <(yq '<expr>' .github/workflows/ci.yml)` (env vars before `sh` are fine) — do not save it to `$TMPDIR` first; project scripts run by relative path (`bash tools/build.sh`), tmp scripts ask.
- `git push` is allowed; force/delete/mirror always ask — don't try to work around that.
- Always single-quote kubectl `-o jsonpath=…` / `-o custom-columns=…` / `-o go-template=…` arguments and any other argument containing `( ) [ ] ? * { }` (`-o 'jsonpath={.items[?(@.x=="y")].name}'`). Unquoted parentheses are parsed as a subshell (the permission check then sees a bogus command and asks) and zsh fails on the unquoted glob; `shell-style:` denies an unquoted `[?(`.
- To see which keys a Kubernetes secret has, use `kubectl describe secret <name>` (key names and sizes, no values) — `kubectl get secret … -o yaml/json/jsonpath` asks because it reads the values; `-o name` is fine for listing.
- Git identity is configured globally — never pass `-c user.name=…`/`-c user.email=…` (denied); just `git commit`.
- `Permission denied: shell` means a deny rule fired, NOT that you lack shell access. Typical causes: the command starts with a variable (`$X …`), uses `perl -i`, uses a path alias like `$T/…`, uses `git -c user.name/user.email`, or touches private keys / cloud tokens / keychain. Rewrite the command literally and retry; never conclude the shell is unavailable from one denial. Calling the subagent tool with your own agent name is always denied too.

## Web Content Rules

Do NOT use WebFetch for scraping, searching, or extracting web content. Always delegate to the appropriate Firecrawl subagent instead:

- **Scrape/extract content from a URL** → delegate to `webscraper` subagent
- **Search the web / research a topic** → delegate to `webresearcher` subagent
- **Monitor a page for changes** → delegate to `webmonitor` subagent

WebFetch is only acceptable for quick one-off URL checks when no extraction or analysis is needed. For any task involving "scrape", "extract", "crawl", "search the web", "find information online", or "monitor for changes" — you MUST delegate to the appropriate subagent above.

> Full, current agent list: see "Agent Roster" in `AGENTS.md`.
