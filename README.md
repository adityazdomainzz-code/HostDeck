# HostDeck

A self-hosted control panel for one server: Docker, LXC and QEMU/KVM VPS instances, websites with automatic HTTPS, 1-click apps, databases, files, firewall and backups.

## Install

You need a server with a fresh **Ubuntu 22.04 or 24.04** (x86-64), root access, 2 GB of memory (4 GB or more recommended) and 10 GB of free disk space. Ports 80 and 443 must be free.

1. Copy the archive to the server and sign in:
   ```
   scp hostdeck.tar.gz root@SERVER-IP:
   ssh root@SERVER-IP
   ```
2. Unpack and install:
   ```
   tar -xzf hostdeck.tar.gz && sudo bash hostdeck/install.sh
   ```
3. Open the address the installer prints (`https://SERVER-IP:8443`) and sign in with the printed password. The browser warns about the self-signed certificate. To get a trusted one, set a domain under **Security & Backups → Panel settings**.

**QEMU/KVM needs hardware virtualization.** Use a bare-metal server, or a cloud VPS with nested virtualization enabled. Check with `ls /dev/kvm`. Without it the installer still works, and Docker and LXC VPS instances run normally.

If your provider has its own firewall, open ports 80, 443, 8443 and 22000–22999 (SSH to your VPS instances) there too.

## Everyday commands

| Task | Command |
| --- | --- |
| New admin password | `sudo hostdeck reset-password` |
| Logs | `journalctl -u hostdeck -f` |
| Restart | `sudo systemctl restart hostdeck` |
| Update | Unpack the new version and run `sudo bash hostdeck/install.sh` again |

## How it works

| Part | Choice |
| --- | --- |
| Backend | Node.js 24, Fastify, SQLite (`/var/lib/hostdeck/hostdeck.db`) |
| Frontend | React, Tailwind CSS, xterm.js |
| Docker VPS | One container per VPS with its own SSH server |
| LXC VPS | Incus, the community successor of LXD, on a Btrfs pool with disk limits |
| QEMU/KVM VPS | libvirt, cloud images and cloud-init |
| Web server | Caddy, one file per site in `/etc/caddy/hostdeck` |
| Networking | LXC and QEMU guests share the bridge `br0` (10.77.0.0/24), Docker VPS instances use 10.77.1.0/24. All reach the internet through NAT, and each gets a public SSH port from 22000 up. |

Each website has its own Linux user, so one hacked site cannot read the files of another.

### Good to know

- The panel runs as root, because it manages virtual machines, users and the firewall. Whoever has its password controls the server. Limit port 8443 to your own address under **Security & Backups** if you can.
- Ports forwarded to a VPS, and apps installed without a domain, are reachable from the internet without a UFW rule.
- Docker can enforce the disk size of a VPS only on some storage setups. The VPS page tells you when it cannot. LXC and QEMU always enforce it (LXC: when Btrfs is available).
- Backups are stored on the same server, in `/var/lib/hostdeck/backups`. Download important ones.
- CentOS Stream 10 needs a processor with AVX2.
- To use your own LXC image, import it into Incus with the alias `hostdeck-ubuntu-24.04`, `hostdeck-debian-12`, `hostdeck-alpine` or `hostdeck-centos-stream-10`.

### Installer settings

Set these on the first run, for example `sudo HOSTDECK_PORT=9443 bash hostdeck/install.sh`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOSTDECK_PORT` | `8443` | Port of the panel |
| `HOSTDECK_NET` | `10.77` | First two numbers of the private networks |
| `HOSTDECK_BRIDGE` | `br0` | Name of the private bridge (`hdbr0` when `br0` already exists) |
| `HOSTDECK_PUBLIC_IP` | detected | Public address of the server |
| `HOSTDECK_LXC_DISK_GB` | 40% of free space | Size of the LXC storage pool |
| `HOSTDECK_ALLOW_EMULATION` | `0` | `1` allows virtual machines without KVM, which is very slow |

## Development

```
npm install
npm run build   # frontend into dist/
npm test        # unit tests
```

Licensed under the MIT License.
