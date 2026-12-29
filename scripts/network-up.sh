#!/bin/sh
# Creates the private bridge that LXC containers and virtual machines are plugged into.
set -e
BRIDGE="${HOSTDECK_BRIDGE:-br0}"
GATEWAY="${HOSTDECK_NET:-10.77}.0.1/24"
ip link show "$BRIDGE" >/dev/null 2>&1 || ip link add name "$BRIDGE" type bridge stp_state 0 forward_delay 0
ip addr show dev "$BRIDGE" | grep -q " $GATEWAY " || ip addr add "$GATEWAY" dev "$BRIDGE"
ip link set "$BRIDGE" up
sysctl -q -w net.ipv4.ip_forward=1
