# The boundary proxy: every byte a machine sends anywhere goes through this container.
FROM mitmproxy/mitmproxy:12.3.1
COPY boundary_addon.py /addon/boundary_addon.py
ENTRYPOINT []
# No "stream_large_bodies": with it, the proxy software changes by itself to "pass the body on as it comes" when a body
# grows large, at a moment when the add-on has made no decision. The add-on says for each body if it is kept or passed on.
# tcp_timeout: a call to the control plane can wait for half an hour with no bytes (a wait for a helper, a question to
# the user). The proxy closes a connection that is silent for longer than this; its usual 600 seconds broke such a wait.
CMD ["mitmdump", "--quiet", "--listen-host", "0.0.0.0", "--listen-port", "8080", \
     "--set", "confdir=/ca", "--set", "connection_strategy=lazy", "--set", "block_global=false", \
     "--set", "tcp_timeout=3600", "-s", "/addon/boundary_addon.py"]
