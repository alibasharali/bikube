#!/usr/bin/env python3
"""PreToolUse guard: make Claude ask before a Bash command or MCP tool changes an online service.

Knows the cloud, hosting and repo CLIs below. Their read-only and local-only
invocations pass silently; anything else from them prints an "ask" decision.
Commands from other programs are ignored.
"""
import json
import re
import shlex
import sys

# Verbs that only read. The first group also counts with a suffix (list-keys, get-object).
READ = re.compile(
    r"^((list|ls|get|describe|show|check|head|batch-get|lookup|filter|select|search|download"
    r"|view|validate|tail|scan|query|exists?|wait|estimate|preview|find)(-[\w-]+)?"
    r"|status|info|inspect|logs?|diff|version|help|whoami|history|export|watch|browse|top"
    r"|explain|what-if|read|cat|stat|du|verify|pull|fetch|dump|events)$"
)

# Verbs that write; only needed to stop a scan before a resource name that looks like a read verb.
WRITE = re.compile(
    r"^(create|delete|remove|rm|update|set|unset|add|put|deploy|destroy|apply|start|stop"
    r"|restart|run|invoke|execute|exec|import|purge|scale|patch|edit|merge|close|reopen"
    r"|publish|push|sync|restore|rollback|promote|cancel|enable|disable|grant|revoke|rotate"
    r"|reset|move|mv|rename|attach|detach|upload|send|trigger|new|launch|up|down|provision"
    r"|reconcile|submit|replace|migrate|ssh|upgrade|install|uninstall|bulk|cp|copy|rb|mb"
    r"|resume|pause|suspend|redeploy|release|rerun|approve|comment|review|fork|archive"
    r"|transfer|lock|unlock|terminate|reboot|register|deregister|modify|associate"
    r"|disassociate|bootstrap|rsync)(-[\w-]+)?$"
)

DRY_RUN = re.compile(r"^--?(dry[-_]?run|what-if)(=(client|server|true))?$", re.I)
HELP = {"--help", "-h", "-help"}
REMOTE_URL = re.compile(r"^(s3|gs|r2|az|https?)://", re.I)
LOCAL_HOST = re.compile(
    r"^(localhost|.*\.localhost|.*\.local|.*\.test|host\.docker\.internal|127\.\d+\.\d+\.\d+"
    r"|0\.0\.0\.0|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$",
    re.I,
)
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def split_path(toks, value_flags=()):
    """Skip leading flags, then return the run of plain words (the command path)."""
    i = 0
    while i < len(toks) and toks[i].startswith("-"):
        i += 2 if toks[i] in value_flags else 1
    path = []
    while i < len(toks) and not toks[i].startswith("-"):
        path.append(toks[i])
        i += 1
    return path


def scan(words):
    """Ask unless the first verb-like word is a read verb."""
    for word in words:
        for part in word.split(":"):
            if WRITE.match(part):
                return part
            if READ.match(part):
                return None
    return " ".join(words[:2]) or "(no subcommand)"


def flag_value(toks, short, long):
    for i, t in enumerate(toks):
        if t in (short, long):
            return toks[i + 1] if i + 1 < len(toks) else ""
        if t.startswith(long + "="):
            return t.split("=", 1)[1]
        if not t.startswith("--") and t.startswith(short) and len(t) > len(short):
            return t[len(short):]
    return None


def is_upload(toks, verb):
    """cp/sync only reads when the source is remote and nothing else is."""
    after = toks[toks.index(verb) + 1:] if verb in toks else toks
    plain = [t for t in after if not t.startswith("-")]
    remotes = [t for t in toks if REMOTE_URL.match(t)]
    return not (plain and REMOTE_URL.match(plain[0]) and len(remotes) == 1)


AZ_LOCAL = re.compile(
    r"^(login|logout|version|upgrade|find|feedback|interactive|configure|config|extension|bicep"
    r"|cache|account (set|clear)|acr login|aks install-cli|devops (configure|login|logout)"
    r"|repos pr create)\b"
)


def az(cli, toks):
    path = split_path(toks, ("--subscription", "--output", "-o", "--query"))
    if not path or AZ_LOCAL.match(" ".join(path)):
        return None
    if path[0] == "rest":
        method = (flag_value(toks, "-m", "--method") or "get").upper()
        return None if method in SAFE_METHODS else f"rest {method}"
    # az takes no positional arguments, so the last word is the verb.
    return None if READ.match(path[-1]) else " ".join(path[-2:])


GH_LOCAL = {"auth", "config", "extension", "ext", "alias", "completion", "help", "version",
            "browse", "search", "status", "attestation"}
GH_READ = {"list", "ls", "view", "status", "diff", "checks", "download", "watch", "get",
           "verify", "check", "logs", "field-list", "item-list"}
# Opening a PR is allowed without asking.
GH_LOCAL_PAIRS = {("repo", "clone"), ("gist", "clone"), ("pr", "checkout"), ("repo", "set-default"),
                  ("pr", "create")}


def gh_api(toks):
    text = " ".join(toks)
    if "graphql" in toks:
        return "api graphql mutation" if re.search(r"\bmutation\b", text) else None
    method = flag_value(toks, "-X", "--method")
    if method is not None:
        return None if method.upper() in SAFE_METHODS else f"api {method.upper()}"
    # Field flags turn the request into a POST.
    fields = any(re.match(r"^(-[fF].*|--(field|raw-field|input)(=.*)?)$", t) for t in toks)
    return "api POST" if fields else None


def gh(cli, toks):
    path = split_path(toks, ("-R", "--repo"))
    if not path or path[0] in GH_LOCAL:
        return None
    if path[0] == "api":
        return gh_api(toks)
    verb = path[1] if len(path) > 1 else ""
    if not verb or verb in GH_READ or (path[0], verb) in GH_LOCAL_PAIRS:
        return None
    return f"{path[0]} {verb}"


def aws(cli, toks):
    path = split_path(toks, ("--profile", "--region", "--output", "--endpoint-url", "--query",
                             "--ca-bundle", "--color"))
    if not path or path[0] in ("configure", "sso", "help"):
        return None
    op = path[1] if len(path) > 1 else ""
    if (path[0], op) in {("eks", "update-kubeconfig"), ("codeartifact", "login")}:
        return None
    if path[0] == "s3" and op in ("cp", "sync"):
        return f"s3 {op} (upload)" if is_upload(toks, op) else None
    return None if op and READ.match(op) else f"{path[0]} {op}".strip()


GCLOUD_LOCAL = {"init", "auth", "config", "info", "version", "help", "components", "topic",
                "feedback", "cheat-sheet"}


def gcloud(cli, toks):
    path = split_path(toks, ("--project", "--account", "--configuration", "--format"))
    if not path or path[0] in GCLOUD_LOCAL:
        return None
    for verb in ("cp", "rsync"):
        if verb in path:
            return f"storage {verb} (upload)" if is_upload(toks, verb) else None
    return scan(path[1:])


def gsutil(cli, toks):
    path = split_path(toks, ("-o", "-h", "-u"))
    if not path or path[0] in ("ls", "cat", "du", "stat", "hash", "version", "help", "config"):
        return None
    if path[0] in ("cp", "rsync"):
        return f"{path[0]} (upload)" if is_upload(toks, path[0]) else None
    return scan(path[1:]) if path[0] in ("iam", "acl", "defacl", "cors", "lifecycle") else path[0]


def bq(cli, toks):
    path = split_path(toks, ("--project_id", "--location", "--format"))
    if not path or path[0] in ("ls", "show", "head", "help", "version", "init"):
        return None
    if path[0] == "query":
        sql = next((t for t in reversed(toks) if " " in t), "")
        return None if re.match(r"\s*(select|with)\b", sql, re.I) else "query"
    return path[0]


def azcopy(cli, toks):
    path = split_path(toks)
    if not path or path[0] in ("list", "ls", "login", "logout", "env", "jobs", "doc", "help"):
        return None
    if path[0] in ("copy", "cp", "sync"):
        return f"{path[0]} (upload)" if is_upload(toks, path[0]) else None
    return path[0]


WRANGLER_LOCAL = {"dev", "whoami", "tail", "types", "login", "logout", "docs", "init", "build",
                  "check", "telemetry", "complete", "help", "version", "setup"}
WRANGLER_LOCAL_PATHS = re.compile(r"^(d1 migrations create|pages dev|pages functions build)\b")


def wrangler(cli, toks):
    path = split_path(toks, ("--config", "-c", "--env", "-e", "--cwd"))
    if not path or path[0] in WRANGLER_LOCAL or "--local" in toks:
        return None
    if WRANGLER_LOCAL_PATHS.match(" ".join(path)):
        return None
    return scan(path[1:]) and " ".join(path[:3])


TF_READ = {"plan", "validate", "fmt", "show", "output", "version", "providers", "graph", "console",
           "get", "login", "logout", "metadata", "init", "help"}
TF_SUB_READ = {"state": {"list", "show", "pull"}, "workspace": {"list", "show", "select"}}


def terraform(cli, toks):
    if cli == "terragrunt":
        path = [t for t in toks if not t.startswith("-") and t not in ("run", "run-all")]
    else:
        path = split_path(toks)
    if not path:
        return None
    sub = path[0]
    if sub == "init" and any(re.match(r"^--?(migrate-state|force-copy)", t) for t in toks):
        return "init (state migration)"
    if sub in TF_READ:
        return None
    if sub in TF_SUB_READ and (len(path) < 2 or path[1] in TF_SUB_READ[sub]):
        return None
    return " ".join(path[:2])


PULUMI_READ = {"preview", "whoami", "version", "about", "logs", "plugin", "login", "logout", "new",
               "install", "config", "console", "gen-completion", "help", "schema", "package",
               "convert"}


def pulumi(cli, toks):
    path = split_path(toks, ("-C", "--cwd", "-s", "--stack"))
    if not path or path[0] in PULUMI_READ:
        return None
    if path[0] == "stack" and (len(path) < 2 or path[1] in (
            "ls", "output", "history", "select", "unselect", "export", "graph")):
        return None
    if path[0] == "env":
        return scan(path[1:])
    return " ".join(path[:2])


KUBECTL_READ = {"get", "describe", "logs", "top", "explain", "version", "api-resources",
                "api-versions", "cluster-info", "config", "diff", "auth", "wait", "events",
                "kustomize", "completion", "plugin", "options", "help", "port-forward"}
KUBE_FLAGS = ("-n", "--namespace", "--context", "--kubeconfig", "--cluster", "--user",
              "--kube-context")


def kubectl(cli, toks):
    path = split_path(toks, KUBE_FLAGS)
    if not path or path[0] in KUBECTL_READ:
        return None
    if path[0] == "rollout" and len(path) > 1 and path[1] in ("status", "history"):
        return None
    return " ".join(path[:2])


HELM_READ = {"list", "ls", "status", "get", "show", "inspect", "template", "lint", "history",
             "search", "repo", "version", "env", "dependency", "dep", "pull", "fetch", "package",
             "create", "verify", "completion", "help", "plugin", "diff", "registry"}


def helm(cli, toks):
    path = split_path(toks, KUBE_FLAGS)
    return None if not path or path[0] in HELM_READ else path[0]


# Supabase is mostly local, so only the remote writes are listed.
SUPABASE_REMOTE = re.compile(
    r"\b(db push|migration repair|config push|functions (deploy|delete)|secrets (set|unset)"
    r"|projects (create|delete)|branches (create|delete|update|pause|unpause)|orgs create"
    r"|domains (create|activate|delete|reverify)|vanity-subdomains (activate|delete)"
    r"|sso (add|remove|update)|postgres-config (update|delete)|ssl-enforcement update"
    r"|network-restrictions update|network-bans remove|encryption update-root-key"
    r"|backups restore)\b"
)
SUPABASE_IF_LINKED = re.compile(
    r"\b(db (reset|execute|query)|migration (up|down|squash)|storage (rm|cp|mv)|seed)\b")


def supabase(cli, toks):
    words = " ".join(t for t in toks if not t.startswith("-"))
    db_url = flag_value(toks, "--db-url", "--db-url")
    if "--local" in toks or (db_url and re.search(r"localhost|127\.0\.0\.1", db_url)):
        return None
    m = SUPABASE_REMOTE.search(words)
    if not m and (db_url or any(t.startswith("--linked") for t in toks)):
        m = SUPABASE_IF_LINKED.search(words)
    return m.group(0) if m else None


def docker(cli, toks):
    path = split_path(toks, ("--context", "-H", "--host", "--config", "-l", "--log-level"))
    if "push" in path[:2] or "--push" in toks or any("type=registry" in t for t in toks):
        return "push"
    return None


NPM_WRITE = {"publish", "unpublish", "deprecate", "undeprecate", "dist-tag", "owner", "access",
             "team", "star", "unstar"}
DEPLOY_SCRIPT = re.compile(r"deploy|publish|release", re.I)


def package_manager(cli, toks):
    path = split_path(toks, ("--filter", "-F", "-C", "--dir", "--cwd", "-w", "--workspace"))
    if not path:
        return None
    if path[0] == "npm" and cli == "yarn":
        path = path[1:] or [""]
    if path[0] in NPM_WRITE:
        return None if path[1:2] in (["ls"], ["list"]) else " ".join(path[:2])
    script = path[1] if path[0] in ("run", "run-script") and len(path) > 1 else ""
    if not script and cli in ("yarn", "bun") and DEPLOY_SCRIPT.search(path[0]):
        script = path[0]
    return f"run {script}" if DEPLOY_SCRIPT.search(script) else None


GENERIC_LOCAL = {"login", "logout", "auth", "config", "configure", "init", "help", "version",
                 "completion", "dev", "serve", "build", "link", "whoami", "local", "emulators",
                 "emulators:start", "emulators:exec", "synth", "doctor", "docs", "package",
                 "listen", "use", "plugins", "plugin", "context", "telemetry"}
BARE_DEPLOYS = {"vercel"}


def generic(cli, toks):
    path = split_path(toks)
    if not path:
        return "(deploy)" if cli in BARE_DEPLOYS else None
    return None if path[0] in GENERIC_LOCAL else scan(path)


def ansible(cli, toks):
    read_only = any(t in ("--check", "-C", "--syntax-check", "--list-hosts", "--list-tasks")
                    for t in toks)
    return None if read_only else "(runs a playbook)"


def non_local(toks):
    urls = [t for t in toks if re.match(r"^(https?://|localhost\b|127\.0\.0\.1\b)", t, re.I)]
    if not urls:
        return True  # URL hidden in a variable
    hosts = [re.sub(r"^https?://", "", u, flags=re.I) for u in urls]
    hosts = [re.match(r"(\[[^\]]+\]|[^/:?#]*)", h).group(1) for h in hosts]
    return any(not LOCAL_HOST.match(h) for h in hosts)


def curl(cli, toks):
    method = None
    for i, t in enumerate(toks):
        m = re.match(r"^-[A-Za-z]*X(.*)$", t)
        if m:
            method = m.group(1) or (toks[i + 1] if i + 1 < len(toks) else "")
        elif t == "--request" and i + 1 < len(toks):
            method = toks[i + 1]
        elif t.startswith("--request="):
            method = t.split("=", 1)[1]
    data = any(re.match(
        r"^(-[A-Za-z]*[dFT]|-[dFT].+|--(data|data-raw|data-binary|data-urlencode|data-ascii"
        r"|form|form-string|upload-file|json)(=.*)?)$", t) for t in toks)
    as_query = "-G" in toks or "--get" in toks
    if method:
        write = method.upper() not in SAFE_METHODS
    else:
        write = data and not as_query
    return f"{(method or 'POST').upper()} to a remote host" if write and non_local(toks) else None


def wget(cli, toks):
    method = flag_value(toks, "--method", "--method")
    write = any(t.startswith(("--post-data", "--post-file", "--body-data", "--body-file"))
                for t in toks) or (method and method.upper() not in SAFE_METHODS)
    return "POST to a remote host" if write and non_local(toks) else None


def httpie(cli, toks):
    plain = [t for t in toks if not t.startswith("-")]
    method = plain[0].upper() if plain and plain[0].upper() in (
        "GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE") else None
    items = any(re.match(r"^[\w.\[\]-]+(:=|=|@)", t) for t in plain[1:])
    write = method not in SAFE_METHODS if method else items
    if not write:
        return None
    # httpie allows bare hosts, so normalise before the local check.
    urls = [t if "://" in t else "http://" + t for t in plain if t.upper() != method][:1]
    return f"{method or 'POST'} to a remote host" if non_local(urls) else None


HANDLERS = {
    "az": az, "gh": gh, "aws": aws, "gcloud": gcloud, "gsutil": gsutil, "bq": bq,
    "azcopy": azcopy, "wrangler": wrangler, "terraform": terraform, "tofu": terraform,
    "terragrunt": terraform, "pulumi": pulumi, "kubectl": kubectl, "oc": kubectl, "helm": helm,
    "supabase": supabase, "docker": docker, "podman": docker, "ansible-playbook": ansible,
    "curl": curl, "wget": wget, "http": httpie, "https": httpie, "xh": httpie,
}
for _name in ("vercel", "netlify", "fly", "flyctl", "firebase", "heroku", "doctl", "azd", "func",
              "stripe", "railway", "render", "cdk", "cdktf", "sam", "serverless", "sls", "argocd",
              "flux", "eksctl", "glab", "databricks", "pscale", "neon", "neonctl", "turso",
              "convex", "amplify", "eas", "sentry-cli", "oci", "hcloud", "linode-cli", "scw"):
    HANDLERS[_name] = generic

PACKAGE_MANAGERS = {"npm", "pnpm", "yarn", "bun"}
HTTP_CLIENTS = {"curl", "wget", "http", "https", "xh"}
WRAPPERS = {"sudo", "env", "time", "command", "exec", "nohup", "nice", "timeout", "xargs",
            "watch", "npx", "bunx", "pnpx", "doas", "caffeinate"}
WRAPPER_VALUE_FLAGS = {"-u", "-g", "-I", "-n", "-P", "-L", "-s", "-d", "-p", "--package"}
KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "}"}
SHELLS = {"bash", "sh", "zsh", "fish", "dash", "ksh"}
ASSIGN = re.compile(r"^[A-Za-z_]\w*=")
SUBSTITUTION = re.compile(r"\$\(([^()]+)\)|`([^`]+)`")
PUNCT = set("();<>|&")
KNOWN = re.compile(r"\b(" + "|".join(sorted(map(re.escape, HANDLERS), key=len, reverse=True)) + r")\b")


def cli_name(token):
    return token.rsplit("/", 1)[-1].split("@")[0].lower()


def segments(command):
    command = command.replace("\\\n", " ").replace("\n", " ; ")
    try:
        lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
        lexer.whitespace_split = True
        lexer.commenters = ""
        toks = list(lexer)
    except ValueError:
        # Unbalanced quotes (heredoc text): fall back to a plain split.
        toks = re.sub(r"([;&|()<>]+)", r" \1 ", command).replace('"', " ").replace("'", " ").split()
    segs, cur, skip = [], [], False
    for t in toks:
        if skip:
            skip = False
            continue
        if t and all(c in PUNCT for c in t):
            separator = any(c in ";|()" for c in t) or t in ("&", "&&")
            if not separator:
                # Redirection: drop the fd before it and the target after it.
                skip = True
                if cur and cur[-1].isdigit():
                    cur.pop()
            else:
                segs.append(cur)
                cur = []
            continue
        cur.append(t)
    segs.append(cur)
    return [s for s in segs if s]


def trigger_of(name, args):
    """The start of the offending command, so the prompt can point at it."""
    words = [name]
    for arg in args[:3]:
        if re.search(r"\s", arg):
            break
        words.append(arg)
    return " ".join(words)[:120]


def check_segment(toks, depth):
    toks = list(toks)
    while toks:
        name = cli_name(toks[0])
        if ASSIGN.match(toks[0]) or toks[0] in KEYWORDS:
            toks.pop(0)
        elif name in WRAPPERS:
            toks.pop(0)
            while toks and (toks[0].startswith("-") or ASSIGN.match(toks[0])
                            or (name == "timeout" and toks[0][:1].isdigit())):
                if toks.pop(0) in WRAPPER_VALUE_FLAGS and toks:
                    toks.pop(0)
            if len(toks) == 1 and " " in toks[0]:
                return check(toks[0], depth + 1)
        elif name in SHELLS:
            for i, arg in enumerate(toks[1:-1], 1):
                if re.match(r"^-\w*c$", arg):
                    return check(toks[i + 1], depth + 1)
            return None
        elif name == "eval":
            return check(" ".join(toks[1:]), depth + 1)
        else:
            break
    if not toks:
        return None
    name, args = cli_name(toks[0]), toks[1:]
    if name in PACKAGE_MANAGERS:
        hit = package_manager(name, args)
        if hit and not any(DRY_RUN.match(t) for t in args):
            return f"{name} {hit}", trigger_of(name, args)
        # pnpm wrangler deploy / pnpm exec wrangler deploy
        rest = [a for a in args if a != "--"]
        if rest and rest[0] in ("exec", "dlx", "x"):
            rest = rest[1:]
            while rest and rest[0].startswith("-"):
                rest.pop(0)
        if not rest or cli_name(rest[0]) not in HANDLERS:
            return None
        name, args = cli_name(rest[0]), rest[1:]
    handler = HANDLERS.get(name)
    if not handler:
        return None
    if name not in HTTP_CLIENTS and any(DRY_RUN.match(t) or t in HELP for t in args):
        return None
    hit = handler(name, args)
    return (f"{name} {hit}", trigger_of(name, args)) if hit else None


def check(command, depth=0):
    if depth > 3:
        return None
    for m in SUBSTITUTION.finditer(command):
        hit = check(m.group(1) or m.group(2), depth + 1)
        if hit:
            return hit
    for seg in segments(command):
        hit = check_segment(seg, depth)
        if hit:
            return hit
    return None


# MCP tools are judged by name: the first verb-like word decides.
MCP_READ = {"get", "list", "search", "read", "fetch", "query", "view", "show", "download", "wait",
            "whoami", "docs", "find", "describe", "check", "guide", "export", "status"}
MCP_WRITE = {"write", "create", "update", "delete", "remove", "send", "upsert", "add", "set",
             "upload", "move", "restore", "cancel", "edit", "spawn", "stop", "resolve",
             "duplicate", "convert", "schedule", "certify", "uncertify", "share", "unshare",
             "execute", "submit", "post", "put", "patch", "publish", "merge", "close", "archive",
             "rename", "invite", "reply", "trash", "insert", "append", "replace", "deploy",
             "trigger", "approve", "assign", "batch", "complete", "link", "unlink", "pin"}
READ_SQL = re.compile(r"^\s*(select|with|explain)\b", re.I)
MUTATING_METHOD = re.compile(r"""["'`](POST|PUT|PATCH|DELETE)["'`]""")


def check_mcp(tool, data):
    parts = tool.split("__", 2)
    if len(parts) < 3:
        return None
    server, name = parts[1], parts[2]
    label = f"{server}: {name}"
    if name.endswith("authenticate") or name.endswith("authentication"):
        return None
    # Opening a PR is allowed without asking.
    if name == "repo_pull_request_write" and data.get("action") == "create":
        return None
    words = [w for w in re.split(r"[_\-.]+", name.lower()) if w]
    if "sql" in data and "query" in words:
        return None if READ_SQL.match(str(data.get("sql"))) else label
    # Code-running API tools: read-only only when every request is a literal GET.
    if words == ["execute"] and isinstance(data.get("code"), str):
        code = data["code"]
        return label if MUTATING_METHOD.search(code) or '"GET"' not in code.replace("'", '"') else None
    for word in words:
        if word in MCP_READ:
            return None
        # Azure DevOps marks writes with _write; its *_link tools only read.
        if word in MCP_WRITE and not (word == "link" and server == "azure-devops"):
            return label
    return None


def main():
    try:
        payload = json.load(sys.stdin)
    except ValueError:
        return
    tool = payload.get("tool_name", "")
    data = payload.get("tool_input") or {}
    command = data.get("command", "") if tool == "Bash" else ""
    trigger = ""
    try:
        if tool == "Bash":
            hit = check(command)
            if hit:
                hit, trigger = hit
        elif tool.startswith("mcp__"):
            hit = check_mcp(tool, data if isinstance(data, dict) else {})
        else:
            return
    except Exception:
        # Fail towards asking, but only when one of the known CLIs is involved.
        hit = "unparsed command" if KNOWN.search(command) else None
    if hit:
        where = f" Trigger: {trigger}." if trigger else ""
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "ask",
                "permissionDecisionReason": f"May change an online service ({hit}).{where} Approve only if Claude should make this change.",
            }
        }))


if __name__ == "__main__":
    main()
