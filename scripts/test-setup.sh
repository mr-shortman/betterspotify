#!/bin/bash
# Tests setup.sh without containers and network: `docker` and `curl` are stand-ins, only `docker compose config` is the real one,
# where it exists. Looks at the .env that comes out, because everything else follows from it.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
real=$(command -v docker || true)

cat >"$work/bin/docker" <<EOF
#!/bin/bash
# What the script starts is written down, everything succeeds.
echo "docker \$*" >>"$work/calls"
case "\$*" in
  "compose version"*) echo 5.0.0 ;;
  "compose config"*) if [[ -n "$real" ]] && "$real" compose version >/dev/null 2>&1; then exec "$real" "\$@"; fi ;;
  "compose ps --status running --quiet homejam") cat "$work/running" 2>/dev/null ;;
  "compose ps --status running"*) echo id ;;
  "ps -a -f label=com.docker.compose.project="*) cat "$work/other" 2>/dev/null ;;
  # A Traefik of somebody else, when the file with its arguments is there.
  "ps -q --filter publish=443") [[ ! -f "$work/arguments" ]] || echo 0a1b ;;
  "inspect 0a1b --format {{.Name}}"*) echo "/edge|/srv/edge|edge|traefik:v3.8 Traefik" ;;
  "inspect 0a1b --format {{range .Args}}"*) cat "$work/arguments" ;;
  "inspect 0a1b --format {{range \$name"*) echo "bridge few many " ;;
  "inspect 0a1b --format {{with index .NetworkSettings.Networks \"few\""*) echo 172.30.251.2 ;;
  "network inspect few --format {{.Internal}}"*) echo "false 1" ;;
  "network inspect many --format {{.Internal}}"*) echo "false 4" ;;
  "network inspect many --format {{range .IPAM"*) echo "172.20.0.0/16 fd00::/64 " ;;
  "port 0a1b") echo "8443/tcp -> 0.0.0.0:443" ;;
  "compose logs --no-log-prefix homejam") echo '{"msg": "There is no account yet. Setup code for the first one: 0123abcd"}' ;;
esac
exit 0
EOF
cat >"$work/bin/curl" <<EOF
#!/bin/bash
# The API of a server without an account yet.
out="" method="" previous=""
for argument in "\$@"; do
  case \$previous in -o) out=\$argument ;; -X) method=\$argument ;; esac
  previous=\$argument
done
echo "\$method \${!#}" >>"$work/requests"
case "\$method \${!#}" in
  "GET "*/api/auth/status) echo '{"setup_required":true}' >"\$out" ;;
  "POST "*/api/auth/app-login) echo '{"token":"ba_app","user":{"username":"anna"}}' >"\$out" ;;
  "POST "*/api/bridges) echo '{"id":1,"online":false,"token":"bb_new"}' >"\$out" ;;
  "POST "*/api/analyzers) echo '{"id":1,"online":false,"token":"bn_new"}' >"\$out" ;;
  "GET "*/api/bridges) echo '[{"id":1,"online":true}]' >"\$out" ;;
  "GET "*github*) exit 22 ;;
  " "*) exit 22 ;;
  *) echo '{}' >"\$out" ;;
esac
printf 200
EOF
printf '#!/bin/bash\nexit 0\n' >"$work/bin/sleep"
chmod +x "$work"/bin/*
# A login of its own, so that nothing of this computer decides.
export PATH="$work/bin:$PATH" LANG=C NO_COLOR=1 HOME="$work" HOMEJAM_ANDROID=false

name="" folder=""
begin() {
  name=$1 folder=$work/$2
  mkdir "$folder"
  cp -R "$root"/compose*.yaml "$root/setup.sh" "$root/docker" "$folder/"
  : >"$work/calls"; : >"$work/requests"; : >"$work/running"
  cd "$folder"
}
# Without a terminal the answers come from stdin.
setup() { setsid -w ./setup.sh "$@" >"$work/output" 2>&1; }
fail() { echo "FAILED: $name: $1" >&2; echo "--- output" >&2; cat "$work/output" >&2; echo "--- .env" >&2; cat .env >&2 || true; exit 1; }
has() { grep -qxF -- "$1" .env || fail "missing in .env: $1"; }
lacks() { if grep -q -- "$1" .env; then fail "should not be in .env: $1"; fi; }
shows() { grep -qF -- "$1" "$work/output" || fail "not shown: $1"; }

begin "try it out" local
ACCESS=local HOMEJAM_PORT=8055 setup server --yes </dev/null || fail "exit code"
has PUBLIC_URL=http://localhost:8055
has HOMEJAM_PORT=8055
has COMPOSE_FILE=compose.yaml
shows "http://localhost:8055/setup#0123abcd"
[[ $(stat -c %a .env) == 600 ]] || fail ".env can be read by others"
[[ $(sed -n 's/^SESSION_SECRET=//p' .env) =~ ^[0-9a-f]{64}$ ]] || fail "no secret"
cp .env before
setup server --yes </dev/null || fail "second run"
cmp -s .env before || fail "a second run changes .env"

name="change to a domain, own lines stay"
printf '# mine\nCOMPOSE_FILE=compose.yaml:mine.yaml\nOWN=1\n' >>.env
sed -i '/^COMPOSE_FILE=compose.yaml$/d' .env
cp compose.music.yaml mine.yaml
echo id >"$work/running"
IMPORT_FOLDER=/tmp IMPORT_USER=anna ACCESS=caddy PUBLIC_URL=Music.Example.com/ setup server --yes </dev/null || true
: >"$work/running"
# The ports 80 and 443 may be taken on this computer; then the script stops on purpose.
if ! grep -q "in use" "$work/output"; then
  has PUBLIC_URL=https://music.example.com
  has COMPOSE_FILE=compose.yaml:mine.yaml:compose.caddy.yaml:compose.music.yaml
  has IMPORT_USER=anna
fi
has "# mine"
has OWN=1

begin "own proxy" proxy
ACCESS=proxy PUBLIC_URL=music.example.com PROXY_NETWORK=net TRUSTED_PROXIES=172.30.251.2 setup server --yes </dev/null || fail "exit code"
has COMPOSE_FILE=compose.yaml:compose.proxy.yaml
has TRUSTED_PROXIES=172.30.251.2
ACCESS=host PUBLIC_URL=music.example.com DOWNLOAD_PAUSE_S=9 setup server --yes </dev/null || fail "exit code"
has COMPOSE_FILE=compose.yaml
has DOWNLOAD_PAUSE_S=9
lacks PROXY_NETWORK
shows "http://127.0.0.1:"

begin "Traefik that runs already" traefik
printf '%s\n' --providers.docker=true --entrypoints.web.address=:8080 --entrypoints.secure.address=:8443 --certificatesresolvers.le.acme.tlschallenge=true >"$work/arguments"
ACCESS=traefik PUBLIC_URL=music.example.com setup server --yes </dev/null || fail "exit code"
has COMPOSE_FILE=compose.yaml:compose.proxy.yaml:compose.traefik-labels.yaml
has PROXY_NETWORK=many
has TRUSTED_PROXIES=172.20.0.0/16,fd00::/64
has TRAEFIK_HOST=music.example.com
has TRAEFIK_ENTRYPOINT=secure
has TRAEFIK_CERTRESOLVER=le
shows "Traefik leads to Homejam"
cp .env before
setup server --yes </dev/null || fail "second run"
cmp -s .env before || fail "a second run changes .env"
PROXY_NETWORK=few TRAEFIK_CERTRESOLVER= setup server --yes </dev/null || fail "exit code"
has TRUSTED_PROXIES=172.30.251.2
lacks TRAEFIK_CERTRESOLVER

name="Traefik without labels"
printf '%s\n' --providers.file.filename=/routes.yaml --entrypoints.secure.address=:8443 >"$work/arguments"
setup server --yes </dev/null || fail "exit code"
has COMPOSE_FILE=compose.yaml:compose.proxy.yaml
shows "entryPoints: [secure]"
shows "url: http://homejam:8000"

name="Traefik is gone"
printf '%s\n' --providers.docker=true --entrypoints.secure.address=:8443 >"$work/arguments"
ACCESS=traefik setup server --yes </dev/null || fail "exit code"
rm "$work/arguments"
if setup server --yes </dev/null; then fail "replaces it without a question"; fi
shows "does not run"
ACCESS=host setup server --yes </dev/null || fail "exit code"
lacks TRAEFIK_
lacks TRUSTED_PROXIES

begin "wrong address" wrong
if ACCESS=host PUBLIC_URL=http://music.example.com setup server --yes </dev/null; then fail "accepts http"; fi
shows "no https address"

begin "example as .env" example
cp "$root/.env.example" .env
ACCESS=host PUBLIC_URL=music.example.com setup server --yes </dev/null || fail "exit code"
lacks change-me
has COMPOSE_FILE=compose.yaml
[[ $(grep -c ^PUBLIC_URL= .env) == 1 ]] || fail "PUBLIC_URL twice"

begin "everything on one computer, one login" all
ACCESS=local HOMEJAM_PORT=8056 ADMIN_USER=anna ADMIN_PASSWORD='a "b\ c1234' setup server --yes </dev/null || fail "exit code"
shows 'The account "anna" is the admin'
if [[ $(uname -s) == Linux ]]; then
  ADMIN_USER=anna ADMIN_PASSWORD=x LOCAL_OUTPUT=default LOCAL_NAME="Big stereo" SNAPSERVER=localhost setup bridge --yes </dev/null || fail "bridge"
  has BRIDGE_TOKEN=bb_new
  has "LOCAL_NAME='Big stereo'"
  has SERVER_URL=http://localhost:8056
  has COMPOSE_FILE=compose.yaml:compose.bridge.yaml:compose.bridge-sound.yaml
fi
grep -q "POST .*/api/auth/logout" "$work/requests" || fail "the login of the script stays"
if [[ $(uname -m) == x86_64 ]]; then
  # A given token needs no login.
  ANALYZER_TOKEN=bn_given DEVICE=cpu setup analyzer --yes </dev/null || true
  if ! grep -q "GB free" "$work/output"; then
    has ANALYZER_TOKEN=bn_given
    has ANALYZER_SERVER_URL=http://homejam:8000
  fi
fi

begin "from before setup.sh" old
printf 'PUBLIC_URL=https://music.example.com\nSESSION_SECRET=%s\nBRIDGE_TOKEN=bb_old\n' "$(printf 'a%.0s' {1..64})" >.env
setup status </dev/null || fail "exit code"
has COMPOSE_FILE=compose.yaml:compose.bridge.yaml

name="comments behind values"
printf 'COMPOSE_FILE=compose.yaml:compose.bridge.yaml   # by hand\nPUBLIC_URL=http://localhost:8000\nBRIDGE_TOKEN=bb_x\nSERVER_URL=http://localhost:8000\nSESSION_SECRET=%s\n' "$(printf 'a%.0s' {1..64})" >.env
ANALYZER_TOKEN=bn_given DEVICE=cpu setup analyzer --yes </dev/null || true
if ! grep -qE "GB free|this processor" "$work/output"; then has COMPOSE_FILE=compose.yaml:compose.bridge.yaml:compose.analyzer.yaml; fi

name="another installation of the same name"
if [[ -n $real ]]; then
  echo /home/anna/old >"$work/other"
  if setup start --yes </dev/null; then fail "replaces it"; fi
  shows /home/anna/old
  rm "$work/other"
fi

begin "questions in German" questions
# 1: this computer, folder, no more settings, link instead of an account, no speakers, no analyzer
printf '%s\n' 1 "" n n n n | HOMEJAM_PORT=8057 setup server --lang de || fail "exit code"
shows "Wie willst du Homejam erreichen?"
shows "Fertig"
has PUBLIC_URL=http://localhost:8057
if setup server </dev/null; then fail "goes on without an answer"; fi

echo "setup.sh: all tests passed"
