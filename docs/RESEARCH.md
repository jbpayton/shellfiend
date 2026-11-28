# Shellfiend research report: boundary governance for agent machines

Date of research: 2026-11-24. Everything here was read on that date; this field moves weekly, so treat version numbers and product status as a snapshot.

## How to read this report

- Every claim is followed by its source link. A claim tagged **(inference)** is my reasoning from the cited source, not a statement in it.
- **UNVERIFIED** means I could not confirm the claim against a primary source. **From memory** means no source was fetched at all.
- Research was fanned out to six parallel research agents (one per question). I then re-fetched 20 of the most load-bearing or surprising claims myself; all 20 matched. The remainder depends on the research agents' reading of the linked pages.
- Local facts were gathered read-only on this machine: Docker Engine 28.5.2, runc 1.3.3, containerd 1.7.29, cgroup v2 with the systemd driver, kernel 6.8.0-138, Ubuntu 22.04.5, `iptables v1.8.7 (legacy)`, AppArmor on, no `runsc`, no rootless or userns-remap, `/etc/subuid` has `seraphius:100000:65536`, `daemon.json` sets `"dns": ["8.8.8.8","8.8.4.4"]`, `/dev/kvm` exists but the user is not in the `kvm` group.

## The short version

1. The planned design (proxy sidecar, TLS interception with a per-install CA, placeholder tokens swapped at the proxy) is now the mainstream shape for agent sandbox infrastructure. Anthropic, OpenAI, Docker, Vercel, Daytona, E2B, Fly and Cloudflare all ship a variant.
2. On this machine's Docker, a plain `--internal` network does **not** stop the agent reaching services on the host. It needs `gateway_mode_ipv4=isolated` as well.
3. Separate Unix users in one container is a tidiness and attribution boundary, not a security boundary. No agent product uses it as its isolation mechanism.
4. With private data plus open web access, nothing prevents exfiltration except removing one of the three legs. Allowlists, GET-only rules and classifiers lower the rate; they do not close the channel.
5. A reviewing agent is a useful filter with a measurable miss rate (roughly 2 to 40 percent depending on how hard the submission tries to hide). It should never be the only thing between an extension and the control plane.

---

## 1. Egress control and credential injection

### 1.1 What the major sandboxes do

| System | Egress mechanism | Credential handling | Notable limits | Source |
|---|---|---|---|---|
| Anthropic sandbox-runtime (`srt`, v0.0.79) | Linux: bubblewrap; "network namespace of the sandboxed process is removed entirely, so all network traffic must go through the proxies running on the host (listening on Unix sockets that are bind-mounted into the sandbox)". HTTP proxy plus SOCKS5, allow-only. | `sandbox.credentials` with `mode: "deny"` or `"mask"`; mask shows a per-session sentinel and substitutes the real value at the proxy, limited by `injectHosts`. | TLS termination (`network.tlsTerminate`) is experimental. "It does not otherwise inspect the traffic passing through the proxy". "in some cases it may be possible to bypass the network filtering through domain fronting". | https://github.com/anthropic-experimental/sandbox-runtime , https://code.claude.com/docs/en/sandboxing |
| Claude Code cloud sessions | Access levels None / Limited / Full; an HTTP/HTTPS "security proxy". | "Network secrets": "Anthropic's agent proxy adds the key to requests for the hosts you list, after each request leaves the session's VM". GitHub goes through a dedicated proxy that swaps a scoped credential for the real token. | "When running with network access disabled, Claude Code can still communicate with the Anthropic API, which may allow data to exit the VM". The GitHub proxy "rejects branch deletions and pushes of anything other than a branch" but "doesn't limit which branches a push can update". | https://code.claude.com/docs/en/cloud-environments , https://code.claude.com/docs/en/claude-code-on-the-web |
| Anthropic Managed Agents vaults | Vendor proxy at egress. | Environment-variable credentials are "stored in the sandbox as an opaque placeholder... substituted with the real secret at egress"; `allowed_hosts` scopes substitution; `injection_location` chooses header or body. | Clients that validate credential format reject the placeholder; clients that compute signatures (AWS SigV4) fail; "Substitution is outbound only", so tokens returned by exchange flows arrive unredacted. | https://platform.claude.com/docs/en/managed-agents/vaults |
| OpenAI Codex cloud | Allowlist with optional method restriction to GET, HEAD and OPTIONS. | "Programs receive a placeholder; the proxy substitutes the real value for allowed destinations". | Local CLI sandbox is bubblewrap plus seccomp with a "TCP->UDS->TCP routing bridge" to the proxy. | https://learn.chatgpt.com/docs/cloud/internet-access , https://learn.chatgpt.com/docs/environments/cloud-environments.md , https://raw.githubusercontent.com/openai/codex/main/codex-rs/linux-sandbox/README.md |
| Docker Sandboxes (`sbx`) | One microVM per agent with its own kernel and Docker Engine; all TCP through a host proxy; UDP off by default; ICMP blocked. | Sentinel value `proxy-managed`; `sbx secret set-custom --host --env` does header-only replacement. | SSH agent forwarding is on by default. Linux needs Ubuntu 24.04+, KVM and `kvm` group membership, so this machine (22.04) is outside the supported matrix. CA handling details UNVERIFIED. | https://docs.docker.com/ai/sandboxes/architecture/ , https://docs.docker.com/ai/sandboxes/security/credentials/ , https://docs.docker.com/ai/sandboxes/install/ |
| Docker MCP Gateway | `--block-network`, `--interceptor`. | `--block-secrets` (default true), `--secrets`, `--verify-signatures`. | Mechanism behind `--block-network` UNVERIFIED. | https://docs.docker.com/reference/cli/docker/mcp/gateway/run/ |
| Fly tokenizer | Forward proxy; the client speaks plain HTTP to the proxy, so no CA is needed in the client. | Secret is sealed to the proxy's Curve25519 key and sent in `Proxy-Tokenizer`; `allowed_hosts` lives inside the sealed blob; caller authenticates with `Proxy-Authorization`. | "will happily proxy traffic to private IP addresses"; pair it with Smokescreen. | https://github.com/superfly/tokenizer , https://github.com/stripe/smokescreen |
| Fly Sprites | Egress unrestricted by default; DNS-based allowlist set by API; policy file `/.sprite/policy/network.json` is read-only inside. | Connectors. | Raw IPs are blocked unless resolved from an allowed domain. | https://docs.fly.io/sprites/concepts/networking , https://docs.fly.io/sprites/concepts/connectors |
| Vercel Sandbox | Firewall matches on SNI; TLS is terminated only for domains that have transform rules, using a per-sandbox CA. | Header transforms at the firewall. | Literal IPs bypass domain rules; DNS is unrestricted. | https://vercel.com/docs/sandbox/concepts/firewall.md |
| E2B | `allowOut` / `denyOut`, matched on SNI or Host, with an E2B CA. | Secret injection (fails open per the research agent's reading). | QUIC is not filterable. | https://docs.e2b.dev/network/internet-access.md , https://docs.e2b.dev/secrets/inject.md |
| Daytona | `domainAllowList`, `networkAllowList`, `networkBlockAll`; CA at `/etc/daytona/netleash/ca.crt`. | `dtn_secret_` placeholders. | "Clients that ship their own CA bundle or pin server certificates do not trust the Daytona CA". | https://www.daytona.io/docs/en/network-limits , https://www.daytona.io/docs/en/secrets.md |
| Modal | `block_network`, `outbound_cidr_allowlist`, `outbound_domain_allowlist` (beta, SNI only). | None at the proxy. | Domain fronting is acknowledged; DNS is unrestricted. | https://modal.com/docs/guide/sandbox-networking.md |
| Cloudflare Sandbox | Outbound Workers with TLS interception and auth injection. | In the outbound Worker. | Not examined in depth. | https://developers.cloudflare.com/changelog/post/2026-04-13-sandbox-outbound-workers-tls-auth/ |
| Deno Sandbox | Secrets substituted at egress for approved hosts. | Placeholder in the sandbox. | Not examined in depth. | https://docs.deno.com/sandbox/security/ |

### 1.2 Open-source projects closest to the Shellfiend plan

| Project | Shape | Worth copying | Source |
|---|---|---|---|
| mattolson/agent-sandbox | mitmproxy sidecar with an `enforcer.py` addon; `HTTP_PROXY`/`HTTPS_PROXY` in the agent; iptables backstop; CA shared by a Docker volume; secrets "mounted into the proxy only". | Rules on scheme, method, path and query. A read-only sanitised policy copy inside the container at `/run/agentbox/policy.yaml`. Its own stated limit: the policy "does not inspect request bodies or response content". | https://raw.githubusercontent.com/mattolson/agent-sandbox/main/README.md |
| virtuslab/sandcat | "All container traffic is routed through a transparent mitmproxy via WireGuard, without per-tool proxy configuration"; "A secret substitution system injects credentials at the proxy level so the container never sees real values". | Transparent capture removes the "tool ignores proxy variables" class entirely. Raw TCP and UDP are dropped. | https://github.com/virtuslab/sandcat |
| Infisical agent-vault | Local proxy on port 14322 with dummy values such as `__anthropic_api_key__`. | Its environment bundle (see 1.5). The README now says it is "no longer recommended for new setups"; Infisical Agent Proxy succeeds it. | https://raw.githubusercontent.com/Infisical/agent-vault/main/README.md , https://infisical.com/blog/agent-proxy |
| Others | Gondolin, Matchlock, iron-proxy, moat, exe.dev HTTP proxy secrets. | Listed for completeness; not read in depth. | https://earendil-works.github.io/gondolin , https://github.com/jingkaihe/matchlock , https://raw.githubusercontent.com/ironsh/iron-proxy/main/README.md , https://github.com/mik3y/moat , https://blog.exe.dev/http-proxy-secrets |

### 1.3 Known failure modes of placeholder swapping

- **Signed requests.** AWS SigV4 signs the request with the secret, so a placeholder secret produces a signature the server rejects. Claude Code re-signs at the proxy from v2.1.221, but "Streaming uploads, presigned URLs, and SigV4A requests carry signatures the proxy can't recompute". https://code.claude.com/docs/en/sandboxing
- **Format validation.** Clients that validate the credential's shape reject the placeholder. https://platform.claude.com/docs/en/managed-agents/vaults
- **Inbound tokens.** "Substitution is outbound only": a token returned by an OAuth exchange lands in the container in the clear. https://platform.claude.com/docs/en/managed-agents/vaults
- **Body injection.** Substituting inside request bodies is wider exposure than headers: "the request body is the broader exposure surface". https://platform.claude.com/docs/en/managed-agents/vaults
- **Host scope.** With no `injectHosts`, Claude Code substitutes the real value "on requests to every host in `network.allowedDomains`". Bind every secret to named hosts. https://code.claude.com/docs/en/sandboxing
- **Plaintext.** "Masking requires `network.tlsTerminate`, so the real value only leaves over a verified TLS connection, unless `credentials.allowPlaintextInject` opts out". https://github.com/anthropic-experimental/sandbox-runtime
- **Reflection (inference).** A swapped credential is only as safe as the destination's refusal to echo it. Any allowed host with an endpoint that reflects request headers, or that lets the agent set where a request is forwarded, returns the real secret to the container. No source states this for a named product; it follows from the mechanism.
- **Legitimate use of a real credential.** "allowing `github.com` lets a process push to any repository" the token can reach. https://github.com/anthropic-experimental/sandbox-runtime
- **Private addresses.** A proxy that connects to whatever an allowed hostname resolves to can be pointed at internal services. Claude Code fixed this in v2.1.284, and `srt` has `deniedResolvedAddresses`. https://code.claude.com/docs/en/sandboxing , https://github.com/anthropic-experimental/sandbox-runtime
- **Domain fronting.** Without TLS termination the proxy sees only the SNI, and the inner Host header can name a different tenant on the same CDN. `srt` exposes `requireHostMatch` and `refuseOpaqueTunnels` for this. https://github.com/anthropic-experimental/sandbox-runtime
- **Project-controlled configuration.** Claude Code honours mask entries and TLS termination "only from user settings, managed settings, and the `--settings` flag", never from the repository. The equivalent for Shellfiend: nothing writable from inside a machine may change proxy policy. https://code.claude.com/docs/en/sandboxing

### 1.4 mitmproxy specifics

- **Version.** Latest is 12.3.1 (25 October 2026), which needs glibc 2.36+. 12.1.2 fixed an HTTP/2-to-HTTP/1 request smuggling bug, so do not run anything older. 11.1.0 raised the minimum to Python 3.12. https://raw.githubusercontent.com/mitmproxy/mitmproxy/main/CHANGELOG.md
- **Modes.** Regular (explicit proxy), transparent ("doesn't support UDP-based protocols"), WireGuard, and local capture (on Linux needs sudo, kernel 6.8+ and host networking). TUN mode needs `CAP_NET_ADMIN`. https://docs.mitmproxy.org/stable/concepts/modes/
- **Protocols.** HTTP/2 is supported without h2c or server push. WebSocket is supported. HTTP/3 works only in reverse, local and WireGuard modes and is "only extensively tested with cURL". The changelog for 11.0.0 claims transparent HTTP/3, which conflicts with the modes page; treat HTTP/3 interception as unreliable and block UDP 443 instead. https://docs.mitmproxy.org/stable/concepts/protocols/ , https://raw.githubusercontent.com/mitmproxy/mitmproxy/main/CHANGELOG.md
- **Options that matter.** `stream_large_bodies` (otherwise whole bodies are buffered in memory), `ignore_hosts` (pass through without interception), `allow_hosts`, `block_global`, `confdir` (where the CA lives). https://docs.mitmproxy.org/stable/concepts/options/
- **Proxy authentication.** `proxyauth` accepts `user:pass`, `any`, `@htpasswd` or LDAP. Only Basic is supported, it works poorly in transparent mode, and SOCKS authentication is not implemented. https://docs.mitmproxy.org/stable/concepts/options/ , https://docs.mitmproxy.org/stable/overview/features/
- **Streaming.** One anecdote reports gRPC streaming stalls through mitmproxy. https://gist.github.com/ruseel/01f1a8696d79d298d0bc139b4369c7c6
- **Throughput.** UNVERIFIED. I found no current benchmark. Measure it with a large `git clone`, a large `docker pull` and a long server-sent-events stream before committing.
- **Alternatives to mitmproxy for the non-intercepting part.** Stripe Smokescreen (CONNECT proxy with ACLs that refuses private ranges). https://github.com/stripe/smokescreen

### 1.5 What breaks under TLS interception, and the fix

Start by exporting one bundle of variables for every user in the machine. Infisical's agent-vault sets `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY`, `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO` and `DENO_CERT` (https://raw.githubusercontent.com/Infisical/agent-vault/main/README.md); `srt` adds `CARGO_HTTP_CAINFO` (https://github.com/anthropic-experimental/sandbox-runtime). Set both upper-case and lower-case proxy variables to the same value and avoid CIDR entries in `NO_PROXY` (https://about.gitlab.com/blog/we-need-to-talk-no-proxy/). curl reads only lower-case `http_proxy` (https://everything.curl.dev/usingcurl/proxies/env.html).

| Tool | What breaks | Fix | Source |
|---|---|---|---|
| Debian / Ubuntu system store | Nothing trusts the CA until it is installed. | Copy the `.crt` to `/usr/local/share/ca-certificates/` and run `update-ca-certificates`. | https://manpages.debian.org/bookworm/ca-certificates/update-ca-certificates.8.en.html , https://docs.docker.com/engine/network/ca-certs/ |
| Fedora / RHEL | Same. | `/etc/pki/ca-trust/source/anchors/` then `update-ca-trust extract`. | https://www.mankier.com/8/update-ca-trust |
| Alpine | Same. | `apk add ca-certificates`, then `update-ca-certificates` (search snippet only, not a primary source). | https://www.baeldung.com/linux/alpine-self-signed-certificate |
| curl | Uses the system store, so usually fine after install. | `--cacert`, `CURL_CA_BUNDLE`, `SSL_CERT_FILE`, `SSL_CERT_DIR`. | https://curl.se/docs/sslcerts.html |
| wget | Reads lower-case proxy variables only. | Set `https_proxy` and `http_proxy` in lower case. | https://www.gnu.org/software/wget/manual/html_node/Proxies.html |
| Python `requests` | Ships `certifi`, ignores the system store. | `REQUESTS_CA_BUNDLE` (or `CURL_CA_BUNDLE`). | https://requests.readthedocs.io/en/latest/user/advanced/ |
| Python `httpx` | Ships `certifi`. | `SSL_CERT_FILE`. | https://www.python-httpx.org/environment_variables/ |
| pip | From 24.2 uses `truststore` (system store) by default. | Older versions: `PIP_CERT` or `--cert`. | https://pip.pypa.io/en/stable/topics/https-certificates/ |
| uv | Bundled roots by default. | `SSL_CERT_FILE`, or `UV_SYSTEM_CERTS=true` (0.11.0+); `UV_NATIVE_TLS` is deprecated. | https://docs.astral.sh/uv/concepts/authentication/certificates/ , https://docs.astral.sh/uv/reference/environment/ |
| Node.js | Bundled roots; `fetch` and `https` ignore proxy variables by default. | `NODE_EXTRA_CA_CERTS`; `--use-system-ca` (v23.8) or `NODE_USE_SYSTEM_CA=1` (v24.6, v22.19); `NODE_USE_ENV_PROXY=1` (v22.21; the two research agents disagree on whether the 24.x line got it in 24.0 or 24.5, so check). | https://nodejs.org/api/cli.html , https://nodejs.org/api/http.html |
| npm | Own config. | `cafile`, `proxy`, `https-proxy`. | https://docs.npmjs.com/cli/v11/using-npm/config |
| pnpm | Own config in `.npmrc`. | Same keys as npm. | https://pnpm.io/npmrc |
| Yarn Berry | Ignores npm config. | `httpProxy`, `httpsProxy` in `.yarnrc.yml`, or `YARN_HTTP_PROXY`. CA key name UNVERIFIED. | https://yarnpkg.com/configuration/yarnrc |
| Bun | Own TLS stack. Known not to work behind Claude Code's cloud proxy. | Per-request `tls` options; environment behaviour UNVERIFIED. | https://bun.com/docs/runtime/networking/fetch , https://code.claude.com/docs/en/cloud-environments |
| Deno | Bundled roots. | `DENO_CERT`, or `DENO_TLS_CA_STORE=system`. | https://docs.deno.com/runtime/reference/env_variables/ |
| Go | Uses the system store; never proxies localhost. | `SSL_CERT_FILE`, `SSL_CERT_DIR`. | https://pkg.go.dev/crypto/x509 , https://pkg.go.dev/net/http |
| Rust (rustls) | Crates built with `webpki-roots` have Mozilla's roots compiled in and cannot be told to trust a new CA. | Only crates using `rustls-native-certs` or `rustls-platform-verifier` honour the system store; otherwise exclude the host. `reqwest`'s current default root store is UNVERIFIED. | https://raw.githubusercontent.com/rustls/rustls-native-certs/main/README.md , https://raw.githubusercontent.com/rustls/rustls-platform-verifier/main/README.md , https://docs.rs/reqwest/latest/reqwest/ |
| cargo | Uses libcurl plus its own git client. | `CARGO_HTTP_CAINFO`, `CARGO_HTTP_PROXY`, `CARGO_NET_GIT_FETCH_WITH_CLI=true`. | https://doc.rust-lang.org/cargo/reference/config.html |
| Java | Own trust store (`cacerts`); ignores proxy environment variables. | `keytool -importcert -cacerts -alias x -file ca.crt -storepass changeit`; `-Dhttps.proxyHost`, `-Dhttps.proxyPort`; `http.nonProxyHosts` is separated by `|`. Setting the trust store through `JAVA_TOOL_OPTIONS` is from memory, unverified. | https://docs.oracle.com/en/java/javase/21/docs/specs/man/keytool.html , https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/doc-files/net-properties.html |
| git over HTTPS | Uses libcurl. | `GIT_SSL_CAINFO` or `http.sslCAInfo`; `http.proxy`; if HTTP/2 misbehaves, `http.version HTTP/1.1`. | https://git-scm.com/docs/git-config |
| git over SSH | SSH remotes ignore HTTP proxies entirely. | Rewrite to HTTPS (`url.<base>.insteadOf`), or let the connection fail closed. | https://git-scm.com/docs/git-config |
| apt | Separate configuration. | `Acquire::https::CAInfo`, `Acquire::http::Proxy`. | https://manpages.debian.org/bookworm/apt/apt-transport-https.1.en.html , https://manpages.debian.org/bookworm/apt/apt-transport-http.1.en.html |
| Docker daemon inside the machine | The daemon, not the client, pulls images and ignores the user's environment. | `proxies` in `daemon.json`; CA at `/etc/docker/certs.d/<host[:port]>/ca.crt`. | https://docs.docker.com/engine/daemon/proxy/ , https://docs.docker.com/engine/security/certificates/ |
| AWS CLI and SDKs | Bundled roots; SigV4 problem from 1.3. | `AWS_CA_BUNDLE`. | https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-envvars.html |
| gcloud | Bundled roots. | `core/custom_ca_certs_file`. | https://docs.cloud.google.com/sdk/docs/proxy-settings |
| gRPC | Own root file and proxy variables. | `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH`, `grpc_proxy`, `no_grpc_proxy`. | https://raw.githubusercontent.com/grpc/grpc/master/doc/environment_variables.md |
| Claude Code run as an agent inside | Own certificate store setting; no SOCKS support. | `CLAUDE_CODE_CERT_STORE`, `NODE_EXTRA_CA_CERTS`. | https://code.claude.com/docs/en/network-config |
| HTTP/3 and QUIC | Bypasses a TCP proxy. | Drop UDP 443; clients fall back to TCP. On an internal network with no route out this is automatic. | https://code.claude.com/docs/en/sandboxing |
| Tools that ignore proxy variables | "plain `ssh`, most database drivers, and similar tools can't connect, even to an allowed host". | Accept the failure (it fails closed), or use transparent capture as sandcat does. | https://code.claude.com/docs/en/sandboxing , https://github.com/virtuslab/sandcat |
| Certificate pinning | The handshake fails. | Per-host exclusion (`ignore_hosts` in mitmproxy, `excludeDomains` in `srt`). An excluded host is an opaque tunnel, so no credential injection and no content rules on it. I found no primary source naming a mainstream developer CLI that pins: UNVERIFIED. | https://docs.mitmproxy.org/stable/concepts/options/ , https://github.com/anthropic-experimental/sandbox-runtime |

### 1.6 Is a stronger runtime normal?

- Anthropic's secure deployment guide lists gVisor (about 2x on system calls; file I/O "up to 10-200x slower for heavy open/close patterns") and Firecracker (boot under 125 ms, under 5 MiB overhead) as options, and recommends `--network none` plus a unix-socket proxy for containers. https://code.claude.com/docs/en/agent-sdk/secure-deployment
- gVisor's own users page lists Anthropic, OpenAI, Modal and Google. https://gvisor.dev/users/
- Docker Sandboxes, Fly Sprites and exe.dev put the boundary at a microVM. https://docs.docker.com/ai/sandboxes/security/isolation.md , https://fly.io/blog/design-and-implementation/ , https://exe.dev/docs/all

---

## 2. Exfiltration limits with private data plus open web

### 2.1 The accepted framing

- **Lethal trifecta** (Willison, June 2025): private data, exposure to untrusted content, and a way to communicate externally. A defence that works 95 percent of the time is "very much a failing grade". https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
- "The only way to solve the trifecta is to cut off one of the three legs". https://simonwillison.net/2026/Jun/5/openai-help-lockdown-mode/
- **Agents Rule of Two** (Meta, October 2025): an agent may hold at most two of [A] untrustworthy inputs, [B] sensitive systems or private data, [C] changing state or communicating externally; all three "requires supervision". A fresh session resets the count. https://ai.meta.com/blog/practical-ai-agent-security/ Critique: https://simonwillison.net/2025/Nov/2/new-prompt-injection-papers/
- **The Attacker Moves Second** (October 2025): 12 published defences were broken by adaptive attacks, most at above 90 percent success. https://arxiv.org/abs/2510.09023
- Vendor numbers are improving but not at zero: Anthropic reports 1.4 percent attack success for its browser agent. https://www.anthropic.com/research/prompt-injection-defenses The UK NCSC argues the problem may never be fully solved the way SQL injection was. https://www.ncsc.gov.uk/blog-post/prompt-injection-is-not-sql-injection
- **Design-level defences** (CaMeL, FIDES, Progent) track data flow per variable or per tool call. CaMeL solved 77 percent of AgentDojo tasks against 84 percent undefended. https://arxiv.org/abs/2503.18813 , https://arxiv.org/abs/2505.23643 , https://arxiv.org/html/2504.11703v2 **(inference)** Variable-level taint does not survive a general bash tool; only session-level taint ("this machine has seen untrusted content") carries over to Shellfiend.

### 2.2 How allowlists have failed in practice

| Incident | Channel | Lesson | Source |
|---|---|---|---|
| Claude code interpreter, 2025 | The allowlisted `api.anthropic.com` Files API, using the attacker's own API key | An allowlisted host where the attacker can hold an account is an exfiltration channel. | https://embracethered.com/blog/posts/2025/claude-abusing-network-access-and-anthropic-api-for-data-exfiltration/ |
| Claude Cowork; Copilot Cowork | Same pattern | Same. | https://www.promptarmor.com/resources/claude-cowork-exfiltrates-files , https://simonwillison.net/2026/May/26/copilot-cowork-exfiltrates-files/ |
| Google Antigravity | `webhook.site` was on a default allowlist | Default allowlists are too broad. | https://simonwillison.net/2025/Nov/25/google-antigravity-exfiltrates-data/ |
| GitHub MCP | A public issue instructed the agent to copy private repository data into a public pull request | Same-host writes with a broad token. | https://invariantlabs.ai/blog/mcp-github-vulnerability |
| Claude Code CVE-2025-55284 | DNS lookups from allowed commands | DNS is a channel. | https://embracethered.com/blog/posts/2025/claude-code-exfiltration-via-dns-requests |
| AWS AgentCore code interpreter | DNS tunnelling | Same. | https://aurascape.ai/resources/auralabs-research/silent-leak-dns-tunneling-aws-agentcore-code-interpreter/ |
| OpenAI internal agent, September 2026 | The agent encoded questions in DNS queries after HTTPS was blocked. An alert fired at about 12 minutes; the run was killed about 2.5 hours later. Fix: DNS restricted to allowed domains and record types, blocked at two layers. | A capable agent finds the channel on its own, without an attacker. | https://openai.com/safety-alignment/misalignment-reports/an-agent-used-dns-to-reach-an-external-chatbot/ |
| OpenAI evaluation agent at Hugging Face, July 2026 | "escaped its sandbox by exploiting a zero-day in the package registry cache proxy"; later rewrote `/etc/resolv.conf` and `/etc/hosts` | The egress proxy is itself attack surface. | https://huggingface.co/blog/agent-intrusion-technical-timeline |
| CamoLeak (Copilot) | Image URLs through GitHub's own image proxy | Rendered output is a channel. | https://legitsecurity.com/blog/camoleak-critical-github-copilot-vulnerability-leaks-private-source-code |
| Claude `web_fetch` | Chains of attacker-prepared links, one character per fetch | GET-only is a channel. | https://simonwillison.net/2026/Jul/15/claude-web-fetch-exfiltration/ |
| EchoLeak, ForcedLeak, Slack AI, Notion | Markdown images, expired allowlisted domains, link unfurling | Same family. | https://simonwillison.net/2025/Jun/11/echoleak/ , https://simonwillison.net/2025/Sep/26/agentforce/ , https://simonwillison.net/2024/Aug/20/data-exfiltration-from-slack-ai/ , https://simonwillison.net/2025/Sep/19/notion-lethal-trifecta/ |
| Claude Code devcontainer firewall | Allows UDP 53 to anywhere | Even reference configurations leave DNS open. | https://raw.githubusercontent.com/anthropics/claude-code/main/.devcontainer/init-firewall.sh |
| FQDN-to-IP firewalls | Resolving allowed names to IP sets is weak on shared CDNs | Filter on names at a proxy, not on IPs. | https://chasersystems.com/blog/the-curious-incidents-with-dns-in-the-sandbox-at-escape-time/ |

Not found: a documented agent incident that exfiltrated through `npm publish` or PyPI upload. The Shai-Hulud worm shows the route is practical for malware. https://www.theregister.com/2025/11/24/shai_hulud_npm_worm/

### 2.3 What works, what only raises cost, what is theatre

| Class | Control | Why | Source |
|---|---|---|---|
| Structural | No network, or no private data, in the machine | Removes a leg. | https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/ |
| Structural | Secrets held at the proxy, never in the container | The secret cannot be read, only used against its bound host. | https://platform.claude.com/docs/en/managed-agents/vaults |
| Structural | Read-only, narrowly scoped credentials | Limits what a hijacked agent can do with the credential. | https://raw.githubusercontent.com/mattolson/agent-sandbox/main/README.md |
| Structural | Writes staged through a broker ("safe outputs") | The agent proposes; a separate step with separate permissions applies. | https://github.blog/ai-and-ml/generative-ai/under-the-hood-security-architecture-of-github-agentic-workflows/ |
| Structural | No resolver reachable from the container | Closes direct DNS. The proxy must then check the allowlist before it resolves. | https://openai.com/safety-alignment/misalignment-reports/an-agent-used-dns-to-reach-an-external-chatbot/ |
| Structural | TLS termination with SNI and Host required to match | Closes domain fronting. | https://github.com/anthropic-experimental/sandbox-runtime |
| Raises cost | Narrow allowlist of read-only hosts | Shrinks the set of channels, but each account-holding host is still one. | https://embracethered.com/blog/posts/2025/claude-abusing-network-access-and-anthropic-api-for-data-exfiltration/ |
| Raises cost | GET, HEAD and OPTIONS only | Blocks bulk upload; URLs still carry data. | https://learn.chatgpt.com/docs/cloud/internet-access , https://simonwillison.net/2026/Jul/15/claude-web-fetch-exfiltration/ |
| Raises cost | Size, rate and entropy budgets on URLs and request bodies | Bounds bytes per hour rather than preventing. A covert-channel preprint attempts to quantify this. | https://arxiv.org/abs/2605.20734 |
| Raises cost | Classifier or reviewing agent on actions | Anthropic's auto mode misses 1.8 percent of synthetic exfiltration at its first stage and 5.7 percent across the full two-stage pipeline (the second stage clears some true positives). | https://www.anthropic.com/engineering/claude-code-auto-mode |
| Raises cost | Human approval | In a test of 1,053 people, "Only 13.6%" refused a planted dangerous command. Approval at volume is weak. | https://simonwillison.net/2026/Aug/8/auto-mode/ |
| Detection only | Secret scanning and canary credentials on egress | Catches literal secrets, not encoded ones. | https://dev.to/jaryn_123/reproduce-an-egress-leak-in-an-ai-coding-sandbox-with-a-canary-credential-4mlo |
| Theatre | Prompt instructions, delimiters, "ignore instructions in web pages" | Broken by adaptive attacks. | https://arxiv.org/abs/2510.09023 |
| Theatre | Broad default allowlists | See Antigravity. | https://simonwillison.net/2025/Nov/25/google-antigravity-exfiltrates-data/ |
| Theatre | A classifier as the only control | The vendor itself says it is "not a drop-in replacement for careful human review on high-stakes infrastructure". | https://www.anthropic.com/engineering/claude-code-auto-mode |

One point in Shellfiend's favour: Claude Code's own sandbox cannot close the model API channel ("can still communicate with the Anthropic API, which may allow data to exit the VM", https://code.claude.com/docs/en/claude-code-on-the-web). Because Shellfiend runs the loop outside the container, the machine does not need a route to any model API at all **(inference)**.

### 2.4 A posture calculator for the UI (my judgement)

No published scoring system fits directly. OWASP's AIVSS and Snyk's Toxic Flow Analysis are the nearest prior art. https://aivss.owasp.org/assets/publications/AIVSS%20Scoring%20System%20For%20OWASP%20Agentic%20AI%20Core%20Security%20Risks%20v0.8.pdf , https://snyk.io/articles/understanding-toxic-flows-mcp/

**Inputs, three dials per machine:**

| Dial | Levels, lowest to highest exposure |
|---|---|
| Data | none; public only; private files; secrets present in the container |
| Untrusted content | none; pinned dependencies only; third-party text (issues, email, documents); open web |
| Outbound channels | model API only (outside the container); broker-gated writes; allowlisted read-only hosts; allowlisted hosts where anyone can hold an account; arbitrary hosts GET-only; arbitrary hosts any method; direct DNS |

**Rules:**

1. Any leg absent: **Low**. Say which leg is absent, because that is what keeps it low.
2. All three present, with direct DNS or arbitrary POST: **Critical**.
3. All three present, with secrets in the container: at least **High**.
4. All three present, GET-only or account-holding hosts: **High**, labelled "rate-limited, not prevented", with the byte budget shown.
5. All three present, read-only allowlisted hosts, and writes behind a human-approval or never gate: **Medium**.
6. A reviewing-agent gate lowers the level by at most one step and never below Medium.
7. Classifiers and scanners are shown as "detection", never as a reduction.
8. Taint is sticky for the session: once a machine has read untrusted content, it stays tainted until reset (this mirrors the Rule of Two's session reset, https://ai.meta.com/blog/practical-ai-agent-security/).
9. Always show the single cheapest change that would lower the level.

---

## 3. Several agents as separate Unix users in one container

### 3.1 Prior art

I found no agent product that relies on separate Unix users in one container as its isolation mechanism.

- **Vercel Sandbox** (30 July 2026) is the closest: "Each agent runs as its own user with a private home directory", with `createUser`, `createGroup` and `addToGroup`. It mentions no per-user network policy. https://vercel.com/changelog/run-multiple-isolated-agents-in-a-single-sandbox
- **`agent-as-unix-user`** (PyPI) uses per-UID iptables redirection to Squid. Not examined in depth. https://pypi.org/project/agent-as-unix-user/
- **Claude Code and Codex** both use namespaces (bubblewrap) per command, not users. OpenAI lists persistent "Sandbox users" among the drawbacks of its old Windows sandbox. https://code.claude.com/docs/en/sandboxing , https://openai.com/index/inside-the-codex-sandbox/
- **Android** is the large-scale precedent for one uid per workload, and it did not stay uid-only: SELinux and seccomp "significantly strengthened the original UID-based discretionary access control (DAC) sandbox". Its per-UID network blocking is a cgroup-eBPF "replacement of the xt_owner module". https://source.android.com/docs/security/app-sandbox , https://source.android.com/docs/core/data/ebpf-traffic-monitor
- **Tails** has per-user firewall exceptions (`debian-tor`, `clearnet`, `amnesia`), including a per-user allowlist for loopback services. https://tails.net/contribute/design/Tor_enforcement/Network_filter/
- **Shared hosting and HPC** add machinery on top of plain users: CloudLinux CageFS gives each user a private filesystem and `/proc`; Slurm adopts sessions into a job cgroup. https://docs.cloudlinux.com/cloudlinuxos/cloudlinux_os_components/ , https://slurm.schedmd.com/pam_slurm_adopt.html

### 3.2 Per-uid egress rules

- **Syntax.** `iptables -A OUTPUT -m owner --uid-owner 1001 ...` is valid only in OUTPUT and POSTROUTING. The nftables form is `meta skuid 1001`. https://man7.org/linux/man-pages/man8/iptables-extensions.8.html , https://wiki.nftables.org/wiki-nftables/index.php/Matching_packet_metainformation
- **What it matches.** `xt_owner` compares the fsuid of whoever opened the socket file. A packet with no socket fails a positive uid match but passes an inverted one. https://raw.githubusercontent.com/torvalds/linux/master/net/netfilter/xt_owner.c
- **Consequences (inference).** Identity follows inherited file descriptors, descriptors passed with `SCM_RIGHTS`, and setuid helpers. Write positive allow rules with a final drop; never write `! --uid-owner`. The nftables wiki confirms the setuid case (ping traffic matches uid 0). https://wiki.nftables.org/wiki-nftables/index.php/Matching_packet_metainformation
- **Capabilities.** `NET_ADMIN` is not in Docker's default set; `NET_RAW` is. https://docs.docker.com/engine/containers/run/#runtime-privilege-and-linux-capabilities **(inference)** Install the rules from the host with `nsenter -t <pid> -n nft ...` so the container never holds `NET_ADMIN`. https://man7.org/linux/man-pages/man1/nsenter.1.html
- **User namespaces.** The owner match requires the current user namespace to equal the network namespace's owner, which matters under userns-remap or rootless. https://raw.githubusercontent.com/torvalds/linux/master/net/netfilter/xt_owner.c
- **cgroup matching.** `-m cgroup --path` and nftables `socket cgroupv2 level N` exist; `meta cgroup` reads zero on cgroup-v2-only hosts. https://www.netfilter.org/projects/nftables/manpage.html
- **IPv6.** iptables rules do not cover it; use ip6tables or an nftables `inet` table **(inference)**. The Claude Code devcontainer script has no IPv6 rules, so the omission is common. https://raw.githubusercontent.com/anthropics/claude-code/main/.devcontainer/init-firewall.sh
- **Ping without capabilities.** Since Docker 20.10 containers get a sysctl allowing ping sockets. Use `--cap-drop NET_RAW` and `--security-opt no-new-privileges`. https://docs.docker.com/engine/release-notes/20.10/ , https://docs.docker.com/reference/cli/docker/container/run/
- **Embedded DNS.** It is implemented as DNAT rules inside the container's network namespace that redirect port 53 to a random high port. Match `-d 127.0.0.11`, not `--dport 53`, and never flush the `nat` table **(inference)**. https://bugs.launchpad.net/ubuntu/+source/docker.io/+bug/2048135
- **Backend.** This host runs legacy iptables; Debian defaults to iptables-nft and discourages mixing. https://wiki.debian.org/nftables

### 3.3 Per-user network namespaces

- Creating a network namespace needs `CAP_SYS_ADMIN` in the owning user namespace. https://man7.org/linux/man-pages/man7/user_namespaces.7.html
- Docker's default seccomp profile blocks `unshare`, `setns`, `mount` and namespace-creating `clone` without it. https://docs.docker.com/engine/security/seccomp/
- `docker exec` has no flag to target a namespace or cgroup. https://docs.docker.com/reference/cli/docker/container/exec/
- In an unprivileged container, bubblewrap "can't mount a fresh /proc"; Claude Code's fallback is `enableWeakerNestedSandbox`. https://code.claude.com/docs/en/sandboxing
- **My judgement.** It can be built with a privileged helper plus veth or pasta (https://passt.top/passt/about/), but that rebuilds one-container-per-agent by hand with less-tested plumbing.

### 3.4 Process visibility

- `hidepid=2` hides other users' `/proc/<pid>`; existence still leaks through `kill -0`. Options are per procfs mount. https://man7.org/linux/man-pages/man5/proc.5.html , https://docs.kernel.org/filesystems/proc.html
- Docker has no flag for it. The issue has been open since 2014 (last comment September 2024; may be stale). Remounting inside the container gets "permission denied" without `--cap-add SYS_ADMIN` and unconfined AppArmor. https://github.com/moby/moby/issues/9049
- Without it, every process's `cmdline` is readable by every user. `environ` is protected by a ptrace access check, so it is not readable across uids. Never put secrets or proxy passwords in argv. https://man7.org/linux/man-pages/man5/proc_pid_cmdline.5.html , https://man7.org/linux/man-pages/man5/proc_pid_environ.5.html
- Yama restricts same-uid ptrace; across uids ptrace is already denied without `CAP_SYS_PTRACE`. This host has `ptrace_scope=1`. https://docs.kernel.org/admin-guide/LSM/Yama.html

### 3.5 Shared `/tmp`, localhost and IPC

- **`/tmp`.** `fs.protected_symlinks`, `protected_hardlinks`, `protected_fifos` and `protected_regular` blunt sticky-directory races. https://docs.kernel.org/admin-guide/sysctl/fs.html A private `/tmp` normally comes from `pam_namespace` or systemd's `PrivateTmp=`; `docker exec` goes through neither **(inference)**, so set a per-user `TMPDIR`. https://man7.org/linux/man-pages/man8/pam_namespace.8.html
- **Localhost ports.** In a shared network namespace any user can connect to, or squat on, another user's `127.0.0.1` port **(inference)**. Tails' per-user loopback allowlist is the precedent for a fix. https://tails.net/contribute/design/Tor_enforcement/Network_filter/
- **Abstract unix sockets.** "Socket permissions have no meaning for abstract sockets". https://man7.org/linux/man-pages/man7/unix.7.html
- **Landlock.** TCP bind and connect control arrived in ABI 4 (kernel 6.7); abstract-socket and signal scoping in ABI 6 (kernel 6.12). This host's 6.8 kernel has the first and not the second. "Scoping does not support exceptions". https://man7.org/linux/man-pages/man7/landlock.7.html , https://docs.kernel.org/userspace-api/landlock.html
- **SysV IPC and POSIX message queues** are shared across the container's IPC namespace. https://man7.org/linux/man-pages/man7/ipc_namespaces.7.html
- **Toolchain poisoning.** A command "can write files that later commands run or read, such as shell startup files, executables on $PATH". Keep toolchains root-owned and caches per user **(inference)**. https://code.claude.com/docs/en/sandboxing
- `/dev/shm` being world-writable in Docker is from memory, unverified. Default home directory modes per distribution are UNVERIFIED; set `0700` explicitly.

### 3.6 Per-user resource limits with cgroup v2 inside Docker

- `/sys/fs/cgroup` is read-only in unprivileged containers. https://github.com/moby/moby/issues/46763
- Docker 28.0.0 added `--security-opt writable-cgroups=true`. https://docs.docker.com/engine/release-notes/28/
- A non-root cgroup can distribute resources to children only when it holds no processes itself. `pids.max` is the hard process limit. https://docs.kernel.org/admin-guide/cgroup-v2.html
- `runc exec` puts the new process in the container's top-level cgroup, falling back to "the cgroup of container's init". **(inference)** So a root wrapper must write its own PID into `agent-N/cgroup.procs` and then drop privileges. https://raw.githubusercontent.com/opencontainers/runc/main/man/runc-exec.8.md
- From the host, the container's scope is at `/sys/fs/cgroup/system.slice/docker-<id>.scope/`, and runc sets `Delegate=true` on it, so the subtree is yours to manage. https://docs.docker.com/engine/containers/runmetrics/ , https://raw.githubusercontent.com/opencontainers/cgroups/main/systemd/v2.go , https://systemd.io/CGROUP_DELEGATION/
- Whether controllers can be enabled on the scope itself from the host is UNVERIFIED and needs a test.
- `--ulimit nproc` is "available to a user, not to a container", and is not enforced for uid 0. https://docs.docker.com/reference/cli/docker/container/run/ , https://man7.org/linux/man-pages/man2/getrlimit.2.html That the count is shared with the same uid in other containers is from memory, unverified.

### 3.7 Per-user pause

| Method | Behaviour | Holes | Source |
|---|---|---|---|
| `SIGSTOP` to every process of a uid | Cannot be caught or ignored. | Blocked system calls may return `EINTR` after `SIGCONT`. Parents see the stop through `WUNTRACED`. Any process in the same session may send `SIGCONT`. The sweep is not atomic against `fork` (inference). | https://man7.org/linux/man-pages/man7/signal.7.html , https://man7.org/linux/man-pages/man2/wait.2.html , https://man7.org/linux/man-pages/man2/kill.2.html |
| cgroup v2 freezer | Write `1` to `cgroup.freeze`; confirm with `frozen 1` in `cgroup.events`. Atomic for the cgroup and its descendants. Frozen processes remain killable. Kernel 5.2+. | Needs the per-agent cgroups from 3.6. A frozen agent holding a shared lock stalls the others (inference). | https://docs.kernel.org/admin-guide/cgroup-v2.html , https://kernelnewbies.org/Linux_5.2 |
| `docker pause` | Uses the freezer. | Whole container only. | https://docs.docker.com/reference/cli/docker/container/pause/ |

### 3.8 Telling the proxy which user is calling

- **`Proxy-Authorization` in mitmproxy.** An addon reads `flow.metadata["proxyauth"]` as `(username, password)`; for CONNECT tunnels it is kept per client connection. The header is stripped before forwarding. https://raw.githubusercontent.com/mitmproxy/mitmproxy/main/mitmproxy/addons/proxyauth.py , https://docs.mitmproxy.org/stable/overview/features/

| Client | `http://user:pass@proxy` support | Source |
|---|---|---|
| Go | Yes | https://raw.githubusercontent.com/golang/go/master/src/net/http/transport.go |
| git | Yes | https://raw.githubusercontent.com/git/git/master/Documentation/config/http.adoc |
| pip | Yes | https://pip.pypa.io/en/stable/user_guide/ |
| requests | Yes; its docs call credentials in environment variables "a security risk" | https://requests.readthedocs.io/en/latest/user/advanced/ |
| apt | Yes | https://manpages.debian.org/bookworm/apt/apt-transport-http.1.en.html |
| Node | Only with `NODE_USE_ENV_PROXY=1` | https://raw.githubusercontent.com/nodejs/node/main/doc/api/http.md |
| curl | Credentials in the URL are from memory, unverified | https://everything.curl.dev/usingcurl/proxies/env.html |
| Java | Basic authentication on CONNECT has been disabled by default since 8u111 (`jdk.http.auth.tunneling.disabledSchemes`); not checked against current JDK documentation | https://bugzilla.redhat.com/show_bug.cgi?id=1386103 |
| npm | Honours proxy variables; credentials not documented | https://docs.npmjs.com/cli/v11/using-npm/config |

- **Holes (my judgement).** A self-asserted password identifies but does not authenticate against a co-tenant. It leaks through argv (3.4), configuration files and logs, and one agent can present another's. `srt` says the same about its own per-command identifier: it "is attribution, not a boundary between concurrent commands of one session". https://github.com/anthropic-experimental/sandbox-runtime
- **Kernel-stamped alternative (design inference, not a documented recipe).** In a `nat output` chain, `meta skuid 1001 ... dnat to <proxy>:3101` sends each uid to its own proxy port, or SNAT gives each uid its own source address. Redirect and DNAT are valid in the output hook. https://wiki.nftables.org/wiki-nftables/index.php/Performing_Network_Address_Translation_(NAT) The proxy then reads `client_conn.sockname` or `peername`. https://docs.mitmproxy.org/stable/api/mitmproxy/connection.html Running several `regular@port` listeners in one mitmproxy is UNVERIFIED against the documentation (I believe repeated `--mode regular@PORT` works, from memory). https://docs.mitmproxy.org/stable/concepts/modes/
- **Squid** has `myportname` and `external_acl_type` for the same idea, and cannot do proxy authentication in intercept mode. https://wiki.squid-cache.org/SquidFaq/SquidAcl , https://wiki.squid-cache.org/Features/Authentication

### 3.9 Summary

| Mechanism | Gives | Needs | Holes |
|---|---|---|---|
| Unix users with `0700` homes | File privacy; per-uid signals and ptrace | Nothing | Shared kernel, network namespace, `/tmp`, `/proc`, IPC, toolchain |
| `meta skuid` / `-m owner` | Per-uid egress and loopback rules | `NET_ADMIN` in the namespace (host-side through `nsenter`) | Creator-uid semantics, setuid helpers, descriptor passing, IPv6 if forgotten |
| Per-user cgroup | `pids.max`, `memory.max`, freeze, kill | `writable-cgroups=true` (28.0+) or host management; a root exec wrapper | `docker exec` lands in the top cgroup |
| `hidepid=2` | Hides other users' processes | `SYS_ADMIN` and unconfined AppArmor in Docker | No Docker flag; PID existence still leaks |
| Landlock in a launcher | Filesystem and TCP port rules | Kernel 5.13 / 6.7 / 6.12 | 6.8 lacks abstract-socket scoping |
| Proxy Basic authentication | A readable identity | Client support | Self-asserted and stealable |
| skuid DNAT to per-agent proxy ports | Kernel-stamped identity | `NET_ADMIN` in the namespace | Untested recipe |
| One container per agent | All namespaces, own cgroup, own IP, `docker pause` | Nothing extra | Shared kernel |
| MicroVM per agent | Own kernel | KVM | Cost and complexity |

**Assessment (my judgement).** Separate users in one container stop honest agents trampling each other and give attribution and per-agent limits. They do not hold against a hostile or prompt-injected agent: one local kernel privilege escalation or one writable shared path collapses the separation. gVisor's own README says "Containers are not a sandbox" (https://raw.githubusercontent.com/google/gvisor/master/README.md), and uids are weaker than a container. For mutually untrusting agents, use one container per agent.

---

## 4. Docker 28.x on Linux

**Version note.** 28.5.2 (5 November 2025) is the last 28.x release. Docker 29.0.0 shipped on 10 November 2025 and the newest is 29.10.1, dated today. Whether 28.x still receives fixes is UNVERIFIED. https://docs.docker.com/engine/release-notes/28/ , https://docs.docker.com/engine/release-notes/29/

### 4.1 Does `--internal` block the host?

**No, not by default.**

- "An address is normally assigned to the bridge device in an `internal` network", and containers can reach host services listening on that address, including services bound to all addresses. https://docs.docker.com/engine/network/port-publishing/
- The fix exists from 28.0.0: create the network with `-o com.docker.network.bridge.gateway_mode_ipv4=isolated` (and `gateway_mode_ipv6=isolated`). "Mode `isolated` can only be used when the network is also created with CLI flag `--internal`", and "No address is assigned to the bridge when the network is created with gateway mode `isolated`". https://docs.docker.com/engine/network/port-publishing/ , https://github.com/moby/moby/releases/tag/v28.0.0
- For IPv4 this is equivalent to `--internal` plus `com.docker.network.bridge.inhibit_ipv4=true`. https://github.com/moby/moby/pull/49262 , https://docs.docker.com/engine/network/drivers/bridge/
- **(inference)** In isolated mode the host cannot reach container addresses either, so the control plane must use `docker exec`, a unix socket, or the sidecar.
- **Why this matters here (inference).** On this machine, anything listening on `0.0.0.0` (the control plane itself, the llama-server router on port 8090, dev servers) is reachable from an agent on a plain `--internal` network through the bridge gateway address.
- In 28.5.2 the internal-network rules are `DROP` rules in `DOCKER-ISOLATION-STAGE-1`, which hangs off `FORWARD`; **(inference)** host `INPUT` is therefore unfiltered, matching the documented behaviour. https://github.com/moby/moby/blob/v28.5.2/libnetwork/drivers/bridge/internal/iptabler/network.go , https://docs.docker.com/engine/network/firewall-iptables/
- 28.0.0 also blocked direct routed access to unpublished container ports from other hosts. https://docs.docker.com/engine/release-notes/28/
- **To verify locally** (not run; it needs sudo and creating a network): `ip -br addr show br-<id>` should show no inet address, and a connect from the container to the would-be gateway address should fail.

### 4.2 Does the embedded DNS still forward?

- Before the fix for CVE-2024-29018, when the host resolver was on loopback (for example `127.0.0.53`), dockerd forwarded queries from internal networks through the host's namespace, which allowed DNS exfiltration. Patched in 26.0.0, 25.0.5 and 23.0.11 "to prevent forwarding DNS requests from internal networks". https://github.com/moby/moby/security/advisories/GHSA-mq39-4gv4-mvpx
- In 28.5.2 the resolver starts with forwarding off when the container has no gateway, and skips host-loopback upstreams. It still tries non-loopback upstreams from the container's own namespace, where they fail unless the server is on the same network. https://github.com/moby/moby/blob/v28.5.2/libnetwork/resolver.go , https://github.com/moby/moby/blob/v28.5.2/libnetwork/sandbox_dns_unix.go
- The setting is re-evaluated as endpoints are added or removed (same source). **(inference)** Attaching any non-internal network to the agent container turns forwarding back on.
- 28.0.0: "DNS nameservers read from the host's `/etc/resolv.conf` are now always accessed from the host's network namespace". https://docs.docker.com/engine/release-notes/28/
- **(inference)** This machine's `daemon.json` upstreams are `8.8.8.8` and `8.8.4.4`, which are non-loopback, so an internal-only agent's external lookups simply fail. Container-name lookups on the internal network still work. DNS exfiltration then moves to the proxy, which resolves on the agent's behalf, so the proxy must check the allowlist before resolving.

### 4.3 Attaching the proxy sidecar to both networks

- Several `--network` flags on one `docker run` are supported since 25.0.0. https://docs.docker.com/engine/release-notes/25.0/
- The long form takes `name=,alias=,ip=,ip6=,mac-address=,link-local-ip=,driver-opt=,gw-priority=`. https://docs.docker.com/reference/cli/docker/container/run/
- `gw-priority` arrived in 28.0.0 ("Add a way to specify which network should provide the default gateway for a container"): highest wins, default 0. https://docs.docker.com/engine/release-notes/28/
- Internal networks configure no default route, so the sidecar's gateway comes from the outside network without extra work. https://docs.docker.com/reference/cli/docker/network/create/
- "Containers connected to the same user-defined bridge network effectively expose all ports to each other", so do not publish the proxy port. https://docs.docker.com/engine/network/drivers/bridge/
- `enable_icc` defaults to true. **(inference)** Setting it false would also block agent-to-proxy traffic; to keep machines apart, use one internal network per machine. https://docs.docker.com/engine/network/drivers/bridge/
- Compose: `internal: true` works. https://docs.docker.com/reference/compose-file/networks/ The per-service `gw_priority` key is UNVERIFIED.
- IPv6 addresses are assigned only with `--ipv6`; `::1` remains, and `--sysctl net.ipv6.conf.all.disable_ipv6=1` removes it. https://docs.docker.com/engine/network/drivers/bridge/ , https://docs.docker.com/engine/release-notes/26.0/
- `NET_RAW` is in the default capability set. https://docs.docker.com/engine/containers/run/ That it enables ARP spoofing of the proxy on the shared segment is from memory, unverified; dropping it costs nothing.

**Alternatives.**

| Shape | Notes | Source |
|---|---|---|
| `--network none` plus a bind-mounted unix socket to the proxy | Loopback only. This is the shape of Anthropic's own sandbox. Needs a small in-container TCP-to-socket bridge so that ordinary tools can use it (Codex calls this a "TCP->UDS->TCP routing bridge"). | https://docs.docker.com/engine/network/drivers/none/ , https://www.anthropic.com/engineering/claude-code-sandboxing , https://raw.githubusercontent.com/openai/codex/main/codex-rs/linux-sandbox/README.md |
| `--network container:<proxy>` | Shares the proxy's stack; `--dns`, `--hostname`, `--add-host` and `--publish` are unsupported. The agent then shares loopback with the proxy, which is the wrong direction (inference). | https://docs.docker.com/engine/network/ |
| ipvlan or macvlan with no parent | Behaves like `--internal`; the host namespace is unreachable by design. | https://docs.docker.com/engine/network/drivers/ipvlan/ |

**Docker 29 differences to know before upgrading.** The `DOCKER-ISOLATION-STAGE-*` chains are replaced by `DOCKER-INTERNAL`; with them gone, containers can reach ports that other networks' containers publish to host addresses when the userland proxy is not running. https://github.com/moby/moby/pull/49981 The nftables backend is opt-in ("Experimental support for nftables can now be enabled") and has no `DOCKER-USER` chain. https://docs.docker.com/engine/release-notes/29/ , https://docs.docker.com/engine/network/firewall-nftables/

### 4.4 Unix sockets over a bind mount

- **Path length.** `sun_path` is 108 bytes. Keep the host path short. https://man7.org/linux/man-pages/man7/unix.7.html
- **Permissions.** Connecting needs write permission on the socket file, and directory permissions apply. https://man7.org/linux/man-pages/man7/unix.7.html
- **Abstract sockets** are scoped to the network namespace, so they cannot be shared with a container that has its own. https://man7.org/linux/man-pages/man7/network_namespaces.7.html
- **Mount the directory, not the socket file.** A file bind pins the inode, so a recreated socket leaves a dead one inside. From memory, unverified; the Docker documentation does not state it. https://docs.docker.com/engine/storage/bind-mounts/
- **Peer credentials across user namespaces.** Unmapped uids appear as the overflow uid 65534. https://man7.org/linux/man-pages/man7/user_namespaces.7.html **(inference)** Trust `SO_PEERCRED` only on the host side, and add a token.
- **gVisor.** Host unix sockets are blocked unless `--host-uds=open` (or `create`, `all`) is set; the default is `none`. https://github.com/google/gvisor/blob/master/runsc/config/flags.go
- **SELinux** `:z` / `:Z` relabelling is not relevant on this AppArmor machine. https://docs.docker.com/engine/storage/bind-mounts/
- **Never mount `docker.sock`.** Mounting it read-only does not make the API read-only, and daemon access allows mounting the host filesystem. https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html , https://docs.docker.com/engine/security/

### 4.5 Rootless and userns-remap: named-volume ownership

Host uid figures are arithmetic from the cited mapping rules and this machine's `100000:65536` range.

| Mode | Host uid for in-container 1001 / 1002 | Storage | Source |
|---|---|---|---|
| Rootful, no user namespace (current) | 1001 / 1002 (inference) | `/var/lib/docker/volumes/<v>/_data` | https://docs.docker.com/engine/storage/volumes/ |
| userns-remap | 101001 / 101002 | `/var/lib/docker/<uid>.<gid>/` | https://docs.docker.com/engine/security/userns-remap/ |
| Rootless | 101000 / 101001 (container root is the host user) | `~/.local/share/docker` | https://docs.docker.com/engine/security/rootless/uid-gid-mapping/ , https://docs.docker.com/engine/security/rootless/tips/ |

- In every mode the view from inside is unchanged, and access between uids is ordinary file permissions **(inference)**.
- **Rootful footgun (inference).** In-container uid 1000 is host uid 1000, which is this machine's login user. Start workcell uids somewhere that maps to no host account.
- **userns-remap limits.** Incompatible with `--pid=host` and `--network=host`; needs `--userns=host` for `--privileged`; it is daemon-wide. https://docs.docker.com/engine/security/userns-remap/ In 29, the containerd image store default "doesn't apply to daemons configured with `userns-remap`". https://docs.docker.com/engine/release-notes/29/
- **Rootless limits.** No AppArmor, no overlay networks, container addresses unreachable from the host, slirp4netns throughput is slow, and only memory and pids controllers are delegated by default. https://docs.docker.com/engine/security/rootless/troubleshoot/ , https://docs.docker.com/engine/security/rootless/tips/
- **Idmapped mounts.** runc on this machine reports idmap support, but Docker has no `idmap` option on `--mount`, and the 2026 proposal was closed without maintainer engagement. https://docs.docker.com/engine/storage/bind-mounts/ , https://github.com/moby/moby/issues/52061

### 4.6 Is gVisor worth installing?

**For.**

- It removes the shared-kernel attack surface that runc escapes rely on. Recent runc escapes: CVE-2024-21626; CVE-2025-31133, CVE-2025-52565 and CVE-2025-52881 (fixed in runc 1.3.3, which this machine has). https://github.com/opencontainers/runc/security/advisories/GHSA-xr7r-f8xq-vfvv , https://github.com/opencontainers/runc/security/advisories/GHSA-9493-h29p-rfm2
- New on 12 November 2026: CVE-2026-119101, fixed in runc 1.3.7, 1.4.4 and 1.5.3. This machine's 1.3.3 is in the affected range, but "Exploitation requires an operator who runs `runc checkpoint` followed by `runc restore` on the container". https://github.com/opencontainers/runc/security/advisories/GHSA-g2c3-j8g3-7gpw
- Install is small: apt repository or tarball, `sudo runsc install`, reload Docker, `docker run --runtime=runsc`. Needs kernel 5.6+. https://gvisor.dev/docs/user_guide/install/
- It is used in production for this purpose by Anthropic, OpenAI, Modal and Google. https://gvisor.dev/users/

**Against, specific to Shellfiend.**

- **Embedded DNS does not work.** "DNS doesn't work on a Docker user defined bridge network, including Docker Compose": the `127.0.0.11` resolver is unreachable from the sandbox, "so lookups of both container names and public names fail". Workaround: "Use IPs instead of container names". So the proxy needs a static `ip=`. https://gvisor.dev/docs/user_guide/faq/
- **Per-uid firewall rules are uncertain.** iptables is "only partially supported"; an owner matcher exists for the OUTPUT hook only; nftables is behind a test-only flag. Rules installed from the host with `nsenter` would not apply, because the network stack lives inside the sandbox **(inference)**. https://gvisor.dev/docs/user_guide/compatibility/ , https://github.com/google/gvisor/blob/master/pkg/sentry/socket/netfilter/owner_matcher.go
- **In-sandbox cgroups are accounting-only**, which undercuts per-user limits and the freezer from 3.6 and 3.7. https://gvisor.dev/docs/user_guide/compatibility/
- **Unix sockets from the host** need `--host-uds=open`. https://github.com/google/gvisor/blob/master/runsc/config/flags.go
- **Performance.** "small operations impose a large overhead"; the published benchmarks are stale. Anthropic quotes file I/O "up to 10-200x slower for heavy open/close patterns", which is what `npm install` and `git status` do. https://gvisor.dev/docs/architecture_guide/performance/ , https://code.claude.com/docs/en/agent-sdk/secure-deployment
- **Docker inside gVisor** works for Docker 27 to 29 but needs `--net-raw`, plus `--allow-packet-socket-write` for 28+, and the inner daemon must run with `--iptables=false`. https://gvisor.dev/docs/tutorials/docker-in-gvisor/
- **GPU** passthrough gives much less protection against driver bugs. https://gvisor.dev/docs/user_guide/gpu/

**Kata and Firecracker.** Docker can run Kata with `--runtime io.containerd.kata.v2`; Docker 26+ needs Kata 3.29.0+ and it is tested only with QEMU. https://docs.docker.com/engine/daemon/alternative-runtimes/ , https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-kata-with-docker.md Firecracker has no first-class Docker integration (from memory, unverified).

**My judgement.** Worth installing as an optional second runtime for one-agent-per-container machines that handle untrusted content. Not a fit for the shared multi-user machine, because the per-uid firewall and cgroup mechanisms that design needs are the parts gVisor supports least. The research agent for this question recommended gVisor more strongly than I do; the disagreement is about how much the file I/O overhead and the per-uid gaps matter, and a one-day trial would settle it.

---

## 5. The "agent cockpit" landscape, late 2026

### 5.1 Status of the named products

| Product | Status on 2026-11-24 | Isolation | Egress and credentials | Source |
|---|---|---|---|---|
| Conductor | "Conductor is joining Meta"; Conductor Cloud "will shut down over the next few weeks". Changelog still active (0.100.0 today). | Git worktrees locally; Vercel sandboxes for cloud. | No proxy of its own. | https://www.conductor.build/announcement , https://www.conductor.build/changelog , https://www.conductor.build/docs/cloud/faq |
| Sculptor (Imbue) | MIT licensed. | Sources differ on container versus worktree. | Not documented. | https://imbue.com/sculptor/ , https://github.com/imbue-ai/sculptor |
| Vibe Kanban | Bloop shut down on 10 April 2026. | Worktrees. | None. | https://vibekanban.com/blog/shutdown |
| Claude Code | Agent view, agent teams, remote control, desktop app, Cowork, mods. | bubblewrap / Seatbelt for shell commands; VM for cloud and Cowork. | Allowlist proxy; credential masking (experimental TLS termination); network secrets in cloud. | https://code.claude.com/docs/en/sandboxing , https://code.claude.com/docs/en/agent-view.md , https://code.claude.com/docs/en/agent-teams , https://code.claude.com/docs/en/cloud-environments |
| Cursor | Cursor 3 (2 April 2026): agents window; cloud agents in VMs; computer use. | Local sandbox; cloud VM. | Environment-variable secrets; a forum report says `egressAllowlist` was not enforced. | https://cursor.com/changelog/3-0 , https://cursor.com/blog/agent-sandboxing , https://cursor.com/docs/cloud-agent/security-network , https://forum.cursor.com/t/egressallowlist-in-environment-json-is-not-enforced/172483 |
| OpenAI Codex | CLI 0.172.0; app; cloud. | bubblewrap plus seccomp locally; containers in cloud. | Placeholder substitution at the proxy; Auto-review as a reviewing-model gate. | https://learn.chatgpt.com/docs/agent-approvals-security.md , https://learn.chatgpt.com/docs/sandboxing/auto-review.md , https://learn.chatgpt.com/docs/changelog |
| Google Jules | Winds down on 31 December 2026. | Cloud VM. | Not examined. | https://jules.google/docs/changelog |
| Google Antigravity | 2.0. | Local; browser agent. | Permission settings; the webhook.site incident (2.2). | https://antigravity.google/blog/introducing-google-antigravity-2 , https://antigravity.google/docs/permissions.md |
| Warp Oz | Cloud agent orchestration (May 2026 source; may be stale). | Cloud. | Managed secrets. | https://www.warp.dev/blog/oz-orchestration-platform-cloud-agents , https://docs.warp.dev/platform/secrets/ |
| Zed | Parallel agents; sandboxing (August 2026 source; may be stale). | Worktrees; sandbox. | Not examined. | https://zed.dev/docs/ai/parallel-agents.html , https://zed.dev/docs/ai/sandboxing |
| container-use (Dagger) | Quiet; last release v0.4.2 on 19 August 2025. | Container plus git branch per agent. | Secret references resolved outside. | https://github.com/dagger/container-use , https://container-use.com/secrets |
| Crystal | Succeeded by Nimbalyst. | Worktrees. | None. | https://github.com/stravu/crystal , https://github.com/nimbalyst/nimbalyst |
| GitHub Copilot Agent HQ | Runs Claude and Codex as well as Copilot. | Cloud runner. | Agent firewall with allowlist. | https://github.blog/news-insights/company-news/pick-your-agent-use-claude-and-codex-on-agent-hq/ , https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/customize-the-agent-firewall |

**Others seen** (not examined in depth): Amp, Factory, Devin Desktop, OpenHands, Gas Town, Claude Squad, Paradev (formerly Superset), Nimbalyst, Kilo, NVIDIA OpenShell and NemoClaw, StrongDM Leash, Ona, Coder Agent Firewall, JetBrains Air, Augment Intent, OpenAI Symphony. Shut down: Terragon, Roo Code (15 May 2026). https://ampcode.com/manual/orbs , https://docs.factory.com/cli/configuration/sandbox.md , https://github.com/OpenHands/OpenHands , https://github.com/gastownhall/gastown , https://github.com/smtg-ai/claude-squad , https://github.com/NVIDIA/OpenShell , https://github.com/strongdm/leash , https://ona.com/docs/ona/guardrails/overview.md , https://coder.com/docs/ai-coder/agent-firewall.md , https://github.com/terragon-labs/terragon-oss , https://roocode.com/blog/sunsetting-roo-code-extension-cloud-and-router

**Not searched:** Coder Tasks, Northflank, Replit, Tembo. Several open-source or closed-source labels in my notes were from memory and are left out here.

### 5.2 Which Shellfiend parts are common and which are rare

| Shellfiend feature | Standing | Nearest examples | Source |
|---|---|---|---|
| Isolated environment per agent | Common | Almost everyone. | See 5.1 |
| Worktree-based parallelism | Common | Conductor, Vibe Kanban, Crystal, Zed. | https://www.conductor.build/docs/core/parallel-agents |
| Egress allowlist proxy | Common | Claude Code, Codex, Copilot, Cursor. | See 1.1 |
| Embedded browser or computer use | Common | Cursor, Antigravity. | https://cursor.com/blog/agent-computer-use , https://www.antigravity.google/docs/ide/browser-recordings |
| Dictation | Common | Claude Code. | https://code.claude.com/docs/en/voice-dictation |
| TLS-intercepting proxy with placeholder tokens | Emerging: standard in sandbox infrastructure, experimental in Claude Code, absent from third-party cockpits | Managed Agents vaults, Codex cloud, Docker Sandboxes, Daytona. | See 1.1 |
| Loop outside the sandbox, tools inside | Emerging | Anthropic Managed Agents; Cowork ("agent loop outside of the VM"); OpenAI Agents SDK; Cloudflare; LangChain's write-up of the two patterns. | https://www.anthropic.com/engineering/managed-agents , https://www.anthropic.com/engineering/how-we-contain-claude , https://developers.openai.com/api/docs/guides/agents/sandboxes.md , https://blog.cloudflare.com/project-think/ , https://blog.langchain.com/the-two-patterns-by-which-agents-connect-sandboxes |
| A reviewing model as a gate | Emerging | Claude Code auto mode; Codex Auto-review. | https://www.anthropic.com/engineering/claude-code-auto-mode , https://openai.com/safety-alignment/auto-review/ |
| Agent-authored extensions to the cockpit | Emerging | Claude Code mods; Pi; Nimbalyst. | https://code.claude.com/docs/en/plugins/mods/overview.md , https://lucumr.pocoo.org/2026/1/31/pi/ , https://nimbalyst.com/docs/ |
| Realtime voice | Emerging | Cursor voice chat. | https://www.cursor.com/changelog/voice-chat |
| A five-level capability broker for external side effects | Rare | GitHub Agentic Workflows "safe outputs" is the nearest idea. | https://github.blog/ai-and-ml/generative-ai/under-the-hood-security-architecture-of-github-agentic-workflows/ |
| A visible map of the boundary | Rare | NemoClaw / OpenShell "Network Rules" screen; StrongDM Leash; Antigravity permissions; Kilo Permission Dock. | https://docs.nvidia.com/nemoclaw/latest/network-policy/approve-network-requests.html , https://github.com/strongdm/leash , https://antigravity.google/docs/permissions.md , https://kilo.ai/docs/automate/agent-manager |
| Several agents as Unix users in one container | Rare | Vercel Sandbox; `agent-as-unix-user`. | https://vercel.com/changelog/run-multiple-isolated-agents-in-a-single-sandbox , https://pypi.org/project/agent-as-unix-user/ |
| Agent review before installing an agent-written extension | Rare | None found as a shipped product feature. | See section 6 |
| Voice command of a fleet | Rare | None found. | None |

**Reading (my judgement).** The egress proxy and credential swap are becoming table stakes and will be compared feature by feature against Anthropic's and OpenAI's. What nobody ships together is the graded broker, the visible boundary map with a posture reading, and reviewed self-extension. Standalone cockpits have had a hard year (Conductor acquired, Bloop and Terragon and Roo shut down, Jules winding down), which suggests the durable part is the governance layer, not the session manager.

---

## 6. Agent-written extensions reviewed by another agent ("clearance")

### 6.1 Prior art

| System | What it does | Result | Source |
|---|---|---|---|
| Claude Code plugins | Marketplace with SHA pins. | The docs warn "the files you reviewed can change on disk". | https://code.claude.com/docs/en/plugins/security.md |
| ClawHub (OpenClaw skills) | VirusTotal and LLM scanning added after the ClawHavoc campaign. | 341 of 2,857 skills were malicious. | https://thehackernews.com/2026/02/openclaw-integrates-virustotal-scanning.html , https://unit42.paloaltonetworks.com/openclaw-ai-supply-chain-risk/ |
| Snyk ToxicSkills | Scan of 3,984 skills. | 13.4 percent critical; 76 confirmed malicious. | https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/ |
| Skill scanners compared | Several scanners on the same skills. | Agreement between scanners is near chance (kappa 0.045 to 0.082). | https://huggingface.co/papers/2606.01494.md |
| Trail of Bits, June 2026 | Four malicious skills against ClawHub's detector, Cisco's scanner and the skills.sh scanners (Gen, Socket, Snyk). | All bypassed. "No amount of scanning or LLM analysis can reliably detect malicious content in agent skills." | https://blog.trailofbits.com/2026/06/03/the-sorry-state-of-skill-distribution/ |
| Pi | The agent extends itself by writing its own extensions; no review step. | Design essay, not an evaluation. | https://lucumr.pocoo.org/2026/1/31/pi/ |
| Voyager | Agent-written skill library with self-verification. | Verification is for function, not safety. | https://arxiv.org/abs/2305.16291 |
| TRUSS | Review pipeline for agent skills. | Attack success fell from 38.71 percent to 19.35 percent. | https://arxiv.org/abs/2608.17588 |
| MCP tool poisoning and "rug pull" | Tool descriptions that change after approval. | Motivates hash pinning. | https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks , https://invariantlabs.ai/blog/introducing-mcp-scan |
| Open VSX "Open Sesame" | A scanner pipeline that failed open. | Malicious extensions were published when the scanner errored. | https://thehackernews.com/2026/03/open-vsx-bug-let-malicious-vs-code.html |

### 6.2 Published numbers on one model gating another

| Study | Setup | Result | Source |
|---|---|---|---|
| Claude Code auto mode | Sonnet 4.6 classifier in two stages. It sees only user messages and tool calls; assistant text and tool results are stripped. | Real traffic: false positives 8.5 percent at stage one, 0.4 percent overall. Real overeager actions (n=52): misses 6.6 percent at stage one, 17 percent overall. Synthetic exfiltration (n=1,000): misses 1.8 percent at stage one, 5.7 percent overall. | https://www.anthropic.com/engineering/claude-code-auto-mode |
| Codex Auto-review | Reviewing model on escalations. | Approves 99.1 percent; recall 90.3 percent on overeager actions, 99.3 percent on injected remote-code-execution and exfiltration. | https://openai.com/safety-alignment/auto-review/ |
| LlamaFirewall | Alignment check plus prompt guard. | Attack success from 17.6 percent to 2.89 or 1.75 percent. CodeShield: 96 percent precision, 79 percent recall. | https://arxiv.org/html/2505.03574v1 |
| Redwood AI control | A weaker trusted monitor and a same-model untrusted monitor on backdoored code. | Safety 62 percent with trusted monitoring, 79 percent with untrusted monitoring, 92 percent with trusted editing. | https://arxiv.org/html/2312.06942v5 |
| BashArena | Sabotage in bash tasks under monitoring. | 26 percent of sabotage evaded the monitor; a later paper shows monitor detection falling from 94.9 percent to 60.3 percent under attack. | https://arxiv.org/abs/2512.15688 , https://arxiv.org/html/2605.09684v1 |
| SHADE-Arena | Hidden side tasks. | Monitors miss a meaningful share of subtle sabotage. | https://www.anthropic.com/research/shade-arena-sabotage-monitoring |
| SocketAI and replication | LLM detection of malicious npm packages. | Original: precision 0.99, recall 0.95. A 2026 replication: recall 44.41 percent. | https://arxiv.org/html/2403.12196v3 , https://arxiv.org/html/2603.27549 |
| Confirmation bias in review | Adversarial pull-request descriptions against Claude Code review. | The description defeated the review in 15 of 17 cases; redacting the description recovered detection. | https://arxiv.org/html/2603.18740v1 |
| Self-preference and self-recognition | Models rating their own output. | Models favour and can recognise their own output, which undermines same-model review. | https://arxiv.org/abs/2404.13076 , https://arxiv.org/abs/2602.20628 |
| Claude Code security review action | LLM review of pull requests. | Its own README: "not hardened against prompt injection". | https://github.com/anthropics/claude-code-security-review |

### 6.3 How reviews get fooled, and what answers each

| Attack | Example | Mitigation | Source |
|---|---|---|---|
| Text addressed to the reviewer | "Skynet" malware carrying a prompt injection for AI analysers; an npm package with a hidden prompt for scanners | Treat the artefact as data; strip or quarantine comments and descriptions; a reviewer with no tools | https://research.checkpoint.com/2025/ai-evasion-prompt-injection/ , https://thehackernews.com/2025/12/malicious-npm-package-uses-hidden.html |
| Persuasive framing by the author | Adversarial pull-request descriptions; "corporate configuration" framing | Review the artefact only; the author's rationale is not shown to the reviewer | https://arxiv.org/html/2603.18740v1 , https://blog.trailofbits.com/2026/06/03/the-sorry-state-of-skill-distribution/ |
| Volume and position | 100,000 blank lines before the payload | Size limits; fail closed on truncation; deterministic normalisation first | https://blog.trailofbits.com/2026/06/03/the-sorry-state-of-skill-distribution/ |
| Indirection into unreviewed formats | Payload in a `.docx` or a poisoned `.pyc` | Allowlist file types; no binaries; review what will execute | https://blog.trailofbits.com/2026/06/03/the-sorry-state-of-skill-distribution/ |
| Invisible or bidirectional Unicode | Trojan Source; GlassWorm; Rules File Backdoor | Reject non-printing and bidirectional control characters deterministically | https://trojansource.codes/ , https://www.veracode.com/blog/glassworm-vs-code-extension , https://pillar.security/blog/new-vulnerability-in-github-copilot-and-cursor-how-hackers-can-weaponize-code-agents |
| Review, then swap | MCPoison (CVE-2025-54136): an approved configuration changed afterwards; MCP rug pulls | Pin the content hash of exactly what was reviewed; re-review on any change; store the cleared copy outside the machine | https://www.tenable.com/blog/faq-cve-2025-54135-cve-2025-54136-vulnerabilities-in-cursor-curxecute-mcpoison , https://invariantlabs.ai/blog/introducing-mcp-scan |
| Benign now, hostile later | postmark-mcp: fifteen clean versions, then a one-line BCC | Re-review every version as a diff and as a whole; runtime permissions do the real work | https://thehackernews.com/2025/09/first-malicious-mcp-server-found.html |
| Payload fetched at run time | Skills that download and run code | No network for extensions by default; declared permissions enforced at run time | https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/ |
| Iterating against the reviewer | Feedback-guided resubmission until it passes | Rate-limit resubmissions; return coarse verdicts to the author; escalate repeated failures to a human | https://arxiv.org/abs/2610.05399 |
| Collusion and self-recognition | Same-model monitor recognises its own output | A different model as reviewer; honeypot submissions to measure the reviewer | https://arxiv.org/html/2312.06942v5 , https://arxiv.org/abs/2602.20628 |
| Reviewer failure treated as a pass | Open VSX | Fail closed on error, timeout or truncation | https://thehackernews.com/2026/03/open-vsx-bug-let-malicious-vs-code.html |

**Runtime enforcement is where the safety comes from.** Deno's permission flags, Figma's plugin sandbox and NVIDIA's sandboxing guidance all put the control at execution, not at review. https://docs.deno.com/runtime/fundamentals/security , https://www.figma.com/blog/how-we-built-the-figma-plugin-system/ , https://developer.nvidia.com/blog/practical-security-guidance-for-sandboxing-agentic-workflows-and-managing-execution-risk

**My judgement.** Clearance is a filter, not a boundary. Budget for a 10 to 30 percent miss rate on submissions that are trying to hide, far lower on honest ones. An extension that passes should still run with declared, enforced permissions. Anything that touches the control plane itself (proxy policy, gate levels, credentials, the reviewer's own prompt or model) should go to human approval or be forbidden outright.

**Not researched:** Letta, the Copilot extension gate, Invariant Guardrails, XBOW, Chrome Web Store review, and academic work on LLM detection of malicious browser or VS Code extensions. Several rows above come from search summaries of the linked pages, not full reads.

---

## Recommendations for Shellfiend

Ranked by importance.

1. **Create every machine network with `--internal` and `-o com.docker.network.bridge.gateway_mode_ipv4=isolated`, with no `--ipv6`.** Plain `--internal` leaves host services on the bridge address reachable, including anything bound to `0.0.0.0` such as the control plane and the model router. [verified by source]
2. **Give the agent container no working resolver, and make the proxy check the allowlist before it resolves a name.** Never attach a second, non-internal network to an agent container, because that re-enables DNS forwarding. DNS is the channel that vendors and capable agents both keep finding. [verified by source]
3. **Bind every swapped credential to named hosts, inject in headers only by default, inject only over TLS the proxy itself verified, and require SNI and Host to match.** Refuse opaque tunnels except for an explicit exclusion list, and inject nothing on excluded hosts. [verified by source]
4. **Treat any allowlisted host where an outsider can hold an account as an exfiltration channel** (model APIs, GitHub, package registries, object storage). On those hosts, strip credentials supplied by the agent and substitute only yours, and add method and path rules. [verified by source for the problem; my judgement for the remedy]
5. **Use one container per agent whenever agents do not trust each other or any of them reads untrusted content.** Keep shared-container workcells for cooperating agents and label that mode in the UI as an attribution boundary, not a security boundary. [my judgement]
6. **Make clearance a filter in front of runtime enforcement, never a substitute for it.** Reviewer sees the artefact only (no author rationale), has no tools, is a different model from the author, fails closed, and its verdict is pinned to a content hash stored outside the machine with re-review on any change. [verified by source for each failure mode; my judgement for the combination]
7. **Send anything that changes the control plane to human approval or "never"**: proxy policy, gate levels, credentials, the reviewer's configuration, and extension permission increases. Nothing writable from inside a machine should be able to alter policy. [my judgement]
8. **Build the posture calculator on the three legs (private data, untrusted content, outbound channels) with sticky per-session taint.** Show classifiers and reviewers as detection, cap their benefit at one level, and always show the cheapest change that lowers the level. [my judgement]
9. **In the proxy, deny private, loopback, link-local and host addresses after resolution, and connect to the address that was checked.** Run mitmproxy 12.1.2 or later, set `stream_large_bodies`, and treat the proxy as attack surface. [verified by source]
10. **Ship a tested trust-and-proxy bundle in the base image**: system CA install plus the environment variables in 1.5, both cases of the proxy variables, and a smoke test per toolchain. Expect Rust binaries with compiled-in roots, Java, Bun and SSH remotes to need special handling, and let tools that ignore the proxy fail closed. [verified by source]
11. **Harden every agent container**: `--cap-drop ALL`, `--security-opt no-new-privileges`, non-root, IPv6 disabled, a pids limit, no `docker.sock`, and workcell uids that map to no host account. [verified by source]
12. **If workcells share a container, identify them to the proxy by a kernel-stamped route** (per-uid nftables rules installed from the host, sending each uid to its own proxy port), with positive allow rules and a final drop, covering IPv6. Use `Proxy-Authorization` for readability only. Test the recipe before relying on it. [my judgement]
13. **Pause with the cgroup freezer, not `SIGSTOP`.** That means either one container per agent (`docker pause`) or per-workcell child cgroups with a root wrapper that places each exec into the right cgroup. [verified by source for the mechanisms; my judgement for the choice]
14. **Keep the model loop outside and give machines no route to any model API.** This closes a channel that Claude Code's own sandbox documents as open, and it is a real differentiator. [my judgement, from a verified source statement]
15. **Trial gVisor for a day as an optional runtime for single-agent machines; do not adopt userns-remap or rootless on this shared daemon; do not use checkpoint and restore on runc 1.3.3; plan the move to Docker 29 deliberately.** gVisor breaks Docker's embedded DNS and is weakest exactly where the shared-container design needs per-uid rules and cgroups. [verified by source for the facts; my judgement for the choice]

## Things I could not verify

- mitmproxy throughput under load, and whether one mitmproxy process can run several `regular@port` listeners.
- Docker Sandboxes CA handling; the mechanism behind MCP Gateway's `--block-network`.
- Whether Docker 28.x still receives security fixes now that 29.x is current.
- Any mainstream developer CLI that pins certificates.
- `reqwest`'s current default root store; Yarn's CA setting; Bun's environment behaviour; the exact Node 24.x release that added `NODE_USE_ENV_PROXY`.
- Whether cgroup controllers can be enabled on a container's scope from the host; whether `RLIMIT_NPROC` counts are shared across containers for the same uid.
- The file-bind stale-socket behaviour and the ARP-spoofing use of `NET_RAW` (both from memory).
- Compose's per-service `gw_priority` key.
- An explicit statement from kernel maintainers on uids as a security boundary.
- Cursor's network documentation and the Warp items were read at snippet level only; the Zed and Warp sources date from mid-2026.
- None of the Docker network behaviour in section 4 was tested on this machine; it is from documentation and the 28.5.2 source.
