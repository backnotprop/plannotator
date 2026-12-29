#!/usr/bin/env bash
# Developer ID files for release.yml's sign-macos job.
#   developer-id.sh csr [dir]           private key + CSR to upload at developer.apple.com
#   developer-id.sh p12 <cer> [dir]     the downloaded certificate + key -> .p12 and its password
# dir defaults to ~/plannotator-developer-id. The key never leaves that folder.
set -euo pipefail

usage() { sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
repo=backnotprop/plannotator

cmd="${1:-}"
case "$cmd" in
  csr)
    dir="${2:-$HOME/plannotator-developer-id}"
    mkdir -p "$dir"; chmod 700 "$dir"
    [ ! -e "$dir/developer-id.key" ] || { echo "$dir/developer-id.key exists; not overwriting it" >&2; exit 1; }
    (umask 077; openssl genrsa -out "$dir/developer-id.key" 2048 2>/dev/null)
    openssl req -new -key "$dir/developer-id.key" -out "$dir/developer-id.csr" \
      -subj "/CN=Plannotator Developer ID/O=Plannotator"
    echo "Wrote $dir/developer-id.key (keep it private) and $dir/developer-id.csr."
    echo "Upload developer-id.csr at https://developer.apple.com/account/resources/certificates/add"
    echo "(Developer ID Application, G2 Sub-CA), download the .cer, then run:"
    echo "  bash $0 p12 <path to developerID_application.cer> $dir"
    ;;
  p12)
    cer="${2:-}"; [ -n "$cer" ] || usage
    dir="${3:-$HOME/plannotator-developer-id}"
    key="$dir/developer-id.key"
    [ -f "$key" ] || { echo "no $key: run 'csr' first, with the same dir" >&2; exit 1; }
    pem="$dir/developer-id.pem"
    openssl x509 -in "$cer" -inform DER -out "$pem" 2>/dev/null || openssl x509 -in "$cer" -out "$pem"
    subject="$(openssl x509 -in "$pem" -noout -subject)"
    case "$subject" in
      *"Developer ID Application"*) ;;
      *) echo "not a Developer ID Application certificate: $subject" >&2; exit 1 ;;
    esac
    if [ "$(openssl x509 -in "$pem" -noout -pubkey)" != "$(openssl pkey -in "$key" -pubout)" ]; then
      echo "the certificate was not made from $dir/developer-id.csr" >&2; exit 1
    fi
    password="$(openssl rand -hex 24)"
    # 3DES/SHA1: the PKCS#12 form every macOS `security import` reads.
    (umask 077
      openssl pkcs12 -export -inkey "$key" -in "$pem" -name "Plannotator Developer ID" \
        -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 \
        -passout "pass:$password" -out "$dir/developer-id.p12"
      printf '%s' "$password" > "$dir/developer-id.p12.password")
    identity="$(openssl x509 -in "$pem" -noout -subject -nameopt multiline | sed -n 's/^ *commonName *= *//p')"
    echo "Wrote $dir/developer-id.p12 for: $identity"
    echo
    echo "Set the secrets in the apple-signing environment (AuthKey_<KEY_ID>.p8 is the App Store Connect API key):"
    echo "  base64 -i '$dir/developer-id.p12' | gh secret set APPLE_DEVELOPER_ID_P12 --env apple-signing --repo $repo"
    echo "  gh secret set APPLE_DEVELOPER_ID_P12_PASSWORD --env apple-signing --repo $repo < '$dir/developer-id.p12.password'"
    echo "  gh secret set APPLE_DEVELOPER_ID_IDENTITY --env apple-signing --repo $repo --body '$identity'"
    echo "  base64 -i AuthKey_<KEY_ID>.p8 | gh secret set APPLE_NOTARY_KEY_P8 --env apple-signing --repo $repo"
    echo "  gh secret set APPLE_NOTARY_KEY_ID --env apple-signing --repo $repo --body <KEY_ID>"
    echo "  gh secret set APPLE_NOTARY_ISSUER_ID --env apple-signing --repo $repo --body <ISSUER_ID>"
    ;;
  *) usage ;;
esac
