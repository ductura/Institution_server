#!/usr/bin/env bash
# Prijenos jedne baze između dva PostgreSQL poslužitelja (Render → Neon, za povrat Neon → Render):
# pg_dump s izvora, pg_restore u novu bazu <ime>_prijenos na odredištu i usporedba s izvorom.
# Pokreće samo Daniel (docs/DEPLOY.md, „Baza na Neonu”); agent to nikad ne radi.
#
#   bash scripts/neon/prenesi-bazu.sh main|logs|legal
#
# Adrese se unose skriveno ili dolaze iz okoline: PRIJENOS_IZVOR_URL i PRIJENOS_ODREDISTE_URL, obje kao
# vlasnik baze, s istim imenom baze (ductura, ductus_logs, ductus_legal). Obje su DIREKTNE: poolana adresa
# (host s "-pooler" ili port 6432) se odbija.
#
# Što NE radi: ne mijenja podatke izvora, ne briše i ne prepisuje postojeću bazu na odredištu i ne
# preimenuje baze (naredbe za zamjenu ispiše na kraju). Na obje strane vlasniku privremeno daje članstvo u
# ulogama koje posjeduju tablice i na kraju ga oduzima, i nakon greške.
set -euo pipefail
umask 077
# Git Bash inače putanje i vrijednosti koje počinju s / pretvara prije psql.exe (kao scripts/staging/baze.sh).
export MSYS2_ENV_CONV_EXCL='PRIJENOS_IZVOR_URL;PRIJENOS_ODREDISTE_URL'

stani() { echo "STOP: $*" >&2; exit 1; }

# Vlasničke uloge: posjeduju tablice i funkcije, a migrator ih smije dodijeliti (samo glavna baza ih ima).
case "${1:-}" in
  main) BAZA=ductura MIGRATOR=ductus_migrator VLASNICKE="ductus_identity, ductus_evidence, ductus_queue";;
  logs) BAZA=ductus_logs MIGRATOR=ductus_logs_migrator VLASNICKE="";;
  legal) BAZA=ductus_legal MIGRATOR=ductus_legal_migrator VLASNICKE="";;
  *) echo "Upotreba: bash scripts/neon/prenesi-bazu.sh main|logs|legal" >&2; exit 2;;
esac
NOVA="${BAZA}_prijenos"

for alat in psql pg_dump pg_restore; do command -v "$alat" >/dev/null || stani "nema $alat u PATH-u"; done

procitaj() { # $1 varijabla, $2 upit
  local v="${!1:-}"
  if [ -z "$v" ]; then read -rsp "$2: " v; echo; fi
  # Lozinka nikad ne ide u argumente procesa ni u poruku: adresa se rastavlja, a lozinka ide kroz PGPASSWORD.
  [[ "$v" =~ ^postgres(ql)?://([^:/@?#]+):([^@/?#]+)@([^:/@?#]+)(:([0-9]+))?/([A-Za-z0-9_]+)(\?sslmode=([a-z-]+)(\&channel_binding=[a-z]+)?)?$ ]] \
    || stani "$1 nije oblika postgres://korisnik:lozinka@host[:port]/baza?sslmode=require"
  local host="${BASH_REMATCH[4]}" port="${BASH_REMATCH[6]:-5432}" ime="${BASH_REMATCH[7]}" ssl="${BASH_REMATCH[9]:-require}"
  case "$host" in *-pooler.*|*-pooler) stani "$1 je poolana adresa (-pooler); treba direktna";; esac
  [ "$port" != 6432 ] || stani "$1 je poolana adresa (port 6432); treba direktna"
  [ "$ime" = "$BAZA" ] || stani "$1 pokazuje na bazu $ime, a očekuje se $BAZA"
  case "$ssl:$host" in require:*|verify-full:*|*:127.0.0.1|*:localhost) ;; *) stani "$1 mora imati sslmode=require";; esac
  # %XX iz adrese u znak; obrnuta kosa crta koja je već u lozinci ostaje kakva je.
  local lozinka="${BASH_REMATCH[3]//\\/\\\\}"
  lozinka="${lozinka//\%/\\x}"
  printf -v "$3" '%s' "host=$host port=$port user=${BASH_REMATCH[2]} sslmode=$ssl"
  printf -v "$4" '%b' "$lozinka"
}
procitaj PRIJENOS_IZVOR_URL "Direktna adresa IZVORA, baza $BAZA, kao vlasnik" IZVOR IZVOR_LOZINKA
procitaj PRIJENOS_ODREDISTE_URL "Direktna adresa ODREDIŠTA, baza $BAZA, kao vlasnik" ODREDISTE ODREDISTE_LOZINKA
unset PRIJENOS_IZVOR_URL PRIJENOS_ODREDISTE_URL
[ "${IZVOR% user=*}" != "${ODREDISTE% user=*}" ] || stani "izvor i odredište su isti poslužitelj"

na_izvoru() { PGPASSWORD="$IZVOR_LOZINKA" "$@"; }
na_odredistu() { PGPASSWORD="$ODREDISTE_LOZINKA" "$@"; }
izvor() { na_izvoru psql "$IZVOR dbname=$BAZA" -X -v ON_ERROR_STOP=1 -qAt "$@"; }
odrediste() { local baza=$1; shift; na_odredistu psql "$ODREDISTE dbname=$baza" -X -v ON_ERROR_STOP=1 -qAt "$@"; }

echo "== 1. Provjere (ništa se ne mijenja)"
VERZIJE_SQL="SELECT coalesce(string_agg(version, ',' ORDER BY version), '') FROM public.schema_migrations"
GLAVNA_SQL="SELECT current_setting('server_version_num')::int / 10000"
glavna=$(izvor -c "$GLAVNA_SQL")
[ "$glavna" -le "$(odrediste "$BAZA" -c "$GLAVNA_SQL")" ] || stani "odredište ima stariji PostgreSQL od izvora"
klijent=$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')
[ "$klijent" -ge "$(odrediste "$BAZA" -c "$GLAVNA_SQL")" ] || stani "pg_dump je verzija $klijent, starija od poslužitelja"
[ "$(izvor -c "SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user")" = t ] \
  || stani "vlasnik izvora nema BYPASSRLS, pa pg_dump ne može pročitati tablice s RLS-om (docs/DEPLOY.md, „Kad prijenos nije moguć”)"
# Uloge ne putuju u kopiji: odredište ih dobiva migracijama istog commita (docs/DEPLOY.md, korak 2).
[ "$(odrediste "$BAZA" -c "SELECT count(*) FROM pg_roles WHERE rolname = '$MIGRATOR'")" = 1 ] \
  || stani "na odredištu nema uloge $MIGRATOR; prvo postavi uloge i migracije (docs/DEPLOY.md, korak 2)"
[ "$(izvor -c "$VERZIJE_SQL")" = "$(odrediste "$BAZA" -c "$VERZIJE_SQL")" ] \
  || stani "izvor i odredište nemaju iste migracije; migriraj odredište s commita koji je na izvoru"
[ "$(odrediste "$BAZA" -c "SELECT count(*) FROM pg_database WHERE datname = '$NOVA'")" = 0 ] \
  || stani "baza $NOVA već postoji na odredištu; pregledaj je i ukloni ručno pa ponovi"

# Promjena postojećeg retka ne mijenja broj redaka, pa se za vrijeme kopije nitko drugi ne smije ni spojiti
# (nadzorne prijave dobavljača, superuseri, ne broje se).
nitko_spojen() {
  local tko
  tko=$(izvor -c "SELECT coalesce(string_agg(DISTINCT a.usename, ', '), '') FROM pg_stat_activity a JOIN pg_roles r ON r.oid = a.usesysid
    WHERE a.datname = '$BAZA' AND a.pid <> pg_backend_pid() AND NOT r.rolsuper")
  [ -z "$tko" ] || stani "na izvoru su spojene prijave: $tko; zaustavi web, worker i cron usluge pa ponovi"
}
nitko_spojen

RADNO=$(mktemp -d)
IZVOR_CLANSTVO=0 ODREDISTE_CLANSTVO=0
clanstvo() { # $1 GRANT ... TO | REVOKE ... FROM
  if [ "$1" = daj ]; then
    printf 'SET ROLE %s; GRANT %s TO SESSION_USER WITH INHERIT TRUE, SET TRUE;' "$MIGRATOR" "$VLASNICKE"
  else
    printf 'SET ROLE %s; REVOKE %s FROM SESSION_USER;' "$MIGRATOR" "$VLASNICKE"
  fi
}
pocisti() {
  local kod=$?
  # Kopija nije šifrirana: ne smije ostati na disku.
  rm -rf "$RADNO"
  if [ "$IZVOR_CLANSTVO" = 1 ]; then izvor -c "$(clanstvo oduzmi)" || echo "UPOZORENJE: na izvoru ručno oduzmi članstvo: $(clanstvo oduzmi)" >&2; fi
  if [ "$ODREDISTE_CLANSTVO" = 1 ]; then odrediste "$BAZA" -c "$(clanstvo oduzmi)" || echo "UPOZORENJE: na odredištu ručno oduzmi članstvo: $(clanstvo oduzmi)" >&2; fi
  exit "$kod"
}
trap pocisti EXIT
if [ -n "$VLASNICKE" ]; then
  IZVOR_CLANSTVO=1; izvor -c "$(clanstvo daj)"
  ODREDISTE_CLANSTVO=1; odrediste "$BAZA" -c "$(clanstvo daj)"
fi

# Točan broj redaka svake tablice i stanje svake sekvence, jedan redak po objektu.
BROJ_SQL="SELECT coalesce(string_agg(format('SELECT %L, count(*)::text FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname), ' UNION ALL '), 'SELECT 1 WHERE false') || ' ORDER BY 1'
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'"
SEKVENCE_SQL="SELECT schemaname || '.' || sequencename, last_value FROM pg_sequences ORDER BY 1"
stanje() { local upit; upit=$("$@" -c "$BROJ_SQL"); "$@" -c "$upit" -c "$SEKVENCE_SQL"; }

echo "== 2. Kopija izvora"
stanje izvor > "$RADNO/izvor-prije"
na_izvoru pg_dump --format=custom --no-password --file="$RADNO/baza.dump" "$IZVOR dbname=$BAZA"
nitko_spojen
stanje izvor > "$RADNO/izvor"
cmp -s "$RADNO/izvor-prije" "$RADNO/izvor" \
  || stani "izvor se mijenjao za vrijeme kopije: zaustavi web, worker i cron usluge pa ponovi"

echo "== 3. Nova baza $NOVA na odredištu"
odrediste "$BAZA" -c "CREATE DATABASE $NOVA TEMPLATE template0 ENCODING 'UTF8'"
odrediste "$NOVA" -c "DO \$\$ BEGIN
    IF (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public') <> 'pg_database_owner' THEN
      ALTER SCHEMA public OWNER TO pg_database_owner;
    END IF;
  END \$\$" -c "ALTER DATABASE $NOVA OWNER TO $MIGRATOR"

# ALTER ... OWNER TO traži da novi vlasnik ima CREATE na shemi, a pg_restore prava na sheme vraća tek na
# kraju. Zato prvo idu sheme, zatim privremeni CREATE, ostatak, i oduzimanje tog prava.
pg_restore --list "$RADNO/baza.dump" > "$RADNO/popis"
grep -E '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - ' "$RADNO/popis" > "$RADNO/sheme" || true
grep -vxFf "$RADNO/sheme" "$RADNO/popis" > "$RADNO/ostalo"
vrati() { na_odredistu pg_restore --exit-on-error --single-transaction --no-password --use-list="$1" --dbname="$ODREDISTE dbname=$NOVA" "$RADNO/baza.dump"; }
pravo_sheme() { # $1 GRANT|REVOKE, $2 TO|FROM
  local naredbe
  naredbe=$(odrediste "$NOVA" -c "SELECT format('$1 CREATE ON SCHEMA %I $2 $VLASNICKE;', nspname) FROM pg_namespace WHERE nspowner = '$MIGRATOR'::regrole")
  odrediste "$NOVA" -c "$naredbe"
}
if [ -n "$VLASNICKE" ]; then
  vrati "$RADNO/sheme"
  pravo_sheme GRANT TO
  vrati "$RADNO/ostalo"
  pravo_sheme REVOKE FROM
else
  vrati "$RADNO/popis"
fi

echo "== 4. Prava na samu bazu (nisu u kopiji)"
odrediste "$NOVA" -c "REVOKE ALL ON DATABASE $NOVA FROM PUBLIC"
prava=$(izvor -c "SELECT format('GRANT %s ON DATABASE $NOVA TO %I;', a.privilege_type, a.grantee::regrole::text)
  FROM pg_database d, aclexplode(d.datacl) a JOIN pg_roles r ON r.oid = a.grantee
 WHERE d.datname = '$BAZA' AND a.grantee <> d.datdba AND NOT r.rolcanlogin")
[ -n "$prava" ] || stani "izvor nema prava CONNECT za grupne uloge; migracije na izvoru nisu potpune"
odrediste "$NOVA" -c "$prava"

echo "== 5. Usporedba s izvorom"
stanje odrediste "$NOVA" > "$RADNO/odrediste"
diff "$RADNO/izvor" "$RADNO/odrediste" || stani "broj redaka ili sekvence se razlikuju (lijevo izvor)"
# Prava, vlasnici, RLS i politike po objektu; izrazi CHECK se ne uspoređuju, jer pg_restore u njima miče
# suvišne zagrade (docs/OPERATIONS.md §4.2).
SHEMA_SQL="SELECT 'rel', c.oid::regclass::text, c.relkind::text, c.relowner::regrole::text, c.relrowsecurity::text || c.relforcerowsecurity::text,
         (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::\"char\", c.relowner))) x)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p','v','m','S') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  UNION ALL SELECT 'fun', p.oid::regprocedure::text, md5(p.prosrc), p.proowner::regrole::text, p.prosecdef::text || coalesce(p.proconfig::text, ''),
         (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(coalesce(p.proacl, acldefault('f', p.proowner))) x)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  UNION ALL SELECT 'nsp', n.nspname, '', n.nspowner::regrole::text, '',
         (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(coalesce(n.nspacl, acldefault('n', n.nspowner))) x)
    FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  UNION ALL SELECT 'pol', polrelid::regclass::text || '.' || polname, polcmd::text, polpermissive::text, (SELECT string_agg(r::regrole::text, ',' ORDER BY r::regrole::text) FROM unnest(polroles) r), '' FROM pg_policy
  UNION ALL SELECT 'trg', tgrelid::regclass::text || '.' || tgname, tgenabled::text, tgfoid::regprocedure::text, '', '' FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'con', conrelid::regclass::text || '.' || conname, contype::text, convalidated::text, '', '' FROM pg_constraint WHERE conrelid <> 0
  UNION ALL SELECT 'idx', indexrelid::regclass::text, md5(pg_get_indexdef(indexrelid)), indisvalid::text, '', '' FROM pg_index WHERE indrelid::regclass::text !~ '^pg_'
  ORDER BY 1, 2, 3, 4, 5, 6"
izvor -c "$SHEMA_SQL" > "$RADNO/shema-izvor"
odrediste "$NOVA" -c "$SHEMA_SQL" > "$RADNO/shema-odrediste"
diff "$RADNO/shema-izvor" "$RADNO/shema-odrediste" > "$RADNO/razlike" \
  || { head -20 "$RADNO/razlike" >&2; stani "sheme, vlasnici ili prava se razlikuju (< izvor, > odredište)"; }

echo "== Gotovo: $(wc -l < "$RADNO/izvor" | tr -d ' ') tablica i sekvenci i $(wc -l < "$RADNO/shema-izvor" | tr -d ' ') objekata sheme jednako je izvoru."
cat <<UPUTA
Baza $NOVA je spremna, a $BAZA na odredištu nije dirana. Zamjena (kao vlasnik odredišta, iz baze postgres
ili neondb, bez otvorenih veza na obje baze; ${BAZA}_prazna ostaje dok prijenos nije prihvaćen):
  ALTER DATABASE $BAZA RENAME TO ${BAZA}_prazna;
  ALTER DATABASE $NOVA RENAME TO $BAZA;
UPUTA
