import socket, sys
log = open(sys.argv[1], "a")
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", 53))
while True:
    d, a = s.recvfrom(512)
    i = 12; parts = []
    while d[i]: n = d[i]; parts.append(d[i+1:i+1+n].decode()); i += n + 1
    log.write(".".join(parts) + "\n"); log.flush()
    r = d[:2] + b"\x81\x83" + d[4:6] + b"\x00\x00\x00\x00\x00\x00" + d[12:]
    s.sendto(r, a)
