# The boundary proxy: every byte a machine sends anywhere goes through this container.
FROM mitmproxy/mitmproxy:12.3.1
COPY boundary_addon.py /addon/boundary_addon.py
ENTRYPOINT []
CMD ["mitmdump", "--quiet", "--listen-host", "0.0.0.0", "--listen-port", "8080", \
     "--set", "confdir=/ca", "--set", "connection_strategy=lazy", "--set", "block_global=false", \
     "--set", "stream_large_bodies=64m", "-s", "/addon/boundary_addon.py"]
