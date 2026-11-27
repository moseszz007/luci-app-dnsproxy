# luci-app-dnsproxy

> [dnsproxy][] is a simple DNS proxy server that supports all existing DNS protocols including
`DNS-over-TLS`, `DNS-over-HTTPS`, `DNSCrypt`, and `DNS-over-QUIC`. Moreover,
it can work as a `DNS-over-HTTPS`, `DNS-over-TLS` or `DNS-over-QUIC` server.

The LuCI interface also supports reusable DNS profiles.  Each profile stores
its own bootstrap, upstream, and fallback server lists and can apply all three
lists at once.  Editable example profiles for Cloudflare, Quad9, Google, and a
mixed parallel setup are included to demonstrate the feature.

## Editing servers

The **Upstreams** tab edits the live configuration directly:

- Type a server into the input field and press `+` or `Enter` to add it.
- Click an existing entry to move it back into the input field, change it and
  add it again.
- Drag entries to reorder them; click the `Г—` area on the right to delete one.
- Upstreams may be plain addresses (`1.1.1.1`), DoH (`https://...`), DoT
  (`tls://...`), DoQ (`quic://...`), DNSCrypt (`sdns://...`), or domain-specific
  rules such as `[/lan/]192.168.1.1:53`.
- Long domain rules such as `[/a.com/b.com/.../]1.1.1.1` are collapsed into a
  compact summary. Click the summary to expand the domain list, or press
  **Edit** to change the whole rule in a text area.

Profiles are optional: press **Apply** in a profile row to copy its lists into
the live configuration, or press **Save current as profile** to create a new
template from the lists currently shown.  The **Active** badge marks the
profile that matches the saved configuration.

## Requirements

- OpenWrt >= 24.10

## How to install

1. Go to [here](https://fantastic-packages.github.io/releases/)
2. Download the latest version of ipk
3. Login router and goto **System --> Software**
4. Upload and install ipk
5. Reboot if the app is not automatically added in page
6. Goto **Services --> DNS Proxy**

## Build

Compile from OpenWrt/LEDE SDK

```
# Take the x86_64 platform as an example
tar xjf openwrt-sdk-22.03.5-x86-64_gcc-8.4.0_musl.Linux-x86_64.tar.xz
# Go to the SDK root dir
cd OpenWrt-sdk-*-x86_64_*
# First run to generate a .config file
make menuconfig
./scripts/feeds update -a
./scripts/feeds install -a
# Get Makefile
git clone --depth 1 --branch master --single-branch --no-checkout https://github.com/muink/luci-app-dnsproxy.git package/luci-app-dnsproxy
pushd package/luci-app-dnsproxy
umask 022
git checkout
popd
# Select the package LuCI -> Applications -> luci-app-dnsproxy
make menuconfig
# Start compiling
make package/luci-app-dnsproxy/compile V=99
```

## Build ipk and apk packages

For a pure LuCI package no OpenWrt SDK is required:

```
python3 scripts/build-packages.py --version 2026.11.27-r4
```

The script writes to `dist/`:

- `luci-app-dnsproxy_2026.11.27-r4_all.ipk` — for opkg (OpenWrt <= 24.10)
- `luci-app-dnsproxy-2026.11.27-r4.apk` — for apk (OpenWrt >= 25.12)
- `luci-app-dnsproxy.rsa.pub` — public key for the signed apk

The first run also creates the signing key in `keys/`. Keep the private key
there and do not commit it; `dist/` and `keys/` are ignored by Git.

Install the package:

```
# opkg
opkg install luci-app-dnsproxy_2026.11.27-r4_all.ipk

# apk: install the public key once, then the package
cp luci-app-dnsproxy.rsa.pub /etc/apk/keys/
apk add /tmp/luci-app-dnsproxy-2026.11.27-r4.apk
```

An apk built with `--no-sign` has to be installed with
`apk add --allow-untrusted <file>.apk`. Signing needs Python's
`cryptography` module (`pip install cryptography`).

[dnsproxy]: https://github.com/AdguardTeam/dnsproxy

## License

This project is licensed under the [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)
