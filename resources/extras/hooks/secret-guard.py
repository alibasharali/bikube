#!/usr/bin/env python3
"""PreToolUse guard: make Claude ask before reading anything that may hold a secret.

Covers the Read and Grep tools (by path) and Bash commands (by the files and
commands they mention). Prints an "ask" decision on a match; silent otherwise.
"""
import json
import re
import sys

# Templates with no real values.
SAFE_ENV_SUFFIXES = ("example", "sample", "template", "dist", "defaults")

ENV_FILE = re.compile(r"(?:^|[\s/'\"=:(])\.env(?:\.([\w.-]+))?(?=$|[\s'\";|&)<>:])", re.I)

SECRET_PATHS = [
    (re.compile(r"\.(pem|key|p12|pfx|pkcs12|jks|keystore|kdbx?|ppk|asc|ovpn|publishsettings|cscfg|keychain(-db)?)\b", re.I), "key, certificate or credential store"),
    (re.compile(r"\.tfvars\b|\.tfstate\b|credentials\.tfrc\.json|\.terraformrc\b", re.I), "Terraform variables, state or token"),
    (re.compile(r"\bid_(rsa|dsa|ecdsa|ed25519)\b", re.I), "SSH key"),
    (re.compile(r"\.(npmrc|netrc|pgpass|git-credentials|pypirc|dockercfg|htpasswd|s3cfg|yarnrc\.yml)\b", re.I), "credentials file"),
    (re.compile(r"(^|[/~\s'\"])\.(ssh|aws|azure|kube|gnupg|gem/credentials|cargo/credentials|supabase/access-token)(/|$|\s|['\"])", re.I), "credentials directory or file"),
    (re.compile(r"\.docker/config\.json|gh/hosts\.yml|application_default_credentials|netbird/config\.json|(^|/)kubeconfig\b|\.kubeconfig\b", re.I), "credentials file"),
    (re.compile(r"(^|/)(local\.settings\.json|\.dev\.vars|\.envrc)(\b|$)", re.I), "local secrets file"),
    (re.compile(r"(^|/)\.(bash_|zsh_|sh_|z|psql_|mysql_|node_repl_|python_)?history\b", re.I), "shell or REPL history"),
    (re.compile(r"(^|/)\.(bash|zsh)rc\b|(^|/)\.(bash_|z)?profile\b|fish/config\.fish\b", re.I), "shell startup file"),
    (re.compile(r"\.vscode/sftp\.json|\.idea/WebServers\.xml|\.remote-sync\.json|sftp-config\.json", re.I), "editor deploy credentials"),
    (re.compile(r"[\w.-]*(secret|credential|passwd|password)s?[\w.-]*\.(json|ya?ml|txt|ini|conf|cfg|properties|xml|toml)\b", re.I), "secrets file"),
    (re.compile(r"(^|/)secrets?/", re.I), "secrets directory"),
]

# Manifests that only reference secrets stored elsewhere.
SAFE_SECRET_REFS = re.compile(r"(external|sealed)[-_]?secrets?[\w.-]*\.ya?ml\b", re.I)

# "<name>.env" files (prod.env); checked on file paths only, as shell text has process.env.
NAMED_ENV_FILE = re.compile(r"[\w-]\.env$", re.I)

SECRET_COMMANDS = [
    (re.compile(r"\bprintenv\b|(^|[;&|]\s*)env\s*($|[|;&>])", re.I), "prints environment variables"),
    (re.compile(r"(^|[;&|]\s*)history\b", re.I), "prints shell history"),
    (re.compile(r"\bsupabase(@\S+)?\s+(--\S+\s+)*status\b", re.I), "prints Supabase keys"),
    (re.compile(r"\bkubectl\b.*(\bget\s+secrets?\b|\bconfig\s+view\b.*--raw)", re.I), "reads Kubernetes secrets"),
    (re.compile(r"\baz\b.*\b(keyvault\s+secret\s+show|keys\s+list|credential|list-keys|show-connection-string|get-access-token)\b", re.I), "reads Azure secrets or tokens"),
    (re.compile(r"\bgh\s+auth\s+token\b|\bgcloud\b.*\bprint-(access|identity)-token\b|\bnpm\s+token\b|\bop\s+(read|item\s+get)\b", re.I), "prints an access token"),
    (re.compile(r"\bsecurity\s+find-(generic|internet)-password\b", re.I), "reads the macOS keychain"),
    (re.compile(r"\bterraform\s+output\b", re.I), "may print Terraform secrets"),
]

TOKEN_END = " \t\n'\";|&()<>"


def token_at(text, pos):
    """The whole shell word around a match, so the prompt can name what triggered it."""
    left = right = pos
    while left > 0 and text[left - 1] not in TOKEN_END:
        left -= 1
    while right < len(text) and text[right] not in TOKEN_END:
        right += 1
    return text[left:right]


def env_hit(text):
    for m in ENV_FILE.finditer(text):
        suffix = (m.group(1) or "").lower()
        if not suffix.endswith(SAFE_ENV_SUFFIXES):
            return ".env file", token_at(text, m.end() - 1)
    return None


def path_hit(text, is_path=False):
    if is_path and text.lower().endswith(tuple("." + s for s in SAFE_ENV_SUFFIXES)):
        return None
    found = env_hit(text)
    if found:
        return found
    if is_path and NAMED_ENV_FILE.search(text):
        return ".env file", text
    for pattern, label in SECRET_PATHS:
        m = pattern.search(text)
        if m and not (label == "secrets file" and SAFE_SECRET_REFS.search(m.group(0))):
            return label, token_at(text, max(m.start(), m.end() - 1))
    return None


def main():
    try:
        payload = json.load(sys.stdin)
    except ValueError:
        return
    tool = payload.get("tool_name", "")
    data = payload.get("tool_input") or {}

    hit = None
    if tool == "Read":
        hit = path_hit(data.get("file_path", ""), is_path=True)
    elif tool == "Grep":
        hit = path_hit(" ".join(str(data.get(k, "")) for k in ("path", "glob")))
    elif tool == "Bash":
        command = data.get("command", "")
        hit = path_hit(command)
        if not hit:
            for pattern, label in SECRET_COMMANDS:
                m = pattern.search(command)
                if m:
                    hit = label, m.group(0).strip(" ;&|\n")
                    break

    if hit:
        reason, trigger = hit
        trigger = " ".join(trigger.split())[:120]
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "ask",
                "permissionDecisionReason": f"May expose a secret ({reason}). Trigger: {trigger}. Approve only if Claude should see it.",
            }
        }))


if __name__ == "__main__":
    main()
