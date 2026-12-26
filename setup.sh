#!/usr/bin/env bash
# Sets up and manages Homejam: the server, the bridge for speakers, the analyzer for the search by sound, and the apps.
#
#   ./setup.sh                  menu
#   ./setup.sh help             all commands
#
# It works in a clone of the repository and as a single file, which then downloads the Compose files it needs. Everything it
# decides is in one .env next to them: COMPOSE_FILE names the parts that run on this computer, so every plain
# `docker compose` command works afterwards. Runs with the bash 3.2 of macOS.
# shellcheck disable=SC1111,SC2016  # German quotes; text for the shell in a container
set -euo pipefail

REPO=mr-shortman/homejam
REF=${HOMEJAM_REF:-main}
IMAGES=ghcr.io/$REPO
RELEASES=https://github.com/$REPO/releases
PACMAN_KEY=FDCF8880D79252300C90E5B1554D607D171A7447
# The user of the containers.
APP_ID=1000

# Settings without a question, only taken over from the environment.
UNASKED="TRAEFIK_NETWORK_PREFIX DOWNLOAD_PAUSE_S SEARCH_PAUSE_S IMPORT_SCAN_SECONDS LOG_LEVEL"
# Answers that can be given in the environment instead. Compose would prefer them to .env, so they are taken out of there.
KEYS="ACCESS PUBLIC_URL SESSION_SECRET COMPOSE_FILE PROXY_NETWORK TRUSTED_PROXIES TRAEFIK_HOST TRAEFIK_ENTRYPOINT TRAEFIK_CERTRESOLVER
HOMEJAM_DATA HOMEJAM_PORT HOMEJAM_VERSION HOMEJAM_ANDROID MAX_PARALLEL_DOWNLOADS MAX_PARALLEL_UPLOADS MIN_FREE_SPACE_MB SOUND_SEARCH
IMPORT_FOLDER IMPORT_USER IMPORT_USER_ID IMPORT_PRIVATE ADMIN_USER ADMIN_PASSWORD
SERVER_URL ANALYZER_SERVER_URL BRIDGE_NAME BRIDGE_TOKEN LOCAL_OUTPUT LOCAL_NAME SNAPSERVER SNAPSERVER_BUFFER LAN_IP HTTP_PORT
ANALYZER_NAME ANALYZER_TOKEN DEVICE THREADS DESCRIPTIONS BACKUP_FOLDER RESTIC_REPOSITORY $UNASKED"

YES=false BUILD=false GERMAN=false
DOCKER="" TMP="" APP_TOKEN="" API_URL="" API_BODY="" API_STATUS="" REPLY_VALUE=""
FOUND_ID="" FOUND_NAME="" FOUND_KIND="" FOUND_ON_HOST=false

# ---------------------------------------------------------------------------------------------------------------- text

# Every text in English and German.
t() { if $GERMAN; then printf '%s' "$2"; else printf '%s' "$1"; fi; }
say() { printf '%s\n' "$(t "$1" "$2")"; }
title() { printf '\n%s%s%s\n' "$BOLD" "$(t "$1" "$2")" "$PLAIN"; }
ok() { printf '%s✓%s %s\n' "$GREEN" "$PLAIN" "$(t "$1" "$2")"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$PLAIN" "$(t "$1" "$2")" >&2; }
die() { printf '%s✗%s %s\n' "$RED" "$PLAIN" "$(t "$1" "$2")" >&2; exit 1; }
show_command() { printf '    %s\n' "$*"; }

colors() {
  BOLD="" GREEN="" YELLOW="" RED="" PLAIN=""
  if [[ -t 1 && -z ${NO_COLOR:-} ]]; then
    BOLD=$'\033[1m' GREEN=$'\033[32m' YELLOW=$'\033[33m' RED=$'\033[31m' PLAIN=$'\033[0m'
  fi
}

# ----------------------------------------------------------------------------------------------------------- questions

take_answers() {
  local key
  for key in $KEYS; do
    if [[ -n ${!key+x} ]]; then
      printf -v "PRE_$key" '%s' "${!key}"
      unset "$key"
    fi
  done
}

given() { local name=PRE_$1; [[ -n ${!name+x} ]]; }

read_line() { IFS= read -r "$@" REPLY_VALUE <&3 || die "No answer. For a run without questions: --yes" "Keine Antwort. Für einen Lauf ohne Fragen: --yes"; }

# ask KEY english german default -> REPLY_VALUE. An answer from the environment is taken without asking.
ask() {
  local name=PRE_$1 default=${4:-}
  if given "$1"; then REPLY_VALUE=${!name}; return; fi
  REPLY_VALUE=$default
  if $YES; then return; fi
  printf '%s%s: ' "$(t "$2" "$3")" "${default:+ [$default]}"
  read_line
  REPLY_VALUE=${REPLY_VALUE:-$default}
}

ask_secret() {
  local name=PRE_$1
  if given "$1"; then REPLY_VALUE=${!name}; return; fi
  if $YES; then die "$1 is missing" "$1 fehlt"; fi
  printf '%s: ' "$(t "$2" "$3")"
  read_line -s
  printf '\n'
}

# confirm english german yes|no
confirm() {
  local default=${3:-no} hint
  if $YES; then [[ $default == yes ]]; return; fi
  if [[ $default == yes ]]; then hint=$(t "Y/n" "J/n"); else hint=$(t "y/N" "j/N"); fi
  while true; do
    printf '%s [%s] ' "$(t "$1" "$2")" "$hint"
    read_line
    case ${REPLY_VALUE:-$default} in
      [yYjJ] | yes | Yes | ja | Ja) return 0 ;;
      [nN] | no | No | nein | Nein) return 1 ;;
    esac
  done
}

# choose DEFAULT value english german [value english german]... -> REPLY_VALUE
choose() {
  local default=$1 number=0 selected="" values="" value
  shift
  while [[ $# -gt 0 ]]; do
    number=$((number + 1))
    values="$values $1"
    if [[ $1 == "$default" ]]; then selected=$number; fi
    printf '  %2d) %s\n' "$number" "$(t "$2" "$3")"
    shift 3
  done
  if $YES; then REPLY_VALUE=$default; return; fi
  while true; do
    printf '%s%s: ' "$(t "Choice" "Auswahl")" "${selected:+ [$selected]}"
    read_line
    number=0
    for value in $values; do
      number=$((number + 1))
      if [[ ${REPLY_VALUE:-$selected} == "$number" ]]; then REPLY_VALUE=$value; return; fi
    done
  done
}

# --------------------------------------------------------------------------------------------------------- .env

env_get() {
  local line value
  [[ -f .env ]] || return 0
  line=$(grep -E "^$1=" .env | tail -n 1) || return 0
  value=${line#*=}
  case $value in
    \'*\') value=${value#\'} value=${value%\'} ;;
    \"*\") value=${value#\"} value=${value%\"} ;;
    # As Compose reads it: a comment behind the value, and spaces at its end.
    *) value=${value%%[[:space:]]#*} value=${value%"${value##*[![:space:]]}"} ;;
  esac
  printf '%s' "$value"
}

# An empty value removes the line. Everything else in the file stays.
env_set() {
  local key=$1 value=$2 line="" new=.env.new
  case $value in *$'\n'* | *\'*) die "$key cannot contain a quote or a line break" "$key darf kein Anführungszeichen und keinen Umbruch enthalten" ;; esac
  if [[ -n $value ]]; then
    case $value in *[!A-Za-z0-9_./:@,=+-]*) line="$key='$value'" ;; *) line="$key=$value" ;; esac
  fi
  (umask 077; : >"$new")
  if [[ -f .env ]]; then
    # In the place of the old line, so that it stays below its comment.
    KEY=$key LINE=$line awk '
      BEGIN { key = ENVIRON["KEY"] "="; line = ENVIRON["LINE"] }
      index($0, key) == 1 { if (line != "" && !done) print line; done = 1; next }
      { print }
      END { if (line != "" && !done) print line }' .env >"$new"
  elif [[ -n $line ]]; then
    printf '%s\n' "$line" >"$new"
  fi
  mv "$new" .env
}

# The parts of COMPOSE_FILE. Own files in it stay.
has_part() { case ":$(env_get COMPOSE_FILE):" in *":$1:"*) return 0 ;; esac; return 1; }
add_part() {
  local parts
  has_part "$1" && return
  parts=$(env_get COMPOSE_FILE)
  # The others extend it, so it comes first.
  if [[ $1 == compose.yaml ]]; then parts=$1${parts:+:$parts}; else parts=${parts:+$parts:}$1; fi
  env_set COMPOSE_FILE "$parts"
}
drop_part() {
  local parts
  parts=:$(env_get COMPOSE_FILE):
  parts=${parts//:$1:/:}
  parts=${parts#:}
  env_set COMPOSE_FILE "${parts%:}"
}
has_server() { has_part compose.yaml; }
need_server() { has_server || die "The server does not run here. Set it up first: ./setup.sh server" "Der Server läuft nicht hier. Richte ihn zuerst ein: ./setup.sh server"; }

# ------------------------------------------------------------------------------------------------------ this computer

have() { command -v "$1" >/dev/null 2>&1; }
as_root() { if [[ $(id -u) == 0 ]]; then "$@"; else sudo "$@"; fi; }
is_linux() { [[ $(uname -s) == Linux ]]; }

install_package() {
  if have pacman; then as_root pacman -S --needed --noconfirm "$1"
  elif have apt-get; then as_root apt-get update -qq && as_root apt-get install -y "$1"
  elif have dnf; then as_root dnf install -y "$1"
  elif have zypper; then as_root zypper --non-interactive install "$1"
  elif have brew; then brew install "$1"
  else return 1; fi
}

install_docker() {
  is_linux || die "Install Docker Desktop first: https://docs.docker.com/get-started/get-docker/" "Installiere zuerst Docker Desktop: https://docs.docker.com/get-started/get-docker/"
  confirm "Docker is missing. Install it now?" "Docker fehlt. Jetzt installieren?" yes || die "Homejam needs Docker." "Homejam braucht Docker."
  if have pacman; then
    as_root pacman -S --needed --noconfirm docker docker-compose docker-buildx
  else
    # The script of Docker knows Debian, Ubuntu, Raspberry Pi OS, Fedora and others.
    curl -fsSL https://get.docker.com -o "$TMP/docker.sh"
    as_root sh "$TMP/docker.sh"
  fi
  as_root systemctl enable --now docker
}

need_docker() {
  local version major minor
  [[ -z $DOCKER ]] || return 0
  have docker || install_docker
  DOCKER=docker
  if ! docker info >/dev/null 2>&1; then
    DOCKER="sudo docker"
    if [[ $(id -u) == 0 ]] || ! have sudo || ! $DOCKER info >/dev/null 2>&1; then
      die "Docker does not answer. Start it, for example: sudo systemctl start docker" "Docker antwortet nicht. Starte es, zum Beispiel: sudo systemctl start docker"
    fi
  fi
  version=$($DOCKER compose version --short 2>/dev/null) || die "Docker Compose is missing: https://docs.docker.com/compose/install/" "Docker Compose fehlt: https://docs.docker.com/compose/install/"
  version=${version#v} major=${version%%.*} minor=${version#*.} minor=${minor%%.*}
  # `!reset` in the overlays.
  if ((major < 2 || (major == 2 && minor < 24))); then
    die "Docker Compose $version is too old, 2.24 or newer is needed." "Docker Compose $version ist zu alt, nötig ist 2.24 oder neuer."
  fi
}

dc() { $DOCKER compose "$@"; }
running() { [[ -n $(dc ps --status running --quiet "$1" 2>/dev/null) ]]; }

port_busy() {
  if have ss; then [[ -n $(ss -Hltn "sport = :$1" 2>/dev/null) ]]
  else (: <"/dev/tcp/127.0.0.1/$1") 2>/dev/null; fi
}

free_mb() {
  local folder=$1
  while [[ ! -d $folder ]]; do folder=$(dirname "$folder"); done
  df -Pm "$folder" | awk 'NR == 2 { print $4 }'
}

qr() { if have qrencode; then qrencode -t ANSIUTF8 "$1"; fi; }

# The folder with the Compose files: this clone, an installation from before, or a new one.
fetch_files() {
  local from
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$TMP/homejam.tar.gz" ||
    die "The files of Homejam ($REF) cannot be downloaded from GitHub." "Die Dateien von Homejam ($REF) lassen sich nicht von GitHub laden."
  mkdir -p "$TMP/files"
  tar -xzf "$TMP/homejam.tar.gz" -C "$TMP/files"
  from=$(echo "$TMP"/files/*)
  [[ -f $from/setup.sh ]] || die "$REF has no setup.sh" "$REF hat kein setup.sh"
  mkdir -p docker scripts
  cp "$from"/compose*.yaml "$from/.env.example" "$from/README.md" .
  cp -R "$from/docker/." docker/
  cp "$from/scripts/backup.sh" scripts/
  # A new file and a rename: bash is still reading the old one.
  cp "$from/setup.sh" setup.sh.new
  mv setup.sh.new setup.sh
  chmod +x setup.sh scripts/backup.sh
}

find_folder() {
  local here="" folder
  if [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} ]]; then here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); fi
  if [[ -n $here && -f $here/compose.yaml ]]; then cd "$here"; return; fi
  folder=${HOMEJAM_DIR:-}
  if [[ -z $folder ]]; then
    ask HOMEJAM_DIR "Folder for Homejam" "Ordner für Homejam" "$HOME/homejam"
    folder=${REPLY_VALUE/#\~/$HOME}
  fi
  mkdir -p "$folder"
  cd "$folder"
  if [[ ! -f compose.yaml ]]; then
    fetch_files
    ok "The files are in $PWD" "Die Dateien liegen in $PWD"
  fi
}

# An installation from before setup.sh: its .env does not name the parts.
adopt_env() {
  local secret
  if [[ ! -f .env || -n $(env_get COMPOSE_FILE) ]]; then return; fi
  secret=$(env_get SESSION_SECRET)
  if ((${#secret} >= 32)); then add_part compose.yaml; fi
  if [[ -n $(env_get BRIDGE_TOKEN) ]]; then add_part compose.bridge.yaml; fi
  if [[ -n $(env_get ANALYZER_TOKEN) ]]; then add_part compose.analyzer.yaml; fi
}

in_clone() { [[ -f docker/Dockerfile && -d backend && -d frontend ]]; }

# --------------------------------------------------------------------------------------------------- images and start

image() { local version; version=$(env_get HOMEJAM_VERSION); printf '%s:%s' "$IMAGES" "${version:-latest}"; }

# get_images [missing|always]
get_images() {
  if given HOMEJAM_VERSION; then env_set HOMEJAM_VERSION "$PRE_HOMEJAM_VERSION"; fi
  if $BUILD; then env_set HOMEJAM_VERSION local; fi
  if [[ $(env_get HOMEJAM_VERSION) == local ]]; then
    in_clone || die "Images can only be built in a clone of the repository." "Images lassen sich nur in einem Klon des Repositorys bauen."
    say "Building the images, this takes some minutes …" "Baue die Images, das dauert einige Minuten …"
    dc build
    return
  fi
  say "Loading the images …" "Lade die Images …"
  if dc pull --policy "$1"; then return; fi
  if in_clone && confirm "The finished images cannot be loaded. Build them here?" "Die fertigen Images lassen sich nicht laden. Hier bauen?" yes; then
    BUILD=true
    get_images "$1"
    return
  fi
  die "The images cannot be loaded. In a clone of the repository they can be built: ./setup.sh --build" "Die Images lassen sich nicht laden. In einem Klon des Repositorys kannst du sie bauen: ./setup.sh --build"
}

# Containers from before that were started with `-f`: the clean-up of `up` would remove them otherwise.
adopt_running() {
  local part
  for part in bridge analyzer; do
    if ! has_part "compose.$part.yaml" && [[ -n $($DOCKER ps -q -f "label=com.docker.compose.project.working_dir=$PWD" -f "label=com.docker.compose.service=$part") ]]; then
      add_part "compose.$part.yaml"
    fi
  done
}

data_folder() { local folder; folder=$(env_get HOMEJAM_DATA); printf '%s' "${folder:-./data}"; }
absolute() { case $1 in /*) printf '%s' "$1" ;; *) printf '%s/%s' "$PWD" "${1#./}" ;; esac; }

# A helper in the image, with the data folder at /data. In a container it needs no sudo and knows the ids of rootless Docker.
in_data() {
  local user=$1
  shift
  $DOCKER run --rm -i --network none --user "$user" --entrypoint sh -v "$(absolute "$(data_folder)"):/data" "$(image)" -c "$@"
}

make_folder() {
  if [[ -d $1 ]]; then return; fi
  if mkdir -p "$1" 2>/dev/null; then chmod 700 "$1"; else as_root mkdir -p "$1"; fi
}

prepare_data() {
  local folder
  folder=$(absolute "$(data_folder)")
  make_folder "$folder"
  if in_data "$APP_ID:$APP_ID" 'test -w /data && { [ ! -e /data/homejam.db ] || [ -w /data/homejam.db ]; }' </dev/null; then return; fi
  if in_data 0:0 '[ -n "$(ls -A /data)" ]' </dev/null; then
    confirm "$folder belongs to somebody else. Hand it and everything in it over to the server (user $APP_ID)?" "$folder gehört jemand anderem. Den Ordner mit allem Inhalt dem Server (Benutzer $APP_ID) übergeben?" yes ||
      die "The server cannot write to $folder." "Der Server kann nicht in $folder schreiben."
  fi
  in_data 0:0 "chown -R $APP_ID:$APP_ID /data && chmod 700 /data" </dev/null || true
  in_data "$APP_ID:$APP_ID" 'test -w /data' </dev/null ||
    die "The server still cannot write to $folder. With SELinux: sudo chcon -Rt container_file_t $folder" "Der Server kann immer noch nicht in $folder schreiben. Mit SELinux: sudo chcon -Rt container_file_t $folder"
}

# Compose names a project after its folder. A second folder of the same name would replace the containers of the first.
check_name() {
  local name others
  name=$(dc config 2>/dev/null | sed -n 's/^name: //p')
  [[ -n $name ]] || return 0
  others=$($DOCKER ps -a -f "label=com.docker.compose.project=$name" --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u | grep -vxF -- "$PWD") || return 0
  warn "There are containers of another installation with the name \"$name\": $others" "Es gibt Container einer anderen Installation mit dem Namen „$name“: $others"
  say "Give this folder another name to keep both." "Gib diesem Ordner einen anderen Namen, um beide zu behalten."
  confirm "Replace them (right if you moved the folder)?" "Sie ersetzen (richtig, wenn du den Ordner verschoben hast)?" no || exit 1
}

start() {
  dc config --quiet || die "The settings in $PWD/.env do not fit together." "Die Einstellungen in $PWD/.env passen nicht zusammen."
  check_name
  if has_server; then prepare_data; fi
  dc up -d --remove-orphans || die "Docker could not start everything, see above. Change the settings with: ./setup.sh server" "Docker konnte nicht alles starten, siehe oben. Einstellungen änderst du mit: ./setup.sh server"
}

wait_for_server() {
  local try
  for ((try = 0; try < 90; try++)); do
    if dc exec -T homejam python -c "import urllib.request as r; r.urlopen('http://127.0.0.1:8000/api/health', timeout=3)" >/dev/null 2>&1; then
      ok "The server runs" "Der Server läuft"
      return
    fi
    # It names the wrong setting and tries again and again; waiting does not help.
    if [[ $(dc logs --tail 3 homejam 2>/dev/null) == *"Homejam cannot start"* ]]; then break; fi
    sleep 1
  done
  dc logs --tail 5 --no-log-prefix homejam >&2 || true
  die "The server does not start. Its last lines are above, more with: ./setup.sh logs homejam" "Der Server startet nicht. Seine letzten Zeilen stehen oben, mehr mit: ./setup.sh logs homejam"
}

# A part that connects to the server: it has to stay up for some seconds.
wait_for_part() {
  local try
  for ((try = 0; try < 6; try++)); do
    sleep 1
    if ! running "$1"; then
      dc logs --tail 5 --no-log-prefix "$1" >&2 || true
      die "\"$1\" does not start. Its last lines are above." "„$1“ startet nicht. Die letzten Zeilen stehen oben."
    fi
  done
}

# -------------------------------------------------------------------------------------------------- API of the server

json_string() {
  local text=$1
  text=${text//\\/\\\\}
  text=${text//\"/\\\"}
  text=${text//$'\t'/\\t}
  printf '"%s"' "$text"
}
json_get() { printf '%s' "$API_BODY" | sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" | sed -n 1p; }
# What the server says about the last call. Its messages are English, the codes of a login and of names have a translation.
api_error() {
  local message german=""
  message=$(json_get message)
  case $(json_get code) in
    invalid_credentials) german="Benutzername oder Passwort ist falsch" ;;
    invalid_username) german="Der Benutzername braucht 3 bis 32 Zeichen: Buchstaben, Ziffern, Punkt, _ oder -" ;;
    password_too_short) german="Das Passwort braucht mindestens 10 Zeichen" ;;
    rate_limited) german="Zu viele Versuche. Warte eine Minute" ;;
    forbidden) german="Das darf nur der Admin" ;;
  esac
  message=${message:-HTTP $API_STATUS}
  t "$message" "${german:-$message}"
}

# api METHOD PATH [json] -> API_BODY, API_STATUS; fails unless the answer is 2xx. Passwords and tokens go through files that
# only this user can read, never through the arguments of a program.
api() {
  : >"$TMP/answer"
  printf '%s' "${3:-}" >"$TMP/body"
  API_STATUS=$(curl -sS -m 20 -o "$TMP/answer" -w '%{http_code}' -X "$1" -K "$TMP/connection" -H @"$TMP/headers" \
    -H 'Content-Type: application/json' --data-binary @"$TMP/body" "$API_URL$2" 2>"$TMP/curl-error") || API_STATUS=000
  API_BODY=$(cat "$TMP/answer")
  : >"$TMP/body"
  [[ $API_STATUS == 2* ]]
}

use_token() { printf 'Origin: %s\nAuthorization: Bearer %s\n' "$SERVER" "$1" >"$TMP/headers"; }

# connect_api SERVER_URL
connect_api() {
  local host port try tries=1
  SERVER=$1
  [[ -z $API_URL ]] || return 0
  host=${SERVER#*://}
  printf 'Origin: %s\n' "$SERVER" >"$TMP/headers"
  if has_server && [[ $SERVER == "$(env_get PUBLIC_URL)" ]]; then
    port=$(env_get HOMEJAM_PORT)
    # Straight to the port of the app, as its proxy does: works before the domain and its certificate do.
    API_URL=http://127.0.0.1:${port:-8000}
    printf 'header = "Host: %s"\nheader = "X-Forwarded-Proto: %s"\n' "$host" "${SERVER%%:*}" >"$TMP/connection"
    if api GET /api/auth/status; then return; fi
    # Behind Traefik the app has no port. The certificate of the bundled one takes a moment.
    API_URL=$SERVER
    printf 'connect-to = "::127.0.0.1:"\n' >"$TMP/connection"
    if has_part compose.traefik.yaml || has_part compose.traefik-labels.yaml; then
      if has_part compose.traefik.yaml; then tries=20; fi
      for ((try = 0; try < tries; try++)); do
        if api GET /api/auth/status; then return; fi
        sleep 2
      done
    fi
  fi
  API_URL=$SERVER
  : >"$TMP/connection"
  if api GET /api/auth/status && [[ $API_BODY == *setup_required* ]]; then return; fi
  API_URL=""
  return 1
}

# log_in SERVER_URL
log_in() {
  local user try
  [[ -z $APP_TOKEN ]] || return 0
  connect_api "$1" || { warn "$1 does not answer: $(sed -n 1p "$TMP/curl-error") $(api_error)" "$1 antwortet nicht: $(sed -n 1p "$TMP/curl-error") $(api_error)"; return 1; }
  for try in 1 2 3; do
    ask ADMIN_USER "Username in Homejam" "Benutzername in Homejam" "$(default_user)"
    user=$REPLY_VALUE
    ask_secret ADMIN_PASSWORD "Password" "Passwort"
    if api POST /api/auth/app-login "{\"username\":$(json_string "$user"),\"password\":$(json_string "$REPLY_VALUE"),\"device_name\":\"setup.sh\"}"; then
      APP_TOKEN=$(json_get token)
      PRE_ADMIN_USER=$user
      use_token "$APP_TOKEN"
      return
    fi
    warn "$(api_error)" "$(api_error)"
    if given ADMIN_PASSWORD; then break; fi
  done
  return 1
}

# shellcheck disable=SC2329  # called by the trap
finish() {
  local result=$?
  if [[ -n $APP_TOKEN ]]; then api POST /api/auth/logout || true; fi
  if [[ -n $TMP ]]; then rm -rf "$TMP"; fi
  exit "$result"
}

default_user() {
  local name=${PRE_ADMIN_USER:-$(id -un)}
  name=$(printf '%s' "$name" | tr -cd 'A-Za-z0-9_.-')
  if [[ ${#name} -lt 3 || $name == root ]]; then name="admin"; fi
  printf '%s' "$name"
}

setup_code() { dc logs --no-log-prefix homejam 2>/dev/null | sed -n 's/.*Setup code for the first one: \([0-9a-f]*\).*/\1/p' | tail -n 1; }

show_setup_link() {
  local link
  link=$(env_get PUBLIC_URL)/setup#$(setup_code)
  say "Create the first account, which is the admin, with this link:" "Lege das erste Konto, den Admin, mit diesem Link an:"
  printf '\n    %s%s%s\n\n' "$BOLD" "$link" "$PLAIN"
}

create_admin() {
  local user password
  connect_api "$(env_get PUBLIC_URL)" || { show_setup_link; return; }
  if [[ $API_BODY != *'"setup_required":true'* ]]; then return; fi
  title "First account" "Erstes Konto"
  if ! given ADMIN_PASSWORD && { $YES || ! confirm "Create the admin account here? Otherwise you get a link for the browser." "Das Admin-Konto gleich hier anlegen? Sonst bekommst du einen Link für den Browser." yes; }; then
    show_setup_link
    return
  fi
  while true; do
    ask ADMIN_USER "Username" "Benutzername" "$(default_user)"
    user=$REPLY_VALUE
    ask_secret ADMIN_PASSWORD "Password (at least 10 characters)" "Passwort (mindestens 10 Zeichen)"
    password=$REPLY_VALUE
    if ! given ADMIN_PASSWORD; then
      ask_secret PASSWORD_AGAIN "Password again" "Passwort noch einmal"
      if [[ $REPLY_VALUE != "$password" ]]; then warn "That was not the same." "Das war nicht dasselbe."; continue; fi
    fi
    if api POST /api/auth/setup "{\"username\":$(json_string "$user"),\"password\":$(json_string "$password"),\"code\":\"$(setup_code)\"}"; then break; fi
    warn "$(api_error)" "$(api_error)"
    if given ADMIN_PASSWORD || [[ $API_STATUS == 409 || $API_STATUS == 429 ]]; then show_setup_link; return; fi
  done
  ok "The account \"$user\" is the admin" "Das Konto „$user“ ist der Admin"
  PRE_ADMIN_USER=$user
  # What follows (bridge, analyzer, invites) needs no second login.
  if api POST /api/auth/app-login "{\"username\":$(json_string "$user"),\"password\":$(json_string "$password"),\"device_name\":\"setup.sh\"}"; then
    APP_TOKEN=$(json_get token)
    use_token "$APP_TOKEN"
  fi
}

# --------------------------------------------------------------------------------------------------------------- server

take_unasked() {
  local key name
  for key in $UNASKED; do
    name=PRE_$key
    if given "$key"; then env_set "$key" "${!name}"; fi
  done
}

access_now() {
  if has_part compose.caddy.yaml; then echo caddy
  elif has_part compose.traefik.yaml || has_part compose.traefik-labels.yaml; then echo traefik
  elif has_part compose.proxy.yaml; then echo proxy
  else
    case $(env_get PUBLIC_URL) in
      http://*) echo "local" ;;
      *.ts.net) echo tailscale ;;
      https://*) echo host ;;
    esac
  fi
}

# Checks and completes an https address: music.example.com -> https://music.example.com
https_address() {
  local url
  url=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
  url=${url%/}
  case $url in *://*) ;; *) url=https://$url ;; esac
  [[ $url =~ ^https://[a-z0-9.-]+\.[a-z0-9-]+(:[0-9]+)?$ ]] || return 1
  printf '%s' "$url"
}

ask_address() {
  local now
  now=$(env_get PUBLIC_URL)
  case $now in https://*) ;; *) now="" ;; esac
  while true; do
    ask PUBLIC_URL "Address, for example music.example.com" "Adresse, zum Beispiel music.example.com" "$now"
    if PUBLIC=$(https_address "$REPLY_VALUE"); then break; fi
    if $YES || given PUBLIC_URL; then die "PUBLIC_URL is no https address: $REPLY_VALUE" "PUBLIC_URL ist keine https-Adresse: $REPLY_VALUE"; fi
    warn "That is no address of the form music.example.com." "Das ist keine Adresse der Form music.example.com."
  done
}

check_dns() {
  local host=${PUBLIC#https://}
  host=${host%%:*}
  if have getent && ! getent ahosts "$host" >/dev/null; then
    warn "$host does not lead anywhere yet. Create a DNS record (A, and AAAA with IPv6) with the public address of this server; until then there is no certificate." "$host führt noch nirgendwohin. Lege einen DNS-Eintrag (A, mit IPv6 auch AAAA) mit der öffentlichen Adresse dieses Servers an; bis dahin gibt es kein Zertifikat."
  fi
}

# For the bundled proxies. Changes `access` of cmd_server when the program on the ports is a proxy to go through instead.
check_ports() {
  local port name default
  if ! running "$access"; then
    for port in 80 443; do
      if port_busy "$port"; then
        name=$($DOCKER ps --filter "publish=$port" --format '{{.Names}}' 2>/dev/null | sed -n 1p)
        if [[ -n $name || $FOUND_KIND == traefik ]]; then
          name=${name:-$FOUND_NAME} default=no
          warn "Port $port is in use by the container \"$name\"." "Port $port ist vom Container „$name“ belegt."
          if [[ -n $FOUND_KIND ]] && ! $YES; then default=yes; fi
          if confirm "Is that your own proxy, and should Homejam go through it?" "Ist das dein eigener Proxy, und soll Homejam über ihn laufen?" $default; then
            if [[ $FOUND_KIND == traefik ]]; then access=own-traefik; else access=proxy; fi
            return
          fi
        else
          warn "Port $port is in use by another program." "Port $port ist von einem anderen Programm belegt."
          if [[ $port == 443 ]] && have tailscale && [[ $(tailscale serve status 2>/dev/null) == *"proxy http"* ]]; then
            say "It may be Tailscale. This switches its address off:" "Vielleicht ist es Tailscale. Das schaltet dessen Adresse ab:"
            show_command "sudo tailscale serve --https=443 off"
          elif confirm "Is that your own proxy without Docker, and should Homejam go through it?" "Ist das dein eigener Proxy ohne Docker, und soll Homejam über ihn laufen?" no; then
            access=host
            return
          fi
        fi
        confirm "Go on anyway?" "Trotzdem weiter?" no || exit 1
      fi
    done
  fi
  say "The ports 80 and 443 have to reach this computer from the internet: open them in the router and the firewall." "Die Ports 80 und 443 müssen diesen Rechner aus dem Internet erreichen: Gib sie in Router und Firewall frei."
}

# --------------------------------------------------------------------------------------------- a proxy that runs already

# The container of somebody else on the ports 80 and 443, Traefik before others: FOUND_ID, FOUND_NAME, FOUND_KIND.
# In the network of the host no port tells, there only Traefik is recognized.
find_proxy() {
  local id about name folder mode kind
  FOUND_ID="" FOUND_NAME="" FOUND_KIND="" FOUND_ON_HOST=false
  for id in $(for about in publish=443 publish=80 network=host; do $DOCKER ps -q --filter "$about" 2>/dev/null || true; done | awk '!seen[$0]++'); do
    about=$($DOCKER inspect "$id" --format '{{.Name}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{.HostConfig.NetworkMode}}|{{.Config.Image}} {{index .Config.Labels "org.opencontainers.image.title"}}' 2>/dev/null) || continue
    IFS='|' read -r name folder mode about <<<"$about"
    if [[ $folder == "$PWD" ]]; then continue; fi
    case $(printf '%s' "$about" | tr '[:upper:]' '[:lower:]') in
      *traefik*) kind=traefik ;;
      *caddy*) kind=caddy ;;
      *nginx*) kind=nginx ;;
      *) kind="" ;;
    esac
    if [[ $kind == traefik || (-z $FOUND_ID && $mode != host) ]]; then
      FOUND_ID=$id FOUND_NAME=${name#/} FOUND_KIND=$kind
      if [[ $mode == host ]]; then FOUND_ON_HOST=true; fi
      if [[ $kind == traefik ]]; then return; fi
    fi
  done
}

# Its networks that Homejam can share, the one with the most containers first: that is the one for the proxied apps.
found_networks() {
  local network about
  [[ -n $FOUND_ID ]] || return 0
  for network in $($DOCKER inspect "$FOUND_ID" --format '{{range $name, $network := .NetworkSettings.Networks}}{{$name}} {{end}}' 2>/dev/null); do
    # Docker's default network knows no names, and without a way out there are no downloads.
    case $network in bridge | host | none | ingress) continue ;; esac
    about=$($DOCKER network inspect "$network" --format '{{.Internal}} {{len .Containers}}' 2>/dev/null) || continue
    if [[ $about != true* ]]; then printf '%s %s\n' "${about#* }" "$network"; fi
  done | sort -rn | cut -d ' ' -f 2
}

# found_address NETWORK: its fixed address there. Without one the whole network, because the address changes with a restart.
found_address() {
  local address=""
  [[ -n $FOUND_ID ]] || return 0
  address=$($DOCKER inspect "$FOUND_ID" --format "{{with index .NetworkSettings.Networks \"$1\"}}{{with .IPAMConfig}}{{.IPv4Address}}{{end}}{{end}}" 2>/dev/null) || true
  case $address in
    [0-9]*) ;;
    *) address=$($DOCKER network inspect "$1" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null) || true ;;
  esac
  address=${address%"${address##*[![:space:]]}"}
  printf '%s' "${address// /,}"
}

# Arguments, environment and file of the Traefik found, one setting per line: entryPoints.websecure.address=:443
traefik_settings() {
  local file
  $DOCKER inspect "$FOUND_ID" --format '{{range .Args}}{{println .}}{{end}}{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | awk '
    /^--?[A-Za-z]/ { sub(/^--?/, ""); print }
    /^TRAEFIK_/ { key = $0; sub(/=.*/, "", key); value = substr($0, length(key) + 1); gsub(/_/, ".", key); print tolower(substr(key, 9)) value }' >"$TMP/traefik"
  file=$(awk -F= 'tolower($1) == "configfile" { print $2; exit }' "$TMP/traefik")
  for file in ${file:-/etc/traefik/traefik.yml /etc/traefik/traefik.yaml /etc/traefik/traefik.toml}; do
    # YAML by its indentation, or TOML by its sections.
    { $DOCKER cp -L "$FOUND_ID:$file" - 2>/dev/null | tar -xOf - 2>/dev/null || true; } | awk '
      function clean(text) { sub(/[ \t]+#.*$/, "", text); gsub(/^[ \t]+|[ \t\r]+$/, "", text); gsub(/^["\047]|["\047]$/, "", text); return text }
      /^[ \t\r]*(#|$)/ || /^---/ { next }
      /^[ \t]*\[/ { toml = 1; gsub(/[][ \t\r"]/, ""); section = $0 "."; print $0 "="; next }
      toml || /^[A-Za-z.]+[ \t]*=/ { toml = 1; at = index($0, "="); if (at) print section clean(substr($0, 1, at - 1)) "=" clean(substr($0, at + 1)); next }
      /^[ \t]*-/ { next }
      {
        at = index($0, ":"); if (!at) next
        match($0, /^ */); indent = RLENGTH
        while (depth && indents[depth] >= indent) depth--
        key = clean(substr($0, 1, at - 1))
        path = (depth ? paths[depth] "." : "") key
        print path "=" clean(substr($0, at + 1))
        depth++; indents[depth] = indent; paths[depth] = path
      }' >>"$TMP/traefik"
  done
}

# Whether it takes its routes from the labels of containers. In a swarm it reads those of services.
traefik_reads_labels() {
  awk '
    { key = $0; sub(/=.*/, "", key); value = tolower(substr($0, length(key) + 2)); key = tolower(key) }
    key ~ /^providers\.docker(\.|$)/ && !(key == "providers.docker" && value == "false") { found = 1 }
    key == "providers.docker.swarmmode" && value != "false" { swarm = 1 }
    END { exit !(found && !swarm) }' "$TMP/traefik"
}

# The entry point behind the HTTPS port of the address.
traefik_entrypoint() {
  local port=443
  if [[ $PUBLIC =~ :([0-9]+)$ ]]; then port=${BASH_REMATCH[1]}; fi
  if ! $FOUND_ON_HOST; then port=$($DOCKER port "$FOUND_ID" 2>/dev/null | sed -n "s#^\([0-9]*\)/tcp -> .*:$port\$#\1#p" | sed -n 1p); fi
  PORT=$port awk '
    { key = $0; sub(/=.*/, "", key); value = substr($0, length(key) + 2); sub(/\/tcp$/, "", value) }
    tolower(key) ~ /^entrypoints\.[^.]+\.address$/ && value ~ (":" ENVIRON["PORT"] "$") { split(key, parts, "."); print parts[2]; exit }' "$TMP/traefik"
}

# Who gets its certificates: what most of the other containers use, or the first one in its configuration.
traefik_resolver() {
  local name="" ids
  ids=$($DOCKER ps -q 2>/dev/null) || true
  if [[ -n $ids ]]; then
    # shellcheck disable=SC2086  # several ids
    name=$($DOCKER inspect $ids --format '{{range $key, $value := .Config.Labels}}{{println $key $value}}{{end}}' 2>/dev/null |
      awk 'tolower($1) ~ /^traefik\.http\.routers\..*\.tls\.certresolver$/ && $2 != "" { print $2 }' | sort | uniq -c | sort -rn | awk 'NR == 1 { print $2 }') || true
  fi
  if [[ -z $name ]]; then
    name=$(awk '
      { key = $0; sub(/=.*/, "", key); split(key, parts, ".") }
      tolower(key) ~ /^certificatesresolvers\.[^.]+/ { print parts[2]; exit }' "$TMP/traefik")
  fi
  printf '%s' "$name"
}

# Homejam behind the Traefik found. Changes `access` of cmd_server when that one does not read labels.
ask_traefik() {
  local networks="" network="" address="" entrypoint resolver wanted
  traefik_settings
  if ! $FOUND_ON_HOST; then
    networks=$(found_networks)
    if [[ -z $networks ]]; then
      warn "Traefik (\"$FOUND_NAME\") is in no network that Homejam could share." "Traefik („$FOUND_NAME“) ist in keinem Netzwerk, das Homejam mitbenutzen kann."
      if ! confirm "Create the network \"homejam-proxy\" and connect Traefik to it?" "Das Netzwerk „homejam-proxy“ anlegen und Traefik damit verbinden?" no; then
        say "By hand, then start again:" "Von Hand, danach neu starten:"
        show_command "docker network create homejam-proxy"
        show_command "docker network connect homejam-proxy $FOUND_NAME"
        exit 1
      fi
      $DOCKER network inspect homejam-proxy >/dev/null 2>&1 || $DOCKER network create homejam-proxy >/dev/null
      $DOCKER network connect homejam-proxy "$FOUND_NAME"
      warn "Add the network to the settings of Traefik as well, or it is gone when its container is created again." "Trage das Netzwerk auch in den Einstellungen von Traefik ein, sonst ist es weg, wenn dessen Container neu angelegt wird."
      networks=homejam-proxy
    fi
    network=$(printf '%s\n' "$networks" | sed -n 1p)
    # The own choice from last time counts more than the one in Traefik, and that more than the number of containers.
    for wanted in "$(awk -F= 'tolower($1) == "providers.docker.network" { print $2; exit }' "$TMP/traefik")" "$(env_get PROXY_NETWORK)"; do
      if [[ -n $wanted ]] && printf '%s\n' "$networks" | grep -qxF -- "$wanted"; then network=$wanted; fi
    done
    if given PROXY_NETWORK; then network=$PRE_PROXY_NETWORK; fi
  fi
  entrypoint=$(traefik_entrypoint)
  resolver=$(traefik_resolver)
  if has_part compose.traefik-labels.yaml; then
    wanted=$(env_get TRAEFIK_ENTRYPOINT) entrypoint=${wanted:-$entrypoint} resolver=$(env_get TRAEFIK_CERTRESOLVER)
  fi
  if given TRAEFIK_ENTRYPOINT; then entrypoint=$PRE_TRAEFIK_ENTRYPOINT; fi
  if given TRAEFIK_CERTRESOLVER; then resolver=$PRE_TRAEFIK_CERTRESOLVER; fi

  ok "Traefik found: \"$FOUND_NAME\"" "Traefik gefunden: „$FOUND_NAME“"
  if [[ -n $network ]]; then printf '    %s %s\n' "$(t "Network:" "Netzwerk:")" "$network"; fi
  printf '    %s %s\n' "$(t "Entry point:" "Entrypoint:")" "${entrypoint:-?}"
  printf '    %s %s\n' "$(t "Certificate resolver:" "Certificate Resolver:")" "${resolver:-$(t "none, Traefik has the certificate" "keiner, Traefik hat das Zertifikat")}"
  if [[ -z $entrypoint ]] || ! confirm "Is that right?" "Stimmt das?" yes; then
    if [[ $networks == *$'\n'* ]]; then
      while true; do
        ask PROXY_NETWORK "Network ($(printf '%s' "$networks" | tr '\n' ' '))" "Netzwerk ($(printf '%s' "$networks" | tr '\n' ' '))" "$network"
        network=$REPLY_VALUE
        if $YES || given PROXY_NETWORK || printf '%s\n' "$networks" | grep -qxF -- "$network"; then break; fi
        warn "Traefik is not in this network." "In diesem Netzwerk ist Traefik nicht."
      done
    fi
    ask TRAEFIK_ENTRYPOINT "Entry point for HTTPS" "Entrypoint für HTTPS" "${entrypoint:-websecure}"
    entrypoint=$REPLY_VALUE
    ask TRAEFIK_CERTRESOLVER "Certificate resolver, - for none" "Certificate Resolver, - für keinen" "${resolver:--}"
    resolver=${REPLY_VALUE#-}
  fi

  if [[ -n $network ]]; then
    $DOCKER network inspect "$network" >/dev/null 2>&1 || die "There is no Docker network \"$network\"" "Es gibt kein Docker-Netzwerk „$network“"
    address=$(found_address "$network")
    [[ -n $address ]] || given TRUSTED_PROXIES || die "TRUSTED_PROXIES is missing" "TRUSTED_PROXIES fehlt"
  fi
  if given TRUSTED_PROXIES; then address=$PRE_TRUSTED_PROXIES; fi
  env_set PROXY_NETWORK "$network"
  env_set TRUSTED_PROXIES "$address"
  env_set TRAEFIK_ENTRYPOINT "$entrypoint"
  env_set TRAEFIK_CERTRESOLVER "$resolver"
  if ! traefik_reads_labels; then
    if $FOUND_ON_HOST; then access=host; else access=proxy; fi
  fi
}

# For a Traefik that takes its routes from a file: show_route TARGET
show_route() {
  local host=${PUBLIC#https://} resolver
  resolver=$(env_get TRAEFIK_CERTRESOLVER)
  say "This Traefik does not read the labels of containers. Add this to its dynamic configuration:" "Dieser Traefik liest keine Labels von Containern. Trage das in seine dynamische Konfiguration ein:"
  cat <<EOF

http:
  routers:
    homejam:
      rule: Host(\`${host%%:*}\`)
      entryPoints: [$(env_get TRAEFIK_ENTRYPOINT)]
      service: homejam
      tls: {${resolver:+certResolver: $resolver}}
  services:
    homejam:
      loadBalancer:
        servers:
          - url: $1

EOF
}

# Whether the way through the Traefik found works. The first certificate takes a moment.
check_traefik() {
  local try
  say "Waiting for Traefik …" "Warte auf Traefik …"
  for ((try = 0; try < 20; try++)); do
    if curl -fsS -m 10 -o /dev/null --connect-to "::127.0.0.1:" -X GET "$PUBLIC/api/auth/status" 2>"$TMP/curl-error"; then
      ok "Traefik leads to Homejam" "Traefik führt zu Homejam"
      return
    fi
    sleep 2
  done
  warn "Homejam does not answer through Traefik yet: $(cat "$TMP/curl-error")" "Homejam antwortet noch nicht über Traefik: $(cat "$TMP/curl-error")"
  say "404 means a wrong entry point or a filter in Traefik, a certificate error a wrong resolver or DNS. What Traefik says:" "404 heißt falscher Entrypoint oder ein Filter in Traefik, ein Zertifikatsfehler falscher Resolver oder DNS. Was Traefik dazu sagt:"
  show_command "docker logs --tail 50 $FOUND_NAME"
}

tailscale_address() {
  local name
  if ! have tailscale; then
    confirm "Tailscale is missing. Install it now?" "Tailscale fehlt. Jetzt installieren?" yes || die "Install Tailscale first: https://tailscale.com/download" "Installiere zuerst Tailscale: https://tailscale.com/download"
    if have pacman; then
      install_package tailscale
    else
      curl -fsSL https://tailscale.com/install.sh -o "$TMP/tailscale.sh"
      sh "$TMP/tailscale.sh"
    fi
    if have systemctl; then as_root systemctl enable --now tailscaled; fi
  fi
  if ! tailscale status >/dev/null 2>&1; then as_root tailscale up; fi
  # The own computer comes before the others.
  name=$(tailscale status --json | sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | sed -n 1p)
  [[ $name == *.ts.net ]] || die "Tailscale has no name for this computer. Switch on MagicDNS and HTTPS certificates: https://login.tailscale.com/admin/dns" "Tailscale hat keinen Namen für diesen Rechner. Schalte MagicDNS und HTTPS-Zertifikate ein: https://login.tailscale.com/admin/dns"
  PUBLIC=https://$name
}

tailscale_serve() {
  local port=$1 now
  now=$(tailscale serve status 2>/dev/null || true)
  if [[ $now == *"127.0.0.1:$port"* || $now == *"localhost:$port"* ]]; then return; fi
  if [[ $now == *"proxy http"* ]]; then
    printf '%s\n' "$now"
    confirm "Tailscale already serves this. Put Homejam on the main address instead?" "Das gibt Tailscale schon frei. Homejam stattdessen auf die Hauptadresse legen?" no || { show_command "sudo tailscale serve --bg $port"; return; }
  fi
  as_root tailscale serve --bg "$port"
}

ask_proxy_network() {
  local network address now
  say "Docker networks here:" "Docker-Netzwerke hier:"
  $DOCKER network ls --filter driver=bridge --format '    {{.Name}}'
  now=$(env_get PROXY_NETWORK)
  if [[ -z $now ]]; then now=$(found_networks | sed -n 1p); fi
  while true; do
    ask PROXY_NETWORK "Network that your proxy is in" "Netzwerk, in dem dein Proxy ist" "$now"
    network=$REPLY_VALUE
    if [[ -n $network ]] && $DOCKER network inspect "$network" >/dev/null 2>&1; then break; fi
    if $YES || given PROXY_NETWORK; then die "There is no Docker network \"$network\"" "Es gibt kein Docker-Netzwerk „$network“"; fi
    warn "There is no network with this name." "Ein Netzwerk mit diesem Namen gibt es nicht."
  done
  $DOCKER network inspect "$network" --format '{{range .Containers}}    {{.Name}} {{.IPv4Address}}{{println}}{{end}}'
  now=""
  if [[ $network == "$(env_get PROXY_NETWORK)" ]]; then now=$(env_get TRUSTED_PROXIES); fi
  if [[ -z $now ]] && found_networks | grep -qxF -- "$network"; then now=$(found_address "$network"); fi
  while true; do
    ask TRUSTED_PROXIES "Address of the proxy in it (a fixed one, or the whole network)" "Adresse des Proxys darin (eine feste, oder das ganze Netzwerk)" "$now"
    address=$REPLY_VALUE
    if [[ -n $address ]]; then break; fi
    if $YES; then die "TRUSTED_PROXIES is missing" "TRUSTED_PROXIES fehlt"; fi
  done
  env_set PROXY_NETWORK "$network"
  env_set TRUSTED_PROXIES "$address"
}

ask_data() {
  local folder free
  ask HOMEJAM_DATA "Folder for music and database" "Ordner für Musik und Datenbank" "$(data_folder)"
  folder=${REPLY_VALUE/#\~/$HOME}
  # Without a slash in front Compose would take it for the name of a volume.
  case $folder in /* | ./*) ;; *) folder=./$folder ;; esac
  if [[ -n $(env_get SESSION_SECRET) && $folder != "$(data_folder)" ]]; then
    warn "The music is not moved. Stop the server and move $(data_folder) yourself, or it starts empty." "Die Musik zieht nicht mit um. Stoppe den Server und verschiebe $(data_folder) selbst, sonst startet er leer."
    confirm "Use the new folder?" "Den neuen Ordner benutzen?" no || return 0
  fi
  if [[ $folder == ./data ]]; then env_set HOMEJAM_DATA ""; else env_set HOMEJAM_DATA "$folder"; fi
  free=$(free_mb "$(absolute "$folder")")
  if ((free < 5000)); then warn "Only $free MB are free there. A song needs about 4 MB, a lossless one 60 MB." "Dort sind nur $free MB frei. Ein Song braucht etwa 4 MB, ein verlustfreier 60 MB."; fi
}

# ask_env KEY english german default: writes the answer only when it is not the default of the server
ask_env() {
  local now
  now=$(env_get "$1")
  ask "$1" "$2" "$3" "${now:-$4}"
  if [[ $REPLY_VALUE == "$4" ]]; then env_set "$1" ""; else env_set "$1" "$REPLY_VALUE"; fi
}

ask_import() {
  local folder default=no
  if has_part compose.music.yaml || given IMPORT_FOLDER; then default=yes; fi
  if ! confirm "Import music from a folder automatically?" "Musik aus einem Ordner automatisch importieren?" $default; then
    drop_part compose.music.yaml
    return
  fi
  while true; do
    ask IMPORT_FOLDER "Folder with the music" "Ordner mit der Musik" "$(env_get IMPORT_FOLDER)"
    folder=${REPLY_VALUE/#\~/$HOME}
    if [[ $folder == /* && -d $folder ]]; then break; fi
    if $YES || given IMPORT_FOLDER; then die "This folder does not exist: $folder" "Diesen Ordner gibt es nicht: $folder"; fi
    warn "Give the full path of an existing folder." "Gib den vollen Pfad eines vorhandenen Ordners an."
  done
  env_set IMPORT_FOLDER "$folder"
  ask IMPORT_USER "Account that owns these songs" "Konto, dem diese Songs gehören" "$(name=$(env_get IMPORT_USER); printf '%s' "${name:-$(default_user)}")"
  env_set IMPORT_USER "$REPLY_VALUE"
  # The former way, by number. The name counts.
  env_set IMPORT_USER_ID ""
  if given IMPORT_PRIVATE; then env_set IMPORT_PRIVATE "$PRE_IMPORT_PRIVATE"
  elif confirm "Only this account sees them?" "Sieht nur dieses Konto sie?" yes; then env_set IMPORT_PRIVATE true
  else env_set IMPORT_PRIVATE false; fi
  add_part compose.music.yaml
}

ask_sound_search() {
  local memory=99999999 now default=yes
  if [[ -r /proc/meminfo ]]; then memory=$(awk '/^MemTotal/ { print $2 }' /proc/meminfo); fi
  now=$(env_get SOUND_SEARCH)
  if given SOUND_SEARCH; then env_set SOUND_SEARCH "$PRE_SOUND_SEARCH"; return; fi
  # Up to 2 GB while somebody searches.
  if [[ $now == false || (-z $now && $memory -lt 3500000) ]]; then default=no; fi
  if confirm "Allow the search by a description of the sound? Needs up to 2 GB of memory, and an analyzer." "Die Suche nach einer Beschreibung des Klangs erlauben? Braucht bis zu 2 GB Arbeitsspeicher und einen Analyzer." $default; then
    env_set SOUND_SEARCH ""
  else
    env_set SOUND_SEARCH false
  fi
}

cmd_server() {
  local access port now part parts traefik_text from_file=false
  need_docker
  adopt_running
  find_proxy
  title "Server" "Server"
  now=$(access_now)
  if given ACCESS; then
    access=$PRE_ACCESS
  else
    say "How do you want to reach Homejam?" "Wie willst du Homejam erreichen?"
    traefik_text=(traefik "The same with Traefik" "Dasselbe mit Traefik")
    if [[ $FOUND_KIND == traefik ]]; then
      traefik_text=(traefik "With an own domain and the Traefik that runs here already (\"$FOUND_NAME\")" "Mit eigener Domain und dem Traefik, der hier schon läuft („$FOUND_NAME“)")
      now=${now:-traefik}
    fi
    choose "${now:-local}" \
      "local" "Only try it out, on this computer (http://localhost)" "Nur ausprobieren, auf diesem Rechner (http://localhost)" \
      tailscale "With Tailscale: all my devices, nobody else. No domain, no open ports" "Mit Tailscale: alle meine Geräte, sonst niemand. Ohne Domain und offene Ports" \
      caddy "With an own domain on the internet, certificates by themselves (Caddy)" "Mit eigener Domain im Internet, Zertifikate von selbst (Caddy)" \
      "${traefik_text[@]}" \
      proxy "With my own proxy in Docker" "Mit meinem eigenen Proxy in Docker" \
      host "With my own proxy on this computer, without Docker" "Mit meinem eigenen Proxy auf diesem Rechner, ohne Docker"
    access=$REPLY_VALUE
  fi

  now=$(env_get HOMEJAM_PORT)
  port=${now:-8000}
  if given HOMEJAM_PORT; then
    port=$PRE_HOMEJAM_PORT
  elif ! running homejam; then
    while ((port < 8100)) && port_busy "$port"; do port=$((port + 1)); done
  fi

  case $access in
    "local") PUBLIC=http://localhost:$port ;;
    tailscale) tailscale_address ;;
    caddy | traefik | proxy | host) ask_address ;;
    *) die "Unknown ACCESS: $access" "Unbekanntes ACCESS: $access" ;;
  esac
  # A Traefik that runs already is used instead of the bundled one: both cannot have the ports.
  if [[ $FOUND_KIND == traefik ]]; then
    if [[ $access == traefik ]]; then access=own-traefik
    elif [[ $access == proxy ]] && ! $YES && ! given PROXY_NETWORK && confirm "Set up the way through Traefik (\"$FOUND_NAME\") automatically?" "Den Weg über Traefik („$FOUND_NAME“) automatisch einrichten?" yes; then access=own-traefik; fi
  elif [[ $access == traefik ]] && has_part compose.traefik-labels.yaml; then
    warn "The Traefik that Homejam went through does not run." "Der Traefik, über den Homejam bisher lief, läuft nicht."
    confirm "Set up a new one instead?" "Stattdessen einen neuen einrichten?" no || exit 1
  fi
  case $access in caddy | traefik) check_dns; check_ports ;; own-traefik) check_dns ;; esac
  if [[ $access == own-traefik ]]; then
    ask_traefik
    if [[ $access != own-traefik ]]; then from_file=true; fi
  elif [[ $access == proxy ]]; then
    ask_proxy_network
  fi

  now=$(env_get PUBLIC_URL)
  if [[ -n $now && $now != "$PUBLIC" && -n $(env_get SESSION_SECRET) ]]; then
    warn "A new address: everybody logs in again, and the apps need it under Settings → Account." "Eine neue Adresse: Alle melden sich neu an, und die Apps brauchen sie unter Einstellungen → Konto."
  fi
  ask_data
  env_set PUBLIC_URL "$PUBLIC"
  if [[ $port == 8000 ]]; then env_set HOMEJAM_PORT ""; else env_set HOMEJAM_PORT "$port"; fi
  now=$(env_get SESSION_SECRET)
  # Also replaces the one of .env.example.
  if ((${#now} < 32)); then env_set SESSION_SECRET "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"; fi
  take_unasked
  add_part compose.yaml
  parts=$access
  if [[ $access == own-traefik ]]; then
    parts=traefik-labels
    if ! $FOUND_ON_HOST; then parts="proxy traefik-labels"; fi
    now=${PUBLIC#https://}
    env_set TRAEFIK_HOST "${now%%:*}"
  else
    env_set TRAEFIK_HOST ""
    if ! $from_file; then env_set TRAEFIK_ENTRYPOINT ""; env_set TRAEFIK_CERTRESOLVER ""; fi
  fi
  for part in caddy traefik proxy traefik-labels; do
    case " $parts " in *" $part "*) add_part "compose.$part.yaml" ;; *) drop_part "compose.$part.yaml" ;; esac
  done
  if [[ $access != proxy && $access != own-traefik ]]; then
    # An address in the former network is wrong now; one that was set by hand for a proxy on this computer stays.
    if [[ $access != host || -n $(env_get PROXY_NETWORK) ]]; then env_set TRUSTED_PROXIES ""; fi
    if [[ $access == host ]] && given TRUSTED_PROXIES; then env_set TRUSTED_PROXIES "$PRE_TRUSTED_PROXIES"; fi
    env_set PROXY_NETWORK ""
  fi

  if $YES || confirm "More settings (folder to import, limits, search by sound)?" "Weitere Einstellungen (Import-Ordner, Grenzen, Suche nach Klang)?" no; then
    ask_import
    ask_env MAX_PARALLEL_DOWNLOADS "Downloads at the same time" "Downloads gleichzeitig" 2
    ask_env MAX_PARALLEL_UPLOADS "Own files converted at the same time" "Eigene Dateien gleichzeitig umwandeln" 2
    ask_env MIN_FREE_SPACE_MB "Space on the disk to leave free, in MB" "Platz, der auf der Platte frei bleibt, in MB" 512
    ask_sound_search
  elif [[ -z $(env_get SOUND_SEARCH) && -r /proc/meminfo ]] && (($(awk '/^MemTotal/ { print $2 }' /proc/meminfo) < 3500000)); then
    env_set SOUND_SEARCH false
    say "Little memory: the search by a description of the sound is off (SOUND_SEARCH)." "Wenig Arbeitsspeicher: Die Suche nach einer Beschreibung des Klangs ist aus (SOUND_SEARCH)."
  fi
  # A bridge or analyzer next to it follows a new address.
  if has_part compose.bridge.yaml || has_part compose.analyzer.yaml; then own_server_url; fi

  get_images missing
  start
  wait_for_server
  if [[ $access == tailscale ]]; then tailscale_serve "$port"; fi
  if has_part compose.music.yaml && ! dc exec -T homejam sh -c 'ls /inbox >/dev/null 2>&1'; then
    warn "The server cannot read $(env_get IMPORT_FOLDER). Allow others to read it: chmod -R o+rX" "Der Server kann $(env_get IMPORT_FOLDER) nicht lesen. Erlaube anderen das Lesen: chmod -R o+rX"
  fi
  if [[ $access == proxy || $access == host ]]; then
    title "Your proxy" "Dein Proxy"
    if $from_file && [[ $access == proxy ]]; then show_route http://homejam:8000
    elif $from_file; then show_route "http://127.0.0.1:$port"
    elif [[ $access == proxy ]]; then say "Send $PUBLIC to http://homejam:8000." "Leite $PUBLIC an http://homejam:8000."
    else say "Send $PUBLIC to http://127.0.0.1:$port." "Leite $PUBLIC an http://127.0.0.1:$port."; fi
    say "It has to keep Host, set X-Forwarded-Proto and X-Forwarded-For and must not buffer /api/events. Details: docs/server.md" "Er muss Host behalten, X-Forwarded-Proto und X-Forwarded-For setzen und darf /api/events nicht puffern. Details: docs/server.md"
  fi
  if [[ $access == own-traefik ]]; then check_traefik; fi
  create_admin
  offer_android

  if ! $YES; then
    if is_linux && ! has_part compose.bridge.yaml && confirm "Play on speakers at home from this computer (Chromecast, Sonos, DLNA, Snapcast, sound card)?" "Von diesem Rechner aus auf Lautsprechern zu Hause spielen (Chromecast, Sonos, DLNA, Snapcast, Soundkarte)?" no; then cmd_bridge; fi
    if [[ $(uname -m) == x86_64 ]] && ! has_part compose.analyzer.yaml && confirm "Search by sound: analyze the songs on this computer (10 GB image, 5 GB of models or more)?" "Suche nach Klang: Die Songs auf diesem Rechner analysieren (Image 10 GB, ab 5 GB Modelle)?" no; then cmd_analyzer; fi
  fi

  title "Done" "Fertig"
  say "Homejam is at $PUBLIC" "Homejam ist unter $PUBLIC erreichbar"
  say "Apps and invites: ./setup.sh apps   Everything else: ./setup.sh" "Apps und Einladungen: ./setup.sh apps   Alles andere: ./setup.sh"
}

# ---------------------------------------------------------------------------------------------------- bridge, analyzer

# For parts on the computer of the server.
own_server_url() {
  local url
  url=$(env_get PUBLIC_URL)
  env_set SERVER_URL "$url"
  # In a container localhost is the container; the bridge uses the network of the host.
  if [[ $url == http://* ]]; then env_set ANALYZER_SERVER_URL http://homejam:8000; else env_set ANALYZER_SERVER_URL ""; fi
}

ask_server_url() {
  local url
  if has_server; then own_server_url; return; fi
  env_set ANALYZER_SERVER_URL ""
  while true; do
    ask SERVER_URL "Address of your Homejam server" "Adresse deines Homejam-Servers" "$(env_get SERVER_URL)"
    url=$(https_address "$REPLY_VALUE") || url=""
    if [[ -n $url ]] && connect_api "$url"; then break; fi
    if $YES || given SERVER_URL; then die "No Homejam server answers at \"$REPLY_VALUE\"" "Unter „$REPLY_VALUE“ antwortet kein Homejam-Server"; fi
    warn "No Homejam server answers there. With Tailscale this computer has to be in the tailnet." "Dort antwortet kein Homejam-Server. Mit Tailscale muss dieser Rechner im Tailnet sein."
  done
  env_set SERVER_URL "$url"
}

# get_token KEY path default-name prefix: creates the bridge or analyzer in the account, or takes a token from the settings page
get_token() {
  local key=$1 path=$2 name=$3 prefix=$4 name_key=${1%_TOKEN}_NAME
  if given "$key"; then
    local given_name=PRE_$key
    env_set "$key" "${!given_name}"
    return
  fi
  if [[ -n $(env_get "$key") ]] && { $YES || confirm "It is already connected. Keep that?" "Die Verbindung besteht schon. Beibehalten?" yes; }; then return; fi
  if [[ -z $APP_TOKEN ]] && ! given ADMIN_PASSWORD; then
    if $YES; then die "$key is missing" "$key fehlt"; fi
    choose login \
      login "Log in here, setup.sh does the rest" "Hier anmelden, setup.sh macht den Rest" \
      paste "Paste a token from the settings of the app" "Einen Token aus den Einstellungen der App einfügen"
    if [[ $REPLY_VALUE == paste ]]; then
      while true; do
        ask_secret TOKEN_INPUT "Token (${prefix}_…)" "Token (${prefix}_…)"
        REPLY_VALUE=$(printf '%s' "$REPLY_VALUE" | tr -d '[:space:]')
        if [[ $REPLY_VALUE == "${prefix}_"* ]]; then break; fi
        warn "It begins with ${prefix}_." "Er beginnt mit ${prefix}_."
      done
      env_set "$key" "$REPLY_VALUE"
      return
    fi
  fi
  log_in "$(env_get SERVER_URL)" || die "Login failed." "Die Anmeldung hat nicht geklappt."
  ask "$name_key" "Name in Homejam" "Name in Homejam" "$name"
  api POST "$path" "{\"name\":$(json_string "$REPLY_VALUE")}" || die "$(api_error)" "$(api_error)"
  env_set "$key" "$(json_get token)"
}

computer_name() { local name; name=$(uname -n); printf '%s' "${name%%.*}"; }

# is_online path: whether the newest entry of the account is connected
is_online() {
  local try
  [[ -n $APP_TOKEN ]] || return 0
  for ((try = 0; try < 20; try++)); do
    if api GET "$1" && [[ $API_BODY == *'"online":true'* ]]; then return 0; fi
    sleep 1
  done
  return 1
}

show_firewall() {
  local network
  network=$(ip -o -4 route show scope link 2>/dev/null | awk '$3 !~ /^(docker|br-|veth|tailscale)/ { print $1; exit }') || true
  network=${network:-192.168.178.0/24}
  if have systemctl && systemctl is-active --quiet ufw; then
    warn "A firewall runs here. It has to let the speakers in:" "Hier läuft eine Firewall. Sie muss die Lautsprecher hereinlassen:"
    show_command "sudo ufw allow from $network"
  elif have systemctl && systemctl is-active --quiet firewalld; then
    warn "A firewall runs here. It has to let the speakers in:" "Hier läuft eine Firewall. Sie muss die Lautsprecher hereinlassen:"
    show_command "sudo firewall-cmd --permanent --zone=trusted --add-source=$network && sudo firewall-cmd --reload"
  else
    return 0
  fi
}

cmd_bridge() {
  local default=no
  need_docker
  adopt_running
  title "Speakers (bridge)" "Lautsprecher (Bridge)"
  if ! is_linux || [[ $($DOCKER info --format '{{.OperatingSystem}}') == *"Docker Desktop"* ]]; then
    die "The bridge needs Linux with its own Docker: Docker Desktop does not see the speakers in the network." "Die Bridge braucht Linux mit eigenem Docker: Docker Desktop sieht die Lautsprecher im Netz nicht."
  fi
  ask_server_url
  get_token BRIDGE_TOKEN /api/bridges "$(computer_name)" bb

  if [[ -e /dev/snd ]] || given LOCAL_OUTPUT; then
    if [[ -n $(env_get LOCAL_OUTPUT) ]] || given LOCAL_OUTPUT; then default=yes; fi
    if confirm "Is a stereo or a speaker connected to this computer?" "Ist an diesem Rechner eine Anlage oder ein Lautsprecher angeschlossen?" $default; then
      if ! $YES && have aplay; then aplay -L 2>/dev/null | grep -E '^(default|sysdefault|plughw|hdmi)' | sed 's/^/    /' || true; fi
      ask LOCAL_OUTPUT "Sound device" "Tonausgabe" "$(now=$(env_get LOCAL_OUTPUT); printf '%s' "${now:-default}")"
      env_set LOCAL_OUTPUT "$REPLY_VALUE"
      ask LOCAL_NAME "Name of this speaker" "Name dieses Lautsprechers" "$(now=$(env_get LOCAL_NAME); printf '%s' "${now:-$(t Stereo Anlage)}")"
      env_set LOCAL_NAME "$REPLY_VALUE"
      add_part compose.bridge.yaml
      add_part compose.bridge-sound.yaml
    else
      env_set LOCAL_OUTPUT ""
      drop_part compose.bridge-sound.yaml
    fi
  fi

  default=no
  if [[ -n $(env_get SNAPSERVER) ]] || given SNAPSERVER || have snapserver; then default=yes; fi
  if confirm "Is there a Snapcast server at home?" "Gibt es zu Hause einen Snapcast-Server?" $default; then
    ask SNAPSERVER "Its address (localhost: this computer)" "Seine Adresse (localhost: dieser Rechner)" "$(now=$(env_get SNAPSERVER); printf '%s' "${now:-localhost}")"
    env_set SNAPSERVER "$REPLY_VALUE"
    ask_env SNAPSERVER_BUFFER "\"buffer\" in its snapserver.conf, in ms" "„buffer“ in seiner snapserver.conf, in ms" 1000
  else
    env_set SNAPSERVER ""
    env_set SNAPSERVER_BUFFER ""
  fi

  if given LAN_IP || { ! $YES && [[ $(ip -o -4 addr show scope global 2>/dev/null | grep -cvE ' (docker|br-|veth|tailscale)') -gt 1 ]]; }; then
    say "This computer is in several networks:" "Dieser Rechner ist in mehreren Netzen:"
    ip -o -4 addr show scope global | awk '{ print "    " $2 " " $4 }' | grep -vE ' (docker|br-|veth|tailscale)' || true
    ask LAN_IP "Address the speakers reach it at (empty: automatic)" "Adresse, unter der die Lautsprecher ihn erreichen (leer: automatisch)" "$(env_get LAN_IP)"
    env_set LAN_IP "$REPLY_VALUE"
  fi
  if given HTTP_PORT; then env_set HTTP_PORT "$PRE_HTTP_PORT"; fi

  add_part compose.bridge.yaml
  get_images missing
  start
  wait_for_part bridge
  if is_online /api/bridges; then ok "The bridge runs" "Die Bridge läuft"; else warn "The bridge is not connected yet: ./setup.sh logs bridge" "Die Bridge ist noch nicht verbunden: ./setup.sh logs bridge"; fi
  say "Every user adds the speakers they want in the app: Settings → Devices." "Jeder fügt seine Lautsprecher in der App hinzu: Einstellungen → Geräte."
  show_firewall
}

cmd_analyzer() {
  local memory=0 device default need free
  need_docker
  adopt_running
  title "Search by sound (analyzer)" "Suche nach Klang (Analyzer)"
  if [[ $(uname -m) != x86_64 && $(uname -m) != amd64 ]]; then
    warn "There is no finished image for this processor, and a song would take very long. Better choose a PC." "Für diesen Prozessor gibt es kein fertiges Image, und ein Song würde sehr lange dauern. Nimm besser einen PC."
    confirm "Go on anyway?" "Trotzdem weiter?" no || return 0
  fi
  ask_server_url
  get_token ANALYZER_TOKEN /api/analyzers "$(computer_name)" bn

  device=$(env_get DEVICE)
  if have nvidia-smi; then memory=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | sort -n | tail -n 1) || memory=0; fi
  case $memory in "" | *[!0-9]*) memory=0 ;; esac
  if given DEVICE; then
    device=$PRE_DEVICE
  elif ((memory >= 11000)); then
    default=yes
    if [[ $device == cpu ]]; then default=no; fi
    if confirm "Use the graphics card? Then the search also knows moods, situations and lyrics (23 GB of models instead of 5)." "Die Grafikkarte benutzen? Dann kennt die Suche auch Stimmungen, Situationen und Texte (23 GB Modelle statt 5)." $default; then device=cuda; else device=cpu; fi
  else
    device=cpu
  fi
  if [[ $device == cuda && $($DOCKER info 2>/dev/null) != *[nN][vV][iI][dD][iI][aA]* ]]; then
    warn "Docker cannot use the graphics card yet, the NVIDIA Container Toolkit is missing:" "Docker kann die Grafikkarte noch nicht benutzen, das NVIDIA Container Toolkit fehlt:"
    show_command "https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html"
    confirm "Use the processor for now?" "Vorerst den Prozessor benutzen?" yes || exit 1
    device=cpu
  fi
  env_set DEVICE "$device"
  add_part compose.analyzer.yaml
  if [[ $device == cuda ]]; then add_part compose.analyzer-gpu.yaml; else drop_part compose.analyzer-gpu.yaml; fi
  ask_env THREADS "Threads of the processor it may use" "Threads des Prozessors, die er benutzen darf" 4
  if given DESCRIPTIONS; then env_set DESCRIPTIONS "$PRE_DESCRIPTIONS"; elif [[ $device == cpu ]]; then env_set DESCRIPTIONS ""; fi

  need=20000
  if [[ $device == cuda ]]; then need=40000; fi
  free=$(free_mb "$($DOCKER info --format '{{.DockerRootDir}}' 2>/dev/null || echo /)" 2>/dev/null) || free=$need
  if ((free < need)) && ! running analyzer; then
    warn "Docker has only $((free / 1000)) GB free, image and models need about $((need / 1000)) GB." "Docker hat nur $((free / 1000)) GB frei, Image und Modelle brauchen etwa $((need / 1000)) GB."
    confirm "Go on anyway?" "Trotzdem weiter?" no || exit 1
  fi
  get_images missing
  start
  wait_for_part analyzer
  ok "The analyzer runs" "Der Analyzer läuft"
  say "First it loads its models, then it listens to every song. Progress: ./setup.sh logs analyzer" "Zuerst lädt er seine Modelle, dann hört er jeden Song an. Fortschritt: ./setup.sh logs analyzer"
}

# ----------------------------------------------------------------------------------------------------------------- apps

app_address() {
  local url
  url=$(env_get PUBLIC_URL)
  if [[ -z $url ]]; then url=$(env_get SERVER_URL); fi
  if [[ -z $url ]]; then
    while true; do
      ask PUBLIC_URL "Address of your Homejam server" "Adresse deines Homejam-Servers"
      if url=$(https_address "$REPLY_VALUE"); then break; fi
      if $YES || given PUBLIC_URL; then die "This is no https address: $REPLY_VALUE" "Das ist keine https-Adresse: $REPLY_VALUE"; fi
    done
  fi
  printf -v PUBLIC '%s' "$url"
}

# Hands out the finished Android app from the own server: phones find it in the settings and update themselves from there.
publish_android() {
  local code file now
  if ! curl -fsSL "$RELEASES/download/android/android.json" -o "$TMP/android.json" 2>/dev/null; then
    warn "There is no finished Android app to download at the moment." "Im Moment gibt es keine fertige Android-App zum Herunterladen."
    return
  fi
  code=$(sed -n 's/.*"version_code": *\([0-9]*\).*/\1/p' "$TMP/android.json")
  file=$(sed -n 's/.*"file": *"\(homejam-[0-9]*\.apk\)".*/\1/p' "$TMP/android.json")
  [[ -n $code && -n $file ]] || die "android.json is not readable" "android.json ist nicht lesbar"
  now=$(dc exec -T homejam sh -c 'cat /data/apps/android.json 2>/dev/null || true' | sed -n 's/.*"version_code": *\([0-9]*\).*/\1/p')
  if ((${now:-0} >= code)); then ok "The Android app on the server is up to date" "Die Android-App auf dem Server ist aktuell"; return; fi
  curl -fL --progress-bar "$RELEASES/download/android/$file" -o "$TMP/$file"
  # The description last and in one step: nobody gets half a file.
  dc exec -T homejam sh -c "umask 077; mkdir -p /data/apps && cat >/data/apps/$file.part && mv /data/apps/$file.part /data/apps/$file" <"$TMP/$file"
  dc exec -T homejam sh -c 'cat >/data/apps/android.json.part && mv /data/apps/android.json.part /data/apps/android.json' <"$TMP/android.json"
  ok "The server hands out the Android app now" "Der Server verteilt jetzt die Android-App"
}

offer_android() {
  local wanted
  wanted=$(env_get HOMEJAM_ANDROID)
  if given HOMEJAM_ANDROID; then wanted=$PRE_HOMEJAM_ANDROID; fi
  if [[ -z $wanted ]]; then
    title "Android app" "Android-App"
    if confirm "Offer the Android app from your server? Phones then find it in the settings and update themselves." "Die Android-App von deinem Server verteilen? Handys finden sie dann in den Einstellungen und aktualisieren sich selbst." yes; then wanted=true; else wanted=false; fi
  fi
  env_set HOMEJAM_ANDROID "$wanted"
  if [[ $wanted == true ]]; then publish_android; fi
}

# The first start then asks only for the login. Leaves an existing configuration alone, also one from the old name of the app.
preset_desktop() {
  local config=${XDG_CONFIG_HOME:-$HOME/.config}
  if [[ -e $config/Homejam || -e $config/betterspotify ]]; then return; fi
  mkdir -p "$config/Homejam"
  printf '{"server": "%s"}\n' "$PUBLIC" >"$config/Homejam/settings.json"
}

install_desktop() {
  local folder=$HOME/.local/share/homejam
  if ! is_linux || [[ $(uname -m) != x86_64 ]]; then
    say "Windows: download and start the installer. macOS and other computers: open $PUBLIC in Chrome, Edge or Safari and install it from there." "Windows: Lade das Installationsprogramm herunter und starte es. macOS und andere Rechner: Öffne $PUBLIC in Chrome, Edge oder Safari und installiere es von dort."
    show_command "$RELEASES/latest/download/Homejam-Setup.exe"
    return
  fi
  if have pacman; then
    say "The app comes from the pacman repository of Homejam and is updated with the system." "Die App kommt aus dem pacman-Repository von Homejam und wird mit dem System aktualisiert."
    if ! grep -q '^\[homejam\]' /etc/pacman.conf; then
      confirm "Trust its key and add it to /etc/pacman.conf?" "Seinem Schlüssel vertrauen und es in /etc/pacman.conf eintragen?" yes || return 0
      curl -fsSL "$RELEASES/latest/download/homejam.asc" -o "$TMP/homejam.asc"
      as_root pacman-key --add "$TMP/homejam.asc"
      # Fails when the file has another key.
      as_root pacman-key --lsign-key "$PACMAN_KEY"
      printf '\n[homejam]\nSigLevel = Required\nServer = %s/latest/download\n' "$RELEASES" | as_root tee -a /etc/pacman.conf >/dev/null
    fi
    as_root pacman -Syu homejam
  else
    mkdir -p "$folder" "$HOME/.local/share/applications"
    # The app updates itself in this place.
    curl -fL --progress-bar "$RELEASES/latest/download/Homejam-x86_64.AppImage" -o "$folder/new"
    chmod +x "$folder/new"
    mv "$folder/new" "$folder/Homejam-x86_64.AppImage"
    curl -fsSL "https://raw.githubusercontent.com/$REPO/$REF/frontend/public/icons/icon-512.png" -o "$folder/icon.png" || true
    printf '[Desktop Entry]\nType=Application\nName=Homejam\nExec="%s"\nIcon=%s\nCategories=AudioVideo;Audio;\nStartupWMClass=Homejam\n' \
      "$folder/Homejam-x86_64.AppImage" "$folder/icon.png" >"$HOME/.local/share/applications/homejam.desktop"
  fi
  preset_desktop
  ok "Homejam is in your app menu" "Homejam steht in deinem App-Menü"
}

phone_hint() {
  if [[ $PUBLIC == http://* ]]; then
    warn "$PUBLIC works only on this computer. For phones choose Tailscale or a domain: ./setup.sh server" "$PUBLIC geht nur auf diesem Rechner. Für Handys nimm Tailscale oder eine Domain: ./setup.sh server"
  elif [[ $PUBLIC == *.ts.net ]]; then
    say "The phone needs the Tailscale app, logged in to the same tailnet." "Das Handy braucht die Tailscale-App, angemeldet im selben Tailnet."
  fi
}

cmd_invite() {
  local url
  app_address
  title "Invite somebody" "Jemanden einladen"
  log_in "$PUBLIC" || die "Login failed." "Die Anmeldung hat nicht geklappt."
  api POST /api/invites || die "$(api_error)" "$(api_error)"
  url=$(json_get url)
  say "This link creates one account and then expires:" "Mit diesem Link lässt sich ein Konto anlegen, danach ist er ungültig:"
  printf '\n    %s\n\n' "$url"
  qr "$url"
}

cmd_apps() {
  local what=${1:-}
  app_address
  title "Apps" "Apps"
  if [[ -z $what ]]; then
    choose computer \
      computer "App on this computer" "App auf diesem Rechner" \
      android "Android phone" "Android-Handy" \
      iphone "iPhone or iPad" "iPhone oder iPad" \
      invite "Invite somebody" "Jemanden einladen"
    what=$REPLY_VALUE
  fi
  case $what in
    computer) install_desktop ;;
    android)
      if has_server; then need_docker; env_set HOMEJAM_ANDROID true; publish_android; fi
      phone_hint
      say "Open this address on the phone, log in and tap the download in the settings:" "Öffne diese Adresse auf dem Handy, melde dich an und tippe in den Einstellungen auf den Download:"
      printf '\n    %s/settings\n\n' "$PUBLIC"
      qr "$PUBLIC/settings"
      ;;
    iphone)
      phone_hint
      say "Open this address in Safari, log in, tap Share and then \"Add to Home Screen\":" "Öffne diese Adresse in Safari, melde dich an, tippe auf Teilen und dann auf „Zum Home-Bildschirm“:"
      printf '\n    %s\n\n' "$PUBLIC"
      qr "$PUBLIC"
      say "There is also a native app, installed by cable and signed every 7 days: docs/ios-app.md" "Es gibt auch eine native App, per Kabel installiert und alle 7 Tage neu signiert: docs/ios-app.md"
      ;;
    invite) cmd_invite ;;
    *) die "Unknown: $what (computer, android, iphone, invite)" "Unbekannt: $what (computer, android, iphone, invite)" ;;
  esac
}

# ------------------------------------------------------------------------------------------------------------- managing

need_installation() { [[ -n $(env_get COMPOSE_FILE) ]] || die "Nothing is set up in $PWD yet." "In $PWD ist noch nichts eingerichtet."; need_docker; }

cmd_status() {
  need_installation
  title "Status" "Status"
  dc ps -a --format 'table {{.Service}}\t{{.Status}}\t{{.Image}}'
  if has_server; then
    printf '\n%s %s\n' "$(t "Address:" "Adresse:")" "$(env_get PUBLIC_URL)"
    printf '%s %s (%s MB %s)\n' "$(t "Data:" "Daten:")" "$(absolute "$(data_folder)")" "$(free_mb "$(absolute "$(data_folder)")")" "$(t free frei)"
    if running homejam && connect_api "$(env_get PUBLIC_URL)" && [[ $API_BODY == *'"setup_required":true'* ]]; then show_setup_link; fi
  fi
  printf '%s %s\n' "$(t "Settings:" "Einstellungen:")" "$PWD/.env"
}

cmd_logs() { need_installation; dc logs --tail 200 --follow "$@"; }

cmd_link() {
  need_server
  need_installation
  connect_api "$(env_get PUBLIC_URL)" || die "The server does not answer: ./setup.sh status" "Der Server antwortet nicht: ./setup.sh status"
  if [[ $API_BODY == *'"setup_required":true'* ]]; then show_setup_link; else say "There is an account already. Others need an invite: ./setup.sh invite" "Es gibt schon ein Konto. Andere brauchen eine Einladung: ./setup.sh invite"; fi
}

cmd_update() {
  need_installation
  title "Update" "Update"
  if [[ -e .git ]]; then
    git pull --ff-only || die "git pull does not work here, see above." "git pull geht hier nicht, siehe oben."
  elif ! in_clone; then
    fetch_files
  fi
  # The new version of this script goes on: it knows its own Compose files.
  rm -rf "$TMP"
  set -- update-images --lang "$(t en de)"
  if $YES; then set -- "$@" --yes; fi
  exec "$BASH" ./setup.sh "$@"
}

cmd_update_images() {
  need_installation
  adopt_running
  get_images always
  start
  if has_server; then
    wait_for_server
    if [[ $(env_get HOMEJAM_ANDROID) == true ]]; then publish_android; fi
  fi
  ok "Everything is up to date" "Alles ist aktuell"
}

cmd_backup() {
  local how=${1:-}
  need_server
  need_installation
  running homejam || die "The server has to run for a backup: ./setup.sh start" "Für ein Backup muss der Server laufen: ./setup.sh start"
  title "Backup" "Backup"
  if [[ -z $how ]]; then
    choose now \
      now "Now, everything in one file" "Jetzt, alles in eine Datei" \
      nightly "Every night, encrypted, to another disk or computer (restic)" "Jede Nacht, verschlüsselt, auf eine andere Platte oder einen anderen Rechner (restic)"
    how=$REPLY_VALUE
  fi
  case $how in
    now) backup_now ;;
    nightly) backup_nightly ;;
    *) die "Unknown: $how (now, nightly)" "Unbekannt: $how (now, nightly)" ;;
  esac
}

backup_now() {
  local folder file size free
  ask BACKUP_FOLDER "Folder for the backup, best on another disk" "Ordner für das Backup, am besten auf einer anderen Platte" "$PWD/backups"
  folder=${REPLY_VALUE/#\~/$HOME}
  (umask 077; mkdir -p "$folder")
  folder=$(cd "$folder" && pwd)
  case $folder/ in "$(absolute "$(data_folder)")"/*) die "This folder is part of the backup itself." "Dieser Ordner gehört selbst zum Backup." ;; esac
  size=$(in_data 0:0 'du -sm /data | cut -f1' </dev/null)
  free=$(free_mb "$folder")
  if ((size + 100 > free)); then die "The backup needs up to $size MB, only $free MB are free." "Das Backup braucht bis zu $size MB, frei sind nur $free MB."; fi
  file=$folder/homejam-$(date +%Y-%m-%d-%H%M%S).tar
  dc exec -T homejam python -m homejam.backup >/dev/null
  # The live database stays out: a copy of it while it is written to can be damaged. The snapshot is complete.
  (
    umask 077
    $DOCKER run --rm --network none --user 0:0 --entrypoint tar \
      -v "$(absolute "$(data_folder)"):/homejam/data:ro" -v "$PWD/.env:/homejam/.env:ro" "$(image)" \
      -C /homejam --exclude='data/tmp' --exclude='data/homejam.db*' --exclude='data/backups/homejam-*.db' -cf - .env data >"$file.part"
  )
  mv "$file.part" "$file"
  ok "$file" "$file"
  say "It contains passwords and private music, keep it safe. Restore: ./setup.sh restore FILE" "Es enthält Passwörter und private Musik, bewahre es sicher auf. Zurückholen: ./setup.sh restore DATEI"
}

backup_nightly() {
  local repository user="" password="" data
  have systemctl || die "This needs systemd. With other systems run scripts/backup.sh by yourself, see docs/server.md." "Das braucht systemd. Rufe auf anderen Systemen scripts/backup.sh selbst auf, siehe docs/server.md."
  if as_root test -e /etc/homejam-backup.env; then
    say "It is already set up in /etc/homejam-backup.env." "Es ist schon in /etc/homejam-backup.env eingerichtet."
    if confirm "Back up now?" "Jetzt sichern?" yes; then as_root systemctl start homejam-backup.service; ok "Done" "Fertig"; fi
    return
  fi
  if ! have restic; then
    if ! confirm "restic is missing. Install it now?" "restic fehlt. Jetzt installieren?" yes || ! install_package restic; then die "Install restic first: https://restic.net" "Installiere zuerst restic: https://restic.net"; fi
  fi
  say "The place can be a folder on another disk (/mnt/backup/homejam) or another computer (rest:http://host:8000/homejam/, sftp:user@host:/homejam)." "Das Ziel kann ein Ordner auf einer anderen Platte sein (/mnt/backup/homejam) oder ein anderer Rechner (rest:http://host:8000/homejam/, sftp:user@host:/homejam)."
  ask RESTIC_REPOSITORY "Place of the backups" "Ziel der Backups"
  repository=$REPLY_VALUE
  [[ -n $repository ]] || die "Without a place there is no backup." "Ohne Ziel gibt es kein Backup."
  if [[ $repository == rest:* ]] && ! $YES; then
    ask REST_USER "User of the rest-server (empty: none)" "Benutzer des rest-servers (leer: keiner)"
    user=$REPLY_VALUE
    if [[ -n $user ]]; then ask_secret REST_PASSWORD "Its password" "Sein Passwort"; password=$REPLY_VALUE; fi
  fi
  data=$(absolute "$(data_folder)")
  as_root sh -c 'umask 077; [ -s /etc/homejam-backup.pass ] || cat >/etc/homejam-backup.pass' < <(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
  {
    printf 'RESTIC_REPOSITORY=%s\nRESTIC_PASSWORD_FILE=/etc/homejam-backup.pass\nHOMEJAM_DATA=%s\n' "$repository" "$data"
    if [[ -n $user ]]; then printf 'RESTIC_REST_USERNAME=%s\nRESTIC_REST_PASSWORD=%s\n' "$user" "$password"; fi
  } | as_root sh -c 'umask 077; cat >/etc/homejam-backup.env.new'
  # One that exists already is used, with its password.
  if ! as_root sh -c 'set -a; . /etc/homejam-backup.env.new; restic cat config >/dev/null 2>&1 || restic init'; then
    as_root rm /etc/homejam-backup.env.new
    die "restic cannot use $repository, see above." "restic kann $repository nicht benutzen, siehe oben."
  fi
  sed "s#/opt/homejam#$PWD#g" docker/systemd/homejam-backup.service | as_root tee /etc/systemd/system/homejam-backup.service >/dev/null
  as_root cp docker/systemd/homejam-backup.timer /etc/systemd/system/
  # Last: this file means that everything is there.
  as_root mv /etc/homejam-backup.env.new /etc/homejam-backup.env
  as_root systemctl daemon-reload
  say "The first backup runs, with much music it takes a while …" "Das erste Backup läuft, mit viel Musik dauert es …"
  as_root systemctl start homejam-backup.service || die "It did not work: sudo journalctl -u homejam-backup" "Das hat nicht geklappt: sudo journalctl -u homejam-backup"
  as_root systemctl enable --now homejam-backup.timer
  ok "Homejam is backed up every night" "Homejam wird jede Nacht gesichert"
  warn "Without this password nobody can read the backup. Store it somewhere else:" "Ohne dieses Passwort kann niemand das Backup lesen. Bewahre es woanders auf:"
  printf '\n    %s\n\n' "$(as_root cat /etc/homejam-backup.pass)"
}

cmd_restore() {
  local file=${1:-} folder old secret
  [[ -n $file ]] || die "Usage: ./setup.sh restore FILE" "Aufruf: ./setup.sh restore DATEI"
  need_docker
  tar -tf "$file" data/backups/latest.db .env >/dev/null 2>&1 || die "This is no backup of setup.sh: $file" "Das ist kein Backup von setup.sh: $file"
  title "Restore" "Zurückholen"
  tar -xOf "$file" .env >"$TMP/env"
  if [[ ! -f .env ]]; then
    (umask 077; cp "$TMP/env" .env)
    # On a new computer the data goes next to these files.
    env_set HOMEJAM_DATA ""
  fi
  has_server || add_part compose.yaml
  folder=$(absolute "$(data_folder)")
  get_images missing
  if [[ -d $folder && -n $(in_data 0:0 'ls -A /data' </dev/null) ]]; then
    old=$folder.before-$(date +%Y-%m-%d-%H%M%S)
    $YES || confirm "The present data goes to $old. Go on?" "Die jetzigen Daten kommen nach $old. Weiter?" no || exit 1
    dc stop homejam
    mv "$folder" "$old" 2>/dev/null || as_root mv "$folder" "$old" || die "$folder cannot be renamed. If it is a disk of its own, empty it by hand." "$folder lässt sich nicht umbenennen. Ist es eine eigene Platte, leere sie von Hand."
  fi
  make_folder "$folder"
  say "Unpacking …" "Packe aus …"
  in_data 0:0 "tar -xf - -C /data --strip-components=1 data && cp /data/backups/latest.db /data/homejam.db && chown -R $APP_ID:$APP_ID /data && chmod 700 /data && chmod 600 /data/homejam.db" <"$file"
  # The tokens of bridges and analyzers count only with the secret they were made with.
  secret=$(sed -n 's/^SESSION_SECRET=//p' "$TMP/env" | tail -n 1)
  env_set SESSION_SECRET "$secret"
  start
  wait_for_server
  ok "The music is back" "Die Musik ist wieder da"
  say "Is the address different on this computer? Then: ./setup.sh server" "Ist die Adresse auf diesem Rechner anders? Dann: ./setup.sh server"
}

cmd_remove() {
  need_installation
  title "Remove" "Entfernen"
  $YES || confirm "Stop and remove all containers of Homejam here? The music stays." "Alle Container von Homejam hier stoppen und entfernen? Die Musik bleibt." no || return 0
  dc down --remove-orphans
  ok "Removed" "Entfernt"
  if has_server; then say "The data is still in $(absolute "$(data_folder)"), the settings are in $PWD/.env. To delete them, delete the folders." "Die Daten liegen noch in $(absolute "$(data_folder)"), die Einstellungen in $PWD/.env. Zum Löschen lösche die Ordner."; fi
}

cmd_help() {
  if $GERMAN; then
    cat <<'EOF'
Aufruf: ./setup.sh [Befehl] [--yes] [--build] [--lang en|de]

  (ohne)                Menü
  server                Server einrichten oder ändern: Adresse, HTTPS, Ordner, Import, Grenzen
  bridge                Lautsprecher zu Hause: Chromecast, Sonos, DLNA, Snapcast, Soundkarte
  analyzer              Suche nach Klang
  apps [computer|android|iphone|invite]
  invite                Einladungslink für ein weiteres Konto
  link                  Link für das erste Konto

  status | logs [Teil] | start | stop | restart
  update                neue Version
  backup [now|nightly]  Backup, einmal oder jede Nacht
  restore DATEI         ein Backup zurückholen, auch auf einem neuen Rechner
  remove                Container entfernen, die Musik bleibt

  --yes                 keine Fragen: Vorgaben und Umgebungsvariablen
  --build               Images hier bauen statt laden (im Klon des Repositorys)

Jede Antwort geht auch als Umgebungsvariable, zum Beispiel:
  ACCESS=caddy PUBLIC_URL=music.example.com ./setup.sh server --yes
  SERVER_URL=music.example.com BRIDGE_TOKEN=bb_… ./setup.sh bridge --yes
ACCESS ist local, tailscale, caddy, traefik, proxy oder host. Alle Variablen: docs/server.md
EOF
  else
    cat <<'EOF'
Usage: ./setup.sh [command] [--yes] [--build] [--lang en|de]

  (none)                menu
  server                set up or change the server: address, HTTPS, folder, import, limits
  bridge                speakers at home: Chromecast, Sonos, DLNA, Snapcast, sound card
  analyzer              search by sound
  apps [computer|android|iphone|invite]
  invite                invite link for another account
  link                  link for the first account

  status | logs [part] | start | stop | restart
  update                new version
  backup [now|nightly]  backup, once or every night
  restore FILE          bring back a backup, also on a new computer
  remove                remove the containers, the music stays

  --yes                 no questions: defaults and environment variables
  --build               build the images here instead of loading them (in a clone of the repository)

Every answer can also be an environment variable, for example:
  ACCESS=caddy PUBLIC_URL=music.example.com ./setup.sh server --yes
  SERVER_URL=music.example.com BRIDGE_TOKEN=bb_… ./setup.sh bridge --yes
ACCESS is local, tailscale, caddy, traefik, proxy or host. All variables: docs/server.md
EOF
  fi
}

cmd_menu() {
  local file
  title "Homejam" "Homejam"
  if [[ -z $(env_get COMPOSE_FILE) ]]; then
    say "What should this computer do?" "Was soll dieser Rechner machen?"
    choose server \
      server "Run the server, with everything you like" "Den Server betreiben, mit allem, was du magst" \
      bridge "Play on speakers at home, the server is elsewhere" "Auf Lautsprechern zu Hause spielen, der Server ist woanders" \
      analyzer "Analyze songs for the search by sound, the server is elsewhere" "Songs für die Suche nach Klang analysieren, der Server ist woanders" \
      apps "Just use Homejam: apps for computer and phone" "Homejam nur benutzen: Apps für Rechner und Handy" \
      restore "Bring back a backup" "Ein Backup zurückholen"
  else
    choose status \
      status "Status" "Status" \
      update "Update" "Update" \
      server "Server: set up or change" "Server: einrichten oder ändern" \
      bridge "Speakers (bridge)" "Lautsprecher (Bridge)" \
      analyzer "Search by sound (analyzer)" "Suche nach Klang (Analyzer)" \
      apps "Apps and invites" "Apps und Einladungen" \
      backup "Backup" "Backup" \
      restore "Bring back a backup" "Ein Backup zurückholen" \
      logs "Logs" "Logs" \
      restart "Restart" "Neu starten" \
      stop "Stop" "Stoppen" \
      remove "Remove" "Entfernen"
  fi
  if [[ $REPLY_VALUE == restore ]]; then
    ask RESTORE_FILE "File of the backup" "Datei des Backups"
    file=${REPLY_VALUE/#\~/$HOME}
    run restore "$file"
  else
    run "$REPLY_VALUE"
  fi
}

run() {
  local command=$1
  shift
  case $command in
    menu) cmd_menu ;;
    server) cmd_server ;;
    bridge) cmd_bridge ;;
    analyzer) cmd_analyzer ;;
    apps) cmd_apps "$@" ;;
    invite) cmd_invite ;;
    link) cmd_link ;;
    status) cmd_status ;;
    logs) cmd_logs "$@" ;;
    update) cmd_update ;;
    update-images) cmd_update_images ;;
    backup) cmd_backup "$@" ;;
    restore) cmd_restore "$@" ;;
    remove) cmd_remove ;;
    start) need_installation; start; if has_server; then wait_for_server; fi ;;
    stop | restart) need_installation; dc "$command" ;;
    *) die "Unknown command: $command. See ./setup.sh help" "Unbekannter Befehl: $command. Siehe ./setup.sh help" ;;
  esac
}

main() {
  local arguments="" number=0
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-}}} in de*) GERMAN=true ;; esac
  colors
  # Options may stand anywhere; the rest keeps its order.
  number=$#
  while ((number > 0)); do
    case $1 in
      -y | --yes) YES=true ;;
      --build) BUILD=true ;;
      --lang) if [[ ${2:-} == de ]]; then GERMAN=true; else GERMAN=false; fi; shift; number=$((number - 1)) ;;
      -h | --help) arguments=help ;;
      *) set -- "$@" "$1" ;;
    esac
    shift
    number=$((number - 1))
  done
  if [[ $arguments == help || ${1:-} == help ]]; then cmd_help; return; fi
  have curl || die "curl is missing, install it first." "curl fehlt, installiere es zuerst."

  # Questions go to the terminal, also with `curl … | bash`.
  if [[ ! -t 0 ]] && { : </dev/tty; } 2>/dev/null; then exec 3</dev/tty; else exec 3<&0; fi
  TMP=$(mktemp -d)
  trap finish EXIT
  : >"$TMP/headers"
  : >"$TMP/connection"
  take_answers
  # A relative path in the arguments means the folder the user is in.
  if [[ ${1:-} == restore && -n ${2:-} && $2 != /* ]]; then set -- restore "$PWD/$2"; fi
  find_folder
  adopt_env
  if [[ $# -eq 0 ]]; then run menu; else run "$@"; fi
}

# In braces, so that bash has read everything before an update replaces this file.
{ main "$@"; exit; }
