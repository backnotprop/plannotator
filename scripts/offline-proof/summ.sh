#!/bin/bash
d=$1
echo "== $d"
echo "-- names looked up (DNS):"; sort $d/dns.log | uniq -c
echo "-- non-loopback connect() calls:"
grep "connect(" $d/connect.log | grep -vE '127\.0\.0\.|"::1"|AF_UNIX|sa_family=AF_NETLINK' | grep -oE 'sa_family=AF_INET6?, sin6?_port=htons\([0-9]+\), (inet_pton\(AF_INET6, "[^"]*"|sin_addr=inet_addr\("[^"]*"\))' | sort | uniq -c
echo "-- reached stand-in:"; sort $d/stand.log 2>/dev/null | uniq -c
