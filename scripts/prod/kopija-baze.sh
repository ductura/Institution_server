#!/usr/bin/env bash
# Produkcija, korak 14 iz docs/PRODUKCIJA.md: logička kopija glavne baze i baze zapisa izvan Rendera
# (pg_dump, custom format) i proba povrata u lokalnu praznu bazu s usporedbom broja redaka.
# Pokreće operater sam, na svom računalu. URL-ovi su samo u okolini ljuske, nikad u repou, argumentima
# skripte ni ispisu (greške alata prolaze kroz filter koji URL, lozinku i host zamjenjuje s ***).
#
#   export PROD_MAIN_OWNER_URL='postgres://...'          # External Database URL vlasnika glavne baze (ductura)
#   export PROD_LOGS_OWNER_URL='postgres://...'          # External Database URL vlasnika baze zapisa (ductus_logs)
#   export KOPIJA_LOKALNI_URL='postgres://postgres@localhost:5432/postgres'   # superuser LOKALNOG PostgreSQL-a (17)
#   bash scripts/prod/kopija-baze.sh [--bez-probe] [--glavna | --zapisi]
#
# Što radi, za svaku bazu:
#   1. pg_dump --format=custom u mapu KOPIJA_MAPA (zadano ~/ductura-kopije, prava 700; datoteke 600), uz SHA-256.
#   2. Prije i poslije dumpa broji retke svake tablice u izvoru (pod row_security=off; tablicu koju uloga zbog RLS-a
#      ne smije brojati preskače i javlja).
#   3. Proba: stvara PRAZNU privremenu bazu kopija_proba_* na LOKALNOM poslužitelju, pg_restore --no-owner
#      --exit-on-error, broji retke vraćenih tablica i uspoređuje (vraćeno mora biti između brojeva prije i poslije
#      dumpa, jer izvor živi), pa privremenu bazu briše (i uloge koje je sama stvorila).
# Izlaz 0 samo ako su dump i proba prošli bez razlike. Proba se odbija ako KOPIJA_LOKALNI_URL nije lokalni host.
# Kopija sadrži stvarne podatke: nije šifrirana, ne ide u repo; izvanrenderski prijenos (S3) nije dio skripte.
# Ako se skripta i docs/PRODUKCIJA.md razlikuju, vrijedi dokument; uskladi ih u istom PR-u.
set -euo pipefail
umask 077

PROBA=1
GLAVNA=1
ZAPISI=1
while [ $# -gt 0 ]; do
  case "$1" in
    --bez-probe) PROBA=0 ;;
    --glavna) ZAPISI=0 ;;
    --zapisi) GLAVNA=0 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Nepoznata opcija: $1" >&2; exit 2 ;;
  esac
  shift
done

command -v pg_dump >/dev/null && command -v pg_restore >/dev/null && command -v psql >/dev/null \
  || { echo "Trebaju pg_dump, pg_restore i psql (17 ili noviji) u PATH-u." >&2; exit 1; }
[ "$GLAVNA" = 0 ] || : "${PROD_MAIN_OWNER_URL:?PROD_MAIN_OWNER_URL nije postavljen}"
[ "$ZAPISI" = 0 ] || : "${PROD_LOGS_OWNER_URL:?PROD_LOGS_OWNER_URL nije postavljen}"
[ "$PROBA" = 0 ] || : "${KOPIJA_LOKALNI_URL:?KOPIJA_LOKALNI_URL nije postavljen (ili zadaj --bez-probe)}"

MAPA="${KOPIJA_MAPA:-$HOME/ductura-kopije}"
mkdir -p "$MAPA"
chmod 700 "$MAPA" 2>/dev/null || true
OZNAKA=$(date -u +%Y%m%dT%H%M%SZ)

# --- skrivanje URL-ova u ispisu grešaka ---
lozinka_iz() { printf '%s' "$1" | sed -nE 's|^[a-z]+://[^:/@]*:([^@]*)@.*|\1|p'; }
host_iz() { printf '%s' "$1" | sed -E 's|^[a-z]+://([^@/]*@)?||; s|[/:?].*$||'; }
KOPIJA_SKRIVENO=""
for u in "${PROD_MAIN_OWNER_URL:-}" "${PROD_LOGS_OWNER_URL:-}"; do
  [ -n "$u" ] || continue
  KOPIJA_SKRIVENO+="$u"$'\n'"$(lozinka_iz "$u")"$'\n'"$(host_iz "$u")"$'\n'
done
export KOPIJA_SKRIVENO
sakrij() {
  awk 'BEGIN { n = split(ENVIRON["KOPIJA_SKRIVENO"], s, "\n") }
       { for (i = 1; i <= n; i++) if (length(s[i]) > 3) while ((j = index($0, s[i])) > 0) $0 = substr($0, 1, j - 1) "***" substr($0, j + length(s[i])); print }'
}

# --- pomoćne ---
glavna_verzija() { printf '%s' "$1" | sed -E 's/[^0-9].*//'; }

url_baze() { # $1 URL poslužitelja, $2 ime baze: isti URL s drugom bazom
  local osnova=$1 upit=""
  case "$1" in *\?*) osnova=${1%%\?*}; upit="?${1#*\?}" ;; esac
  printf '%s/%s%s' "${osnova%/*}" "$2" "$upit"
}

lokalni_host() { # uspješno samo za localhost, 127.0.0.1, ::1
  case "$(host_iz "$1")" in localhost|127.0.0.1|'[::1]') return 0 ;; *) return 1 ;; esac
}

popis_tablica() { # $1 URL: schema.tablica svih korisničkih tablica (bez particija)
  psql "$1" -qAt -v ON_ERROR_STOP=1 -c "SELECT format('%I.%I', n.nspname, c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
   ORDER BY 1" | tr -d '\r'
}

broji() { # $1 URL, $2 datoteka s popisom tablica, $3 izlaz "tablica|broj"; preskače tablice koje se ne smiju brojati
  { echo "SET row_security = off;"
    while IFS= read -r t; do
      [ -n "$t" ] && printf "SELECT '%s' || '|' || count(*) FROM %s;\n" "$t" "$t"
    done < "$2"; } | psql "$1" -qAt -v ON_ERROR_STOP=0 2>/dev/null | tr -d '\r' | grep '|' > "$3" || true
}

if [ "$PROBA" = 1 ]; then
  lokalni_host "$KOPIJA_LOKALNI_URL" || { echo "KOPIJA_LOKALNI_URL nije lokalni host (localhost, 127.0.0.1, ::1); proba se odbija, ništa nije dumpano." >&2; exit 1; }
fi

PROBLEMI=0
PROBA_IME=""
PROBA_LOKALNA=""
PROBA_ULOGE=""
# Privremena lokalna baza i uloge koje je skripta sama stvorila brišu se uvijek, i pri prekidu.
ocisti_probu() {
  local r
  if [ -n "$PROBA_IME" ]; then
    psql "$PROBA_LOKALNA" -qAt -c "DROP DATABASE IF EXISTS $PROBA_IME WITH (FORCE)" >/dev/null 2>&1 || true
    for r in $PROBA_ULOGE; do psql "$PROBA_LOKALNA" -qAt -c "DROP ROLE IF EXISTS \"$r\"" >/dev/null 2>&1 || true; done
  fi
  PROBA_IME=""; PROBA_ULOGE=""
}
trap ocisti_probu EXIT
neuspjeh() { echo "NEUSPJEH: $*" >&2; PROBLEMI=$((PROBLEMI + 1)); }

kopiraj_i_provjeri() { # $1 naziv (glavna|zapisi), $2 URL izvora
  local naziv=$1 url=$2 datoteka tbl pre posle vraceno t a b c status razlike=0 preskoceno=0 ukupno=0
  datoteka="$MAPA/$naziv-$OZNAKA.dump"
  echo
  echo "== $naziv =="
  local server_ver klijent_ver
  server_ver=$(psql "$url" -qAt -c "SHOW server_version_num" 2> >(sakrij >&2) | tr -d '\r') || { neuspjeh "$naziv: spajanje na izvor nije uspjelo"; return; }
  klijent_ver=$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')
  if [ "$klijent_ver" -lt "$((server_ver / 10000))" ]; then
    neuspjeh "$naziv: pg_dump $klijent_ver je stariji od poslužitelja $((server_ver / 10000))"; return
  fi

  # pg_dump radi s row_security=off i pada na tablici s prisilnim RLS-om (FORCE) ako uloga nije superuser ni BYPASSRLS.
  local rls
  rls=$(psql "$url" -qAt -c "SELECT (rolsuper OR rolbypassrls)::text || '|' || (SELECT count(*) FROM pg_class WHERE relforcerowsecurity)
    FROM pg_roles WHERE rolname = current_user" 2> >(sakrij >&2) | tr -d '\r') || { neuspjeh "$naziv: provjera uloge nije uspjela"; return; }
  if [ "${rls%%|*}" != "true" ] && [ "${rls##*|}" -gt 0 ]; then
    neuspjeh "$naziv: baza ima ${rls##*|} tablica s prisilnim RLS-om, a uloga iz URL-a nije superuser ni BYPASSRLS, pa pg_dump ne može čitati te tablice. Treba URL uloge s BYPASSRLS (na Renderu vlasnik baze nema BYPASSRLS: vidi docs/PRODUKCIJA.md, korak 14)"
    return
  fi

  tbl=$(mktemp); pre=$(mktemp); posle=$(mktemp); vraceno=$(mktemp)
  popis_tablica "$url" > "$tbl" 2> >(sakrij >&2)
  [ -s "$tbl" ] || { neuspjeh "$naziv: izvor nema nijednu tablicu"; return; }
  broji "$url" "$tbl" "$pre"

  echo "pg_dump u $datoteka ..."
  pg_dump --dbname="$url" --format=custom --compress=6 --no-password --file="$datoteka" 2> >(sakrij >&2) \
    || { neuspjeh "$naziv: pg_dump nije uspio"; rm -f "$datoteka"; return; }
  chmod 600 "$datoteka" 2>/dev/null || true
  pg_restore --list "$datoteka" >/dev/null || { neuspjeh "$naziv: dump se ne može pročitati (pg_restore --list)"; return; }
  ( cd "$MAPA" && sha256sum "$(basename "$datoteka")" > "$(basename "$datoteka").sha256" )
  echo "dump: $(wc -c < "$datoteka" | tr -d ' ') bajtova, $(wc -l < "$tbl" | tr -d ' ') tablica, SHA-256 u $(basename "$datoteka").sha256"
  broji "$url" "$tbl" "$posle"

  [ "$PROBA" = 1 ] || { echo "proba povrata preskočena (--bez-probe)"; rm -f "$tbl" "$pre" "$posle" "$vraceno"; return; }

  # --- proba povrata u lokalnu praznu bazu ---
  local lokalna probni
  lokalna=$KOPIJA_LOKALNI_URL
  lokalni_host "$lokalna" || { neuspjeh "KOPIJA_LOKALNI_URL nije lokalni host (localhost, 127.0.0.1, ::1); proba se odbija"; return; }
  [ "$lokalna" != "$url" ] || { neuspjeh "lokalni URL je isti kao izvor"; return; }
  PROBA_IME="kopija_proba_${naziv}_$$"
  PROBA_LOKALNA=$lokalna
  probni=$(url_baze "$lokalna" "$PROBA_IME")
  psql "$lokalna" -qAt -v ON_ERROR_STOP=1 -c "CREATE DATABASE $PROBA_IME" >/dev/null \
    || { PROBA_IME=""; neuspjeh "$naziv: ne mogu stvoriti privremenu bazu lokalno"; return; }

  # Uloge iz ACL-ova i pravila u dumpu moraju postojati lokalno; nedostajuće se stvaraju kao NOLOGIN i kasnije brišu.
  local imena ime
  imena=$(pg_restore --schema-only --file=- "$datoteka" 2>/dev/null \
    | grep -oE '(OWNER TO|[[:space:]]TO|[[:space:]]FROM|FOR ROLE)[[:space:]]+"?[a-z_][a-z0-9_]*"?' \
    | sed -E 's/^.*[[:space:]]"?//; s/"$//' | grep -vE '^(public|current_user|session_user|current_role|pg_.*)$' | sort -u || true)
  for ime in $imena; do
    if [ "$(psql "$lokalna" -qAt -c "SELECT count(*) FROM pg_roles WHERE rolname = '$ime'" | tr -d '\r')" = 0 ]; then
      psql "$lokalna" -qAt -v ON_ERROR_STOP=1 -c "CREATE ROLE \"$ime\" NOLOGIN" >/dev/null && PROBA_ULOGE="$PROBA_ULOGE $ime"
    fi
  done

  echo "pg_restore u praznu lokalnu bazu $PROBA_IME ..."
  pg_restore --dbname="$probni" --no-owner --exit-on-error "$datoteka" \
    || { neuspjeh "$naziv: pg_restore nije uspio"; return; }
  # Statistika i particije na kraju: popis vraćenih tablica mora biti jednak popisu izvora.
  local vraceni; vraceni=$(mktemp)
  popis_tablica "$probni" > "$vraceni"
  if ! diff -q "$tbl" "$vraceni" >/dev/null; then
    neuspjeh "$naziv: popis tablica nakon povrata nije isti kao u izvoru"
    rm -f "$vraceni"; return
  fi
  rm -f "$vraceni"
  broji "$probni" "$tbl" "$vraceno"

  # Usporedba: brojevi prije i poslije dumpa daju raspon u kojem vraćeni broj mora biti.
  while IFS= read -r t; do
    ukupno=$((ukupno + 1))
    a=$(grep -F "$t|" "$pre" | head -1 | cut -d'|' -f2)
    b=$(grep -F "$t|" "$posle" | head -1 | cut -d'|' -f2)
    c=$(grep -F "$t|" "$vraceno" | head -1 | cut -d'|' -f2)
    if [ -z "$a" ] || [ -z "$b" ]; then
      preskoceno=$((preskoceno + 1)); status="preskočeno (izvor ne dopušta brojanje, RLS)"
    elif [ -z "$c" ]; then
      razlike=$((razlike + 1)); status="NEMA brojanja u vraćenoj bazi"
    else
      local lo=$a hi=$b
      [ "$a" -le "$b" ] || { lo=$b; hi=$a; }
      if [ "$c" -ge "$lo" ] && [ "$c" -le "$hi" ]; then status="ok"; else razlike=$((razlike + 1)); status="RAZLIKA"; fi
    fi
    if [ "$status" != "ok" ] || [ "${KOPIJA_PODROBNO:-0}" = 1 ]; then
      echo "  $t: izvor prije=${a:-?} poslije=${b:-?} vraćeno=${c:-?} $status"
    fi
  done < "$tbl"
  echo "usporedba: $ukupno tablica, $razlike razlika, $preskoceno preskočeno"
  [ "$razlike" = 0 ] || neuspjeh "$naziv: broj redaka se razlikuje u $razlike tablica"
  [ "$preskoceno" -lt "$ukupno" ] || neuspjeh "$naziv: nijedna tablica nije mogla biti uspoređena (RLS); proba nije dokaz"
  rm -f "$tbl" "$pre" "$posle" "$vraceno"
}

[ "$GLAVNA" = 0 ] || { kopiraj_i_provjeri glavna "$PROD_MAIN_OWNER_URL"; ocisti_probu; }
[ "$ZAPISI" = 0 ] || { kopiraj_i_provjeri zapisi "$PROD_LOGS_OWNER_URL"; ocisti_probu; }

echo
if [ "$PROBLEMI" = 0 ]; then echo "GOTOVO: kopije u $MAPA"; else echo "NEUSPJEH: $PROBLEMI problema (vidi gore)" >&2; exit 1; fi
