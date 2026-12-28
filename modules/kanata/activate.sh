#!/bin/bash
set -euo pipefail

source_binary=$1
source_iconv=$2
source_charset=$3
label=$4
virtualhid_daemon=$5
destination=$6
lib_dir=$7
# the live checkout and the activated generation can differ: without these two,
# fall back to an ad-hoc signature.
rcodesign=${8:-}
identity_dir=${9:-}

for target in "$destination" "$lib_dir/libiconv.2.dylib" "$lib_dir/libcharset.1.dylib"; do
  if [ -d "$target" ]; then
    echo "refusing to replace directory target: $target" >&2
    exit 1
  fi
done

if [ ! -x "$virtualhid_daemon" ]; then
  echo "warning: Karabiner VirtualHIDDevice daemon missing; install/activate it manually before starting kanata" >&2
fi

# TCC needs real files at stable paths. Stage, relocate, and sign before replacing
# them; leave identical files alone so activation does not churn their identity.
mkdir -p "$(dirname "$destination")" "$lib_dir"
stage="$(mktemp -d "$(dirname "$(dirname "$destination")")/.kanata-stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/bin" "$stage/lib"

install -m 0755 "$source_binary" "$stage/bin/kanata"
install -m 0644 "$source_iconv" "$stage/lib/libiconv.2.dylib"
install -m 0644 "$source_charset" "$stage/lib/libcharset.1.dylib"

/usr/bin/install_name_tool \
  -change "$source_iconv" @executable_path/../lib/kanata/libiconv.2.dylib \
  "$stage/bin/kanata"
/usr/bin/install_name_tool \
  -id @loader_path/libcharset.1.dylib \
  "$stage/lib/libcharset.1.dylib"
/usr/bin/install_name_tool \
  -id @loader_path/libiconv.2.dylib \
  -change "$source_charset" @loader_path/libcharset.1.dylib \
  "$stage/lib/libiconv.2.dylib"

/usr/bin/codesign --force --sign - "$stage/lib/libcharset.1.dylib"
/usr/bin/codesign --force --sign - "$stage/lib/libiconv.2.dylib"

# macOS ties the Input Monitoring approval to the signature's designated
# requirement. ad-hoc, that is the hash of one build, so every update lost the
# approval. a certificate kept on this machine makes it "this identifier, signed
# by this certificate", which later builds still satisfy.
if [ -n "$rcodesign" ] && [ -n "$identity_dir" ]; then
  identity="$identity_dir/identity.pem"
  if [ ! -s "$identity" ]; then
    mkdir -p "$identity_dir"
    chmod 0700 "$identity_dir"
    cat > "$stage/identity.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $label local signing
[ext]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
    (
      umask 077
      /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 7300 \
        -config "$stage/identity.cnf" -keyout "$stage/key.pem" -out "$stage/cert.pem" 2>/dev/null
      cat "$stage/key.pem" "$stage/cert.pem" > "$identity.tmp"
    )
    mv -f "$identity.tmp" "$identity"
  fi
  # no keychain, and no timestamp server: activation must work offline.
  "$rcodesign" sign --timestamp-url none --pem-file "$identity" \
    --binary-identifier "$label" "$stage/bin/kanata" >/dev/null
else
  /usr/bin/codesign --force --sign - --identifier "$label" "$stage/bin/kanata"
fi
/usr/bin/codesign --verify --strict "$stage/bin/kanata"

# certificate signatures embed the signing time, so equal builds differ in bytes.
# compare the hash of the code and who signed it instead.
signature() {
  /usr/bin/codesign --display -vvv --requirements - "$1" 2>&1 | grep -E '^CDHash=|designated =>' || true
}

if [ ! -x "$destination" ] \
  || [ ! -f "$lib_dir/libiconv.2.dylib" ] \
  || [ ! -f "$lib_dir/libcharset.1.dylib" ] \
  || ! /usr/bin/codesign --verify --strict "$destination" 2>/dev/null \
  || [ "$(signature "$stage/bin/kanata")" != "$(signature "$destination")" ] \
  || ! cmp -s "$stage/lib/libiconv.2.dylib" "$lib_dir/libiconv.2.dylib" \
  || ! cmp -s "$stage/lib/libcharset.1.dylib" "$lib_dir/libcharset.1.dylib"; then
  mv -f "$stage/lib/libcharset.1.dylib" "$lib_dir/libcharset.1.dylib"
  mv -f "$stage/lib/libiconv.2.dylib" "$lib_dir/libiconv.2.dylib"
  mv -f "$stage/bin/kanata" "$destination"
fi

[ -f "$destination" ] && [ -x "$destination" ]
[ -f "$lib_dir/libiconv.2.dylib" ] && [ -f "$lib_dir/libcharset.1.dylib" ]
"$destination" --version >/dev/null
