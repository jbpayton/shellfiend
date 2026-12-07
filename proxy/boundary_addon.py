"""Shellfiend boundary proxy addon.

Every machine's only route out is this proxy. The addon holds no policy of its own: for each connection and
each request it asks the control plane (over a unix socket that only this container has) and does what it is
told: allow, deny with a reason the agent can read, or wait while a gate is decided. Three things are checked
here because only the proxy can see them: who is asking (source address, proxy credentials), where the name
really resolves, and what the client did with our certificate.

If the control plane cannot be reached, everything is denied.

Four rules keep a decision and what happens after it the same thing:

- No byte of a request goes out before the decision. A body is kept until the decision when it says its size and
  the size is small. A body that is large, or that does not say its size, is judged from its headers first.
- A name is looked up one time. The address that was checked is the address that the connection goes to.
- A name that the network profile refuses is not looked up at all, so the name cannot carry data to a resolver.
- A connection changes into a channel (a WebSocket) only when the request was judged as one. Bytes that are not
  HTTP go through only for a machine whose profile has raw tunnels.
"""
import asyncio
import base64
import ipaddress
import json
import os
import socket
import time
from urllib.parse import urlsplit

from mitmproxy import http

CONTROL_SOCKET = os.environ.get("SHELLFIEND_CONTROL_SOCKET", "/run/shellfiend/control.sock")
MAGIC_HOST = "shellfiend.internal"
PLACEHOLDER_MARK = "sf-placeholder-"
# Requests with a declared body above this are decided from their headers and then streamed, not buffered.
DECIDE_FROM_HEADERS_ABOVE = 32 * 1024 * 1024
BODY_SAMPLE_BYTES = 4096
# How long the answer of a lookup is used. It is long enough for the check and the connection after it, and no more.
KEEP_A_LOOKUP_SECONDS = 20
REDACTED = b"[redacted]"
# A request with one of these methods and no declared size has no body.
USUALLY_NO_BODY = ("GET", "HEAD", "OPTIONS", "DELETE", "TRACE")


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
        address = ipaddress.ip_address(text)
        return address.is_global and not address.is_multicast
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


def is_an_address(host):
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return False


def asks_for_a_websocket(headers):
    """True for each request that the proxy software can change into a WebSocket, also when it does not say so plainly."""
    return "websocket" in headers.get("Upgrade", "").lower() or any(name.lower().startswith("sec-websocket-") for name in headers.keys())


def mark_in_place_of(secret):
    """What is put where a secret was: of the same length, so the size that the answer declared stays correct."""
    return (REDACTED + b"*" * len(secret))[:len(secret)]


class Passing:
    """What a body does while it goes through: its bytes are counted, and in an answer the secrets are taken out."""

    def __init__(self, flow, counted_as, secrets=()):
        self.flow, self.counted_as = flow, counted_as
        self.secrets = [secret.encode() for secret in secrets if secret]
        # A secret can be cut in two by the end of a piece. So the end of each piece waits for the next one.
        self.keep = max((len(secret) for secret in self.secrets), default=1) - 1
        self.tail = b""

    def __call__(self, data):
        self.flow.metadata[self.counted_as] = self.flow.metadata.get(self.counted_as, 0) + len(data)
        if not self.secrets:
            return data
        joined = self.tail + data
        for secret in self.secrets:
            joined = joined.replace(secret, mark_in_place_of(secret))
        if not data:  # the end of the body
            self.tail = b""
            return joined
        cut = max(len(joined) - self.keep, 0)
        self.tail = joined[cut:]
        # A piece with nothing in it would say "the end" to a client that reads the body in chunks.
        return [joined[:cut]] if cut else []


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
        self.lookups = {}        # name -> (addresses, expiry); the answer that the check and the connection both use
        self.cut = {}            # server connection id -> reason; raw connections that must not open

    # ---- one lookup for the check and for the connection ---------------------------------------------------

    def running(self):
        # A name can give a public address to the check and a private address to the connection a moment later
        # ("DNS rebinding"). So each lookup of this process goes through here: the answer is kept for a short time,
        # and the connection gets the addresses that the check saw.
        loop = asyncio.get_running_loop()
        original, lookups = loop.getaddrinfo, self.lookups

        async def getaddrinfo(host, port, **more):
            if not isinstance(host, str) or is_an_address(host):
                return await original(host, port, **more)
            name = host.lower()
            kept = lookups.get(name)
            if not kept or kept[1] < time.time():
                kept = (sorted({info[4][0] for info in await original(host, None)}), time.time() + KEEP_A_LOOKUP_SECONDS)
                if len(lookups) > 2000:
                    for old in [key for key, value in lookups.items() if value[1] < time.time()]:
                        del lookups[old]
                lookups[name] = kept
            found = []
            for address in kept[0]:
                try:
                    found += await original(address, port, **more)
                except OSError:
                    pass  # an address of a family that the caller did not ask for
            if not found:
                raise socket.gaierror(socket.EAI_NONAME, f"no address for {host}")
            return found

        loop.getaddrinfo = getaddrinfo

    async def name_refused(self, who, host, port):
        """Before a lookup: the reason when the network profile refuses this name, or None. An address is not looked up."""
        if is_an_address(host):
            return None
        answer = await ask("/proxy/name", {**who, "host": host, "port": port})
        return None if answer.get("action") == "allow" else answer.get("reason", "no reason given")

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
        refused = await self.name_refused(self.caller(flow), host, port)
        if refused:
            self.refused[flow.client_conn.id] = refused
            return
        addresses = await resolve(host)
        answer = await ask("/proxy/connect", {
            **self.caller(flow), "host": host, "port": port, "addresses": addresses,
            "outside": bool(addresses) and all(is_outside_address(a) for a in addresses),
        })
        if answer.get("action") != "allow":
            # A client only shows "CONNECT tunnel failed" for a refused CONNECT and drops the body. So the tunnel
            # is accepted, nothing is connected upstream, and the first request inside it gets the refusal with
            # its reason. Anything in the tunnel that is not HTTP is cut off in server_connect.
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
        request = flow.request
        try:
            declared = int(request.headers.get("Content-Length", "0") or 0)
        except ValueError:
            declared = 0
        # A body in chunks, or a body of HTTP/2 with no Content-Length: nobody knows its size before its end.
        no_size = "Content-Length" not in request.headers and (
            "Transfer-Encoding" in request.headers or ((request.is_http2 or request.is_http3) and request.method.upper() not in USUALLY_NO_BODY))
        if declared > DECIDE_FROM_HEADERS_ABOVE or no_size:
            # Too large to keep, or of a size that is not known: the decision comes first, from the headers, and
            # only then the body goes through. The bytes of a body with no declared size are counted while they go.
            await self.decide(flow, declared, b"", no_size)
            if flow.response is None:
                request.stream = Passing(flow, "sf_sent") if no_size else True
            else:
                request.stream = False
        else:
            request.stream = False

    async def request(self, flow: http.HTTPFlow):
        if flow.request.host == MAGIC_HOST:
            await self.capability_call(flow)
            return
        if flow.metadata.get("sf_decided"):
            return
        body = flow.request.raw_content or b""
        await self.decide(flow, len(body), body[:BODY_SAMPLE_BYTES])

    def deny(self, flow, reason):
        flow.metadata["sf_denied"] = True
        flow.response = denial(reason)

    async def decide(self, flow, body_bytes, sample, size_not_declared=False):
        flow.metadata["sf_decided"] = True
        request = flow.request
        host, port = request.host, request.port
        if flow.client_conn.id in self.refused:
            self.deny(flow, self.refused[flow.client_conn.id])
            return
        source = self.caller(flow)["source"]
        # The name that is judged is the name of the destination. A Host header with a different name would ask a
        # server that serves many sites for a site that nobody judged.
        try:
            claimed = urlsplit("//" + request.host_header).hostname if request.host_header else None
        except ValueError:
            claimed = ""
        if claimed is not None and claimed.lower().rstrip(".") != host.lower().strip("[]").rstrip("."):
            tell("/proxy/note", {"source": source, "kind": "host_header", "host": host, "claimed": claimed or request.host_header})
            self.deny(flow, f"The Host header of the request names {claimed or 'a host that cannot be read'}, and the request goes to {host}. The two must be the same name.")
            return
        refused = await self.name_refused(self.caller(flow), host, port)
        if refused:
            self.deny(flow, refused)
            return
        channel = asks_for_a_websocket(request.headers)
        if not channel and "Upgrade" in request.headers:
            # A change to a different protocol (h2c, for example) is not passed on: the request stays HTTP/1.1.
            for name in ("Upgrade", "HTTP2-Settings"):
                request.headers.pop(name, None)
            kept = [token.strip() for token in request.headers.get("Connection", "").split(",") if token.strip().lower() not in ("", "upgrade", "http2-settings")]
            if kept:
                request.headers["Connection"] = ", ".join(kept)
            else:
                request.headers.pop("Connection", None)
        addresses = await resolve(host)
        answer = await ask("/proxy/request", {
            **self.caller(flow), "flow": flow.id, "method": request.method, "scheme": request.scheme,
            "host": host, "port": port, "path": request.path.split("?", 1)[0],
            "query_bytes": len(request.path.split("?", 1)[1]) if "?" in request.path else 0,
            "body_bytes": body_bytes, "size_not_declared": size_not_declared, "content_type": request.headers.get("Content-Type", ""),
            "body_sample": sample.decode("utf-8", "replace"),
            "has_authorization": "Authorization" in request.headers or "Cookie" in request.headers,
            "placeholder": placeholder_in(request.headers),
            "websocket": channel,
            "addresses": addresses,
            "outside": bool(addresses) and all(is_outside_address(a) for a in addresses),
        })
        request.headers.pop("Proxy-Authorization", None)
        if answer.get("action") != "allow":
            self.deny(flow, answer.get("reason", "no reason given"))
            return
        if channel:
            flow.metadata["sf_channel"] = True
        if answer.get("private_ok"):
            self.private_ok[(flow.client_conn.peername[0], host, port)] = time.time() + 600
        for name, value in (answer.get("set_headers") or {}).items():
            request.headers[name] = value
        if answer.get("redact"):
            flow.metadata["sf_redact"] = answer["redact"]
            # The answer must come back in plain bytes, or a secret in it cannot be found and taken out.
            request.headers["Accept-Encoding"] = "identity"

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
        # A tunnel that was refused, or bytes that are not HTTP from a machine with no raw tunnels: no connection.
        reason = self.cut.pop(data.server.id, None) or self.refused.get(data.client.id)
        if reason:
            data.server.error = f"Shellfiend boundary: {reason}"
            return
        # A new lookup now. Its answer is checked here, and the connection that comes next gets the same answer.
        self.lookups.pop(host.lower(), None)
        addresses = await resolve(host)
        if not addresses:
            return  # let the connection attempt produce the ordinary name-resolution error
        if all(is_outside_address(a) for a in addresses):
            return
        if not self.private_allowed(data.client, host, port):
            data.server.error = f"Shellfiend boundary: {host} resolves to a private or local address ({', '.join(addresses)})"
            if not is_an_address(host):
                # The request was judged with a public address for this name, or it did not get here.
                tell("/proxy/note", {"source": data.client.peername[0], "kind": "rebinding", "host": host, "address": addresses[0]})

    def private_allowed(self, client, host, port):
        expiry = self.private_ok.get((client.peername[0], host, port))
        return bool(expiry and expiry > time.time())

    # ---- what came back ----------------------------------------------------------------------------------------

    def responseheaders(self, flow: http.HTTPFlow):
        if flow.request.host == MAGIC_HOST or flow.metadata.get("sf_denied"):
            return
        response = flow.response
        if response.status_code == 101:
            # The server wants to change the connection into something that is not HTTP. That is for a request that
            # was judged as a WebSocket, and for no other: not for a server that says 101 to an ordinary request, and
            # not for a different protocol.
            websocket = response.headers.get("Upgrade", "").lower() == "websocket" and "Sec-WebSocket-Version" in flow.request.headers
            if not (flow.metadata.get("sf_channel") and websocket):
                peer = flow.client_conn.peername
                tell("/proxy/note", {"source": peer[0] if peer else "", "kind": "change_of_protocol", "host": flow.request.host})
                flow.metadata["sf_denied"] = True
                flow.kill()
            return
        secrets = flow.metadata.get("sf_redact") or []
        for name, value in list(response.headers.items()):
            for secret in secrets:
                if secret in value:
                    response.headers[name] = value = value.replace(secret, mark_in_place_of(secret.encode()).decode())
        # The body goes through as it comes, so an answer of any size needs no memory. Its bytes are counted, and
        # the secrets are taken out of it.
        response.stream = Passing(flow, "sf_received", secrets)

    def response(self, flow: http.HTTPFlow):
        if flow.request.host == MAGIC_HOST or flow.metadata.get("sf_denied"):
            return
        tell("/proxy/flow", {
            "flow": flow.id, "status": flow.response.status_code,
            "response_bytes": flow.metadata.get("sf_received", 0) or len(flow.response.raw_content or b""),
            "sent_bytes": flow.metadata.get("sf_sent", 0),
            "seconds": round(time.time() - self.started.pop(flow.id, time.time()), 3),
        })

    def error(self, flow: http.HTTPFlow):
        self.started.pop(flow.id, None)
        if flow.request.host == MAGIC_HOST or flow.metadata.get("sf_denied"):
            return
        tell("/proxy/flow", {"flow": flow.id, "error": str(flow.error)[:300], "sent_bytes": flow.metadata.get("sf_sent", 0)})

    # ---- things that are not http --------------------------------------------------------------------------------

    async def tcp_start(self, flow):
        # The proxy software does not stop a raw connection that an add-on kills here. The stop that works is in
        # server_connect: the connection to the destination is not made.
        peer = flow.client_conn.peername
        host, port = flow.server_conn.address if flow.server_conn.address else ("", 0)
        user, token = self.who.get(flow.client_conn.id, ("", ""))
        if flow.client_conn.id in self.refused:
            return
        answer = await ask("/proxy/tcp", {"source": peer[0] if peer else "", "user": user, "token": token, "host": host, "port": port})
        if answer.get("action") != "allow":
            if len(self.cut) > 1000:
                self.cut.clear()
            self.cut[flow.server_conn.id] = answer.get("reason", "no reason given")

    def tls_failed_client(self, data):
        peer = data.context.client.peername
        tell("/proxy/note", {
            "source": peer[0] if peer else "", "kind": "client_rejected_certificate",
            "host": data.context.client.sni or (data.context.server.address[0] if data.context.server.address else ""),
        })


addons = [Boundary()]
