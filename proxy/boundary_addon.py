"""Shellfiend boundary proxy addon.

Every machine's only route out is this proxy. The addon holds no policy of its own: for each connection and
each request it asks the control plane (over a unix socket that only this container has) and does what it is
told: allow, deny with a reason the agent can read, or wait while a gate is decided. Three things are checked
here because only the proxy can see them: who is asking (source address, proxy credentials), where the name
really resolves, and what the client did with our certificate.

If the control plane cannot be reached, everything is denied.
"""
import asyncio
import base64
import ipaddress
import json
import os
import time

from mitmproxy import http

CONTROL_SOCKET = os.environ.get("SHELLFIEND_CONTROL_SOCKET", "/run/shellfiend/control.sock")
MAGIC_HOST = "shellfiend.internal"
PLACEHOLDER_MARK = "sf-placeholder-"
# Requests with a declared body above this are decided from their headers and then streamed, not buffered.
DECIDE_FROM_HEADERS_ABOVE = 32 * 1024 * 1024
BODY_SAMPLE_BYTES = 4096


async def control(path, payload):
    """One JSON request to the control plane. The control plane always answers with Content-Length."""
    reader, writer = await asyncio.open_unix_connection(CONTROL_SOCKET)
    try:
        body = json.dumps(payload).encode()
        writer.write(
            f"POST {path} HTTP/1.1\r\nHost: control\r\nContent-Type: application/json\r\n"
            f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body
        )
        await writer.drain()
        raw = await reader.read()
    finally:
        writer.close()
    _, _, data = raw.partition(b"\r\n\r\n")
    return json.loads(data)


async def ask(path, payload):
    try:
        return await control(path, payload)
    except Exception as e:  # fail closed
        return {"action": "deny", "reason": f"the Shellfiend control plane did not answer ({type(e).__name__}: {e})"}


def tell(path, payload):
    """Report something without waiting for the answer."""
    async def go():
        try:
            await control(path, payload)
        except Exception:
            pass
    asyncio.get_running_loop().create_task(go())


def is_outside_address(text):
    """True only for addresses on the public internet."""
    try:
        return ipaddress.ip_address(text).is_global
    except ValueError:
        return False


async def resolve(host):
    try:
        ipaddress.ip_address(host)
        return [host]
    except ValueError:
        pass
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, None)
        return sorted({info[4][0] for info in infos})
    except Exception:
        return []


def denial(reason, status=403):
    text = f"Shellfiend boundary: denied.\n{reason}\n"
    return http.Response.make(status, text.encode(), {"Content-Type": "text/plain; charset=utf-8", "X-Shellfiend": "denied"})


def read_proxy_credentials(headers):
    value = headers.get("Proxy-Authorization", "")
    if value.lower().startswith("basic "):
        try:
            user, _, token = base64.b64decode(value[6:]).decode("utf-8", "replace").partition(":")
            return user, token
        except Exception:
            pass
    return "", ""


def placeholder_in(headers):
    """If the client presented a placeholder credential, say which header carried it and in what form."""
    for name in ("Authorization", "X-Api-Key", "Api-Key", "X-Auth-Token"):
        value = headers.get(name)
        if not value:
            continue
        if PLACEHOLDER_MARK in value:
            return {"header": name, "form": "plain", "value": value}
        if value.lower().startswith("basic "):
            try:
                decoded = base64.b64decode(value[6:]).decode("utf-8", "replace")
            except Exception:
                continue
            if PLACEHOLDER_MARK in decoded:
                return {"header": name, "form": "basic", "value": decoded}
    return None


class Boundary:
    def __init__(self):
        self.who = {}            # client connection id -> (user, token) given at CONNECT
        self.private_ok = {}     # (client address, host, port) -> expiry; private destinations the control plane allowed
        self.refused = {}        # client connection id -> reason; tunnels the control plane refused at CONNECT
        self.started = {}        # flow id -> start time

    # ---- identity -------------------------------------------------------------------------------------------

    def caller(self, flow):
        user, token = read_proxy_credentials(flow.request.headers)
        if user:
            # Remember it for the connection: a client that keeps a connection open may only say who it is once.
            self.who[flow.client_conn.id] = (user, token)
        else:
            user, token = self.who.get(flow.client_conn.id, ("", ""))
        peer = flow.client_conn.peername
        return {"source": peer[0] if peer else "", "user": user, "token": token}

    def client_disconnected(self, client):
        self.who.pop(client.id, None)
        self.refused.pop(client.id, None)

    # ---- CONNECT (https and anything else tunnelled) ---------------------------------------------------------

    async def http_connect(self, flow: http.HTTPFlow):
        user, token = read_proxy_credentials(flow.request.headers)
        if user:
            self.who[flow.client_conn.id] = (user, token)
        host, port = flow.request.host, flow.request.port
        addresses = await resolve(host)
        answer = await ask("/proxy/connect", {
            **self.caller(flow), "host": host, "port": port, "addresses": addresses,
            "outside": bool(addresses) and all(is_outside_address(a) for a in addresses),
        })
        if answer.get("action") != "allow":
            # A client only shows "CONNECT tunnel failed" for a refused CONNECT and drops the body. So the tunnel
            # is accepted, nothing is connected upstream, and the first request inside it gets the refusal with
            # its reason. Anything in the tunnel that is not HTTP is cut off in tcp_start.
            self.refused[flow.client_conn.id] = answer.get("reason", "no reason given")
            return
        if answer.get("private_ok"):
            self.private_ok[(flow.client_conn.peername[0], host, port)] = time.time() + 600

    # ---- requests ---------------------------------------------------------------------------------------------

    async def requestheaders(self, flow: http.HTTPFlow):
        self.started[flow.id] = time.time()
        if flow.request.host == MAGIC_HOST:
            flow.request.stream = False
            return
        declared = int(flow.request.headers.get("Content-Length", "0") or 0)
        if declared > DECIDE_FROM_HEADERS_ABOVE:
            await self.decide(flow, declared, b"")
        else:
            flow.request.stream = False

    async def request(self, flow: http.HTTPFlow):
        if flow.request.host == MAGIC_HOST:
            await self.capability_call(flow)
            return
        if flow.metadata.get("sf_decided"):
            return
        body = flow.request.raw_content or b""
        await self.decide(flow, len(body), body[:BODY_SAMPLE_BYTES])

    async def decide(self, flow, body_bytes, sample):
        flow.metadata["sf_decided"] = True
        request = flow.request
        host, port = request.host, request.port
        if flow.client_conn.id in self.refused:
            flow.metadata["sf_denied"] = True
            flow.response = denial(self.refused[flow.client_conn.id])
            return
        addresses = await resolve(host)
        answer = await ask("/proxy/request", {
            **self.caller(flow), "flow": flow.id, "method": request.method, "scheme": request.scheme,
            "host": host, "port": port, "path": request.path.split("?", 1)[0],
            "query_bytes": len(request.path.split("?", 1)[1]) if "?" in request.path else 0,
            "body_bytes": body_bytes, "content_type": request.headers.get("Content-Type", ""),
            "body_sample": sample.decode("utf-8", "replace"),
            "has_authorization": "Authorization" in request.headers or "Cookie" in request.headers,
            "placeholder": placeholder_in(request.headers),
            "websocket": request.headers.get("Upgrade", "").lower() == "websocket",
            "addresses": addresses,
            "outside": bool(addresses) and all(is_outside_address(a) for a in addresses),
        })
        request.headers.pop("Proxy-Authorization", None)
        if answer.get("action") != "allow":
            flow.metadata["sf_denied"] = True
            flow.response = denial(answer.get("reason", "no reason given"))
            return
        if answer.get("private_ok"):
            self.private_ok[(flow.client_conn.peername[0], host, port)] = time.time() + 600
        for name, value in (answer.get("set_headers") or {}).items():
            request.headers[name] = value
        if answer.get("redact"):
            flow.metadata["sf_redact"] = answer["redact"]

    async def capability_call(self, flow):
        request = flow.request
        try:
            arguments = json.loads(request.raw_content or b"null")
        except ValueError:
            arguments = None
        answer = await ask("/cell/call", {**self.caller(flow), "method": request.method, "path": request.path, "arguments": arguments})
        status = answer.pop("http_status", 403 if answer.get("action") == "deny" else 200)
        flow.response = http.Response.make(status, json.dumps(answer.get("body", answer)).encode(), {"Content-Type": "application/json"})

    # ---- where the connection really goes --------------------------------------------------------------------

    async def server_connect(self, data):
        host, port = data.server.address
        if host == MAGIC_HOST:
            data.server.error = "shellfiend.internal is answered by the proxy itself"
            return
        addresses = await resolve(host)
        if not addresses:
            return  # let the connection attempt produce the ordinary name-resolution error
        if all(is_outside_address(a) for a in addresses):
            return
        if not self.private_allowed(data.client, host, port):
            data.server.error = f"Shellfiend boundary: {host} resolves to a private or local address ({', '.join(addresses)})"

    def server_connected(self, data):
        # The name was checked before connecting; check the address actually reached, in case it changed in between.
        peer = data.server.peername
        host, port = data.server.address
        if peer and not is_outside_address(peer[0]) and not self.private_allowed(data.client, host, port):
            data.server.error = f"Shellfiend boundary: {host} connected to a private or local address ({peer[0]})"
            tell("/proxy/note", {"source": data.client.peername[0], "kind": "rebinding", "host": host, "address": peer[0]})

    def private_allowed(self, client, host, port):
        expiry = self.private_ok.get((client.peername[0], host, port))
        return bool(expiry and expiry > time.time())

    # ---- what came back ----------------------------------------------------------------------------------------

    def responseheaders(self, flow: http.HTTPFlow):
        if flow.metadata.get("sf_redact"):
            flow.response.stream = False

    def response(self, flow: http.HTTPFlow):
        if flow.request.host == MAGIC_HOST or flow.metadata.get("sf_denied"):
            return
        secrets = flow.metadata.get("sf_redact") or []
        if secrets and flow.response.raw_content:
            content = flow.response.raw_content
            for secret in secrets:
                content = content.replace(secret.encode(), b"[redacted by shellfiend]")
            flow.response.raw_content = content
            for name, value in list(flow.response.headers.items()):
                for secret in secrets:
                    if secret in value:
                        flow.response.headers[name] = value.replace(secret, "[redacted by shellfiend]")
        size = len(flow.response.raw_content or b"") or int(flow.response.headers.get("Content-Length", "0") or 0)
        tell("/proxy/flow", {
            "flow": flow.id, "status": flow.response.status_code, "response_bytes": size,
            "seconds": round(time.time() - self.started.pop(flow.id, time.time()), 3),
        })

    def error(self, flow: http.HTTPFlow):
        self.started.pop(flow.id, None)
        if flow.request.host == MAGIC_HOST or flow.metadata.get("sf_denied"):
            return
        tell("/proxy/flow", {"flow": flow.id, "error": str(flow.error)[:300]})

    # ---- things that are not http --------------------------------------------------------------------------------

    async def tcp_start(self, flow):
        peer = flow.client_conn.peername
        host, port = flow.server_conn.address if flow.server_conn.address else ("", 0)
        user, token = self.who.get(flow.client_conn.id, ("", ""))
        if flow.client_conn.id in self.refused:
            flow.kill()
            return
        answer = await ask("/proxy/tcp", {"source": peer[0] if peer else "", "user": user, "token": token, "host": host, "port": port})
        if answer.get("action") != "allow":
            flow.kill()

    def tls_failed_client(self, data):
        peer = data.context.client.peername
        tell("/proxy/note", {
            "source": peer[0] if peer else "", "kind": "client_rejected_certificate",
            "host": data.context.client.sni or (data.context.server.address[0] if data.context.server.address else ""),
        })


addons = [Boundary()]
