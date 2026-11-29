#!/usr/bin/env bash
# Produkcija, korak 3 iz docs/PRODUKCIJA.md: AWS resursi po ustanovi (S3, KMS, IAM korisnici).
# Pokreće vlasnik sam, na svom računalu, s AWS CLI-jem (v2) prijavljenim administratorskim pristupom
# koji se koristi samo za ovu skriptu. Repo ne sadrži račune, ARN-ove ni ključeve.
#
#   bash scripts/prod/aws-postavi.sh --ustanove fpzg[,druga] [--regija eu-central-1] [--dana 90]   ispis plana (zadano, --dry-run)
#   bash scripts/prod/aws-postavi.sh --ustanove fpzg --primijeni                                   stvarno stvaranje
#
# Zadano se NIŠTA ne zove prema AWS-u: ispisuju se samo naredbe koje bi se izvele. Stvarno stvaranje traži
# --primijeni i potvrdu upisom DA (ili --da). Skripta je idempotentna: što već postoji, preskače se, a postavke
# spremnika (blokada javnog pristupa, versioning, šifriranje, politike) postavljaju se iznova.
#
# Po ustanovi (oznaka, npr. fpzg) nastaje:
#   S3 spremnik   <prefiks>-<oznaka>: blokiran javni pristup, versioning, SSE-S3 (AES256), BucketOwnerEnforced,
#                 politika samo-TLS, lifecycle za stare verzije; BEZ Object Locka (odluka vlasnika, plan odjeljak 2).
#   KMS ključ     asimetrični ECC_NIST_EDWARDS25519 (Ed25519), SIGN_VERIFY, alias alias/ductura-prod-signing-<oznaka>.
#                 Server potpisuje algoritmom ED25519_SHA_512 (server/external/keys/aws-kms-ed25519-signer.ts)
#                 i prima samo puni ARN ključa, ne alias (server/settings/kms.ts).
#   IAM korisnici ductura-prod-evidence-<oznaka> (GetObject, PutObject, ListBucket na tom spremniku) i
#                 ductura-prod-signer-<oznaka> (kms:Sign, Verify, GetPublicKey, DescribeKey na tom ključu).
# Pristupne ključeve korisnika skripta NE stvara i ne ispisuje nikakvu tajnu: ključ stvaraš ručno (kraj ispisa).
#
# Regija: zadano eu-central-1. Pravilo organizacije AWS računa je na stagingu blokiralo stvaranje KMS ključa u
# eu-central-1 (docs/STAGING.md, tablica varijabli); staging je zato u eu-north-1. Za produkciju ili ukloni pravilo
# ili zadaj --regija eu-north-1 (također EU). Regija spremnika i ključa mora biti ista kao u EVIDENCE_STORAGE_DOMAINS
# i DUCTUS_KMS_REGION. Ako se skripta i docs/PRODUKCIJA.md razlikuju, vrijedi dokument; uskladi ih u istom PR-u.
set -euo pipefail

cd "$(dirname "$0")"
POLITIKE="$PWD/iam"

REGIJA="${PROD_AWS_REGIJA:-eu-central-1}"
# Imena spremnika su jedinstvena na cijelom AWS-u: zadaj vlastiti prefiks ako je zadani zauzet.
PREFIKS="${PROD_S3_PREFIKS:-ductura-prod-evidence}"
USTANOVE="${PROD_USTANOVE:-}"
DANA=90 # PRIJEDLOG: rok za stare verzije (D-30 je prijedlog, tek FPZG ga potvrđuje); mijenja se s --dana.
PRIMIJENI=0
BEZ_PITANJA=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) PRIMIJENI=0 ;;
    --primijeni) PRIMIJENI=1 ;;
    --da) BEZ_PITANJA=1 ;;
    --ustanove) shift; USTANOVE="${1:-}" ;;
    --regija) shift; REGIJA="${1:-}" ;;
    --prefiks) shift; PREFIKS="${1:-}" ;;
    --dana) shift; DANA="${1:-}" ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "Nepoznata opcija: $1" >&2; exit 2 ;;
  esac
  shift
done

[ -n "$USTANOVE" ] || { echo "Zadaj ustanove: --ustanove fpzg[,druga] (ili PROD_USTANOVE)." >&2; exit 2; }
[[ "$REGIJA" =~ ^[a-z]{2}(-[a-z]+)+-[1-9][0-9]?$ ]] || { echo "Regija nije AWS regija." >&2; exit 2; }
[[ "$PREFIKS" =~ ^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$ ]] || { echo "Prefiks: mala slova, brojke i crtice (3 do 42 znaka)." >&2; exit 2; }
[[ "$DANA" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "--dana mora biti cijeli broj od 1 do 9999." >&2; exit 2; }
IFS=',' read -r -a OZNAKE <<< "$USTANOVE"
for o in "${OZNAKE[@]}"; do
  [[ "$o" =~ ^[a-z0-9][a-z0-9-]{0,18}[a-z0-9]$ ]] || { echo "Oznaka ustanove '$o': mala slova, brojke i crtice (2 do 20 znakova)." >&2; exit 2; }
done

if [ "$PRIMIJENI" = 1 ]; then
  command -v aws >/dev/null || { echo "Nema aws CLI-ja u PATH-u." >&2; exit 1; }
  aws sts get-caller-identity --output text --query Account >/dev/null 2>&1 \
    || { echo "AWS CLI nije prijavljen (aws sts get-caller-identity ne prolazi)." >&2; exit 1; }
  echo "STVARNO stvaranje u regiji $REGIJA za: ${OZNAKE[*]} (prefiks spremnika $PREFIKS)."
  if [ "$BEZ_PITANJA" != 1 ]; then
    read -rp "Upiši DA za nastavak: " odgovor
    [ "$odgovor" = "DA" ] || { echo "Stajem."; exit 1; }
  fi
else
  echo "PLAN (ništa se ne zove prema AWS-u). Regija $REGIJA, ustanove: ${OZNAKE[*]}, prefiks spremnika $PREFIKS."
  echo "Za stvarno stvaranje dodaj --primijeni."
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# U planu se naredba samo ispisuje; uz --primijeni izvodi se, a izlaz se ne pokazuje (greška prekida skriptu).
izvedi() {
  if [ "$PRIMIJENI" = 1 ]; then
    echo "+ aws $*"
    aws "$@" >/dev/null
  else
    echo "  [plan] aws $*"
  fi
}

uri() { # putanja datoteke kao file:// (Git Bash: aws.exe traži Windows putanju)
  if command -v cygpath >/dev/null 2>&1; then echo "file://$(cygpath -m "$1")"; else echo "file://$1"; fi
}

predlozak() { # $1 predložak, $2 izlaz, ostalo: MJESTO=vrijednost
  local ulaz=$1 izlaz=$2 par
  shift 2
  cp "$ulaz" "$izlaz"
  for par in "$@"; do
    sed -i "s|${par%%=*}|${par#*=}|g" "$izlaz"
  done
}

ima() { # uspješan izlaz = resurs postoji; u planu se ništa ne provjerava
  [ "$PRIMIJENI" = 1 ] && aws "$@" >/dev/null 2>&1
}

for o in "${OZNAKE[@]}"; do
  SPREMNIK="$PREFIKS-$o"
  ALIAS="alias/ductura-prod-signing-$o"
  EVID="ductura-prod-evidence-$o"
  SIGN="ductura-prod-signer-$o"
  echo
  echo "== Ustanova $o =="

  # --- S3 ---
  echo "-- S3 spremnik $SPREMNIK"
  if ima s3api head-bucket --bucket "$SPREMNIK" --region "$REGIJA"; then
    echo "  spremnik postoji, preskačem stvaranje"
  elif [ "$REGIJA" = "us-east-1" ]; then
    izvedi s3api create-bucket --bucket "$SPREMNIK" --region "$REGIJA" --object-ownership BucketOwnerEnforced
  else
    izvedi s3api create-bucket --bucket "$SPREMNIK" --region "$REGIJA" \
      --create-bucket-configuration "LocationConstraint=$REGIJA" --object-ownership BucketOwnerEnforced
  fi
  izvedi s3api put-public-access-block --bucket "$SPREMNIK" --region "$REGIJA" \
    --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  izvedi s3api put-bucket-versioning --bucket "$SPREMNIK" --region "$REGIJA" --versioning-configuration Status=Enabled
  izvedi s3api put-bucket-encryption --bucket "$SPREMNIK" --region "$REGIJA" \
    --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
  predlozak "$POLITIKE/spremnik-politika.json" "$TMP/spremnik-$o.json" "__SPREMNIK__=$SPREMNIK"
  izvedi s3api put-bucket-policy --bucket "$SPREMNIK" --region "$REGIJA" --policy "$(uri "$TMP/spremnik-$o.json")"
  predlozak "$POLITIKE/spremnik-lifecycle.json" "$TMP/lifecycle-$o.json" "\"__DANA_STARIH_VERZIJA__\"=$DANA"
  izvedi s3api put-bucket-lifecycle-configuration --bucket "$SPREMNIK" --region "$REGIJA" \
    --lifecycle-configuration "$(uri "$TMP/lifecycle-$o.json")"
  # Object Lock se namjerno ne uključuje (nema --object-lock-enabled-for-bucket): odluka vlasnika.

  # --- KMS ---
  echo "-- KMS ključ $ALIAS (ECC_NIST_EDWARDS25519, SIGN_VERIFY)"
  KLJUC_ARN="<ARN-ključa-iz-describe-key>"
  if ima kms describe-key --key-id "$ALIAS" --region "$REGIJA"; then
    echo "  alias postoji, preskačem stvaranje"
  elif [ "$PRIMIJENI" = 1 ]; then
    ID=$(aws kms create-key --region "$REGIJA" --key-spec ECC_NIST_EDWARDS25519 --key-usage SIGN_VERIFY \
      --description "Ductura produkcija: potpis potvrda, ustanova $o" \
      --tags "TagKey=projekt,TagValue=ductura" "TagKey=okolina,TagValue=produkcija" "TagKey=ustanova,TagValue=$o" \
      --query KeyMetadata.KeyId --output text)
    echo "+ aws kms create-key (ključ stvoren)"
    aws kms create-alias --region "$REGIJA" --alias-name "$ALIAS" --target-key-id "$ID"
    echo "+ aws kms create-alias $ALIAS"
  else
    echo "  [plan] aws kms create-key --region $REGIJA --key-spec ECC_NIST_EDWARDS25519 --key-usage SIGN_VERIFY ..."
    echo "  [plan] aws kms create-alias --region $REGIJA --alias-name $ALIAS --target-key-id <id ključa>"
  fi
  if [ "$PRIMIJENI" = 1 ]; then
    KLJUC_ARN=$(aws kms describe-key --key-id "$ALIAS" --region "$REGIJA" --query KeyMetadata.Arn --output text)
    SPEC=$(aws kms describe-key --key-id "$ALIAS" --region "$REGIJA" --query KeyMetadata.KeySpec --output text)
    [ "$SPEC" = "ECC_NIST_EDWARDS25519" ] || { echo "Ključ $ALIAS nije ECC_NIST_EDWARDS25519 (server traži Ed25519). Stajem." >&2; exit 1; }
  fi

  # --- IAM ---
  echo "-- IAM korisnici $EVID i $SIGN (bez pristupnih ključeva)"
  for u in "$EVID" "$SIGN"; do
    if ima iam get-user --user-name "$u"; then
      echo "  korisnik $u postoji, preskačem stvaranje"
    else
      izvedi iam create-user --user-name "$u" --tags "Key=projekt,Value=ductura" "Key=okolina,Value=produkcija"
    fi
  done
  predlozak "$POLITIKE/evidence-korisnik.json" "$TMP/evidence-$o.json" "__SPREMNIK__=$SPREMNIK"
  izvedi iam put-user-policy --user-name "$EVID" --policy-name ductura-prod-evidence --policy-document "$(uri "$TMP/evidence-$o.json")"
  predlozak "$POLITIKE/signer-korisnik.json" "$TMP/signer-$o.json" "__KLJUC_ARN__=$KLJUC_ARN"
  izvedi iam put-user-policy --user-name "$SIGN" --policy-name ductura-prod-signer --policy-document "$(uri "$TMP/signer-$o.json")"

  if [ "$PRIMIJENI" = 1 ]; then
    echo "  DUCTUS_KMS_KEY_ID za $o (ARN nije tajna): $KLJUC_ARN"
  fi
done

cat <<KRAJ

Sljedeći koraci (ručno, vlasnik; ništa od toga skripta ne radi):
  1. Pristupni ključ za svakog IAM korisnika (izlaz sadrži tajnu: ne zapisuj ga u datoteku ni chat, odmah ga upiši
     u Render, pa ga izbriši iz ljuske):
       aws iam create-access-key --user-name ductura-prod-evidence-<oznaka>
       aws iam create-access-key --user-name ductura-prod-signer-<oznaka>
     Evidence ključ ide u varijable EVIDENCE_S3_* (EVIDENCE_STORAGE_DOMAINS im daje imena), signer ključ u
     AWS_ACCESS_KEY_ID i AWS_SECRET_ACCESS_KEY servera; DUCTUS_KMS_PROVIDER=aws, DUCTUS_KMS_KEY_ID=ARN ključa,
     DUCTUS_KMS_REGION=$REGIJA.
  2. Ugovorni test pohrane protiv tog spremnika prije spajanja (docs/STAGING.md, "Ugovorni test pohrane protiv
     stvarnog dobavljača"); tek tada se capability upisuje u EVIDENCE_STORAGE_DOMAINS. Test ne briše objekte.
  3. Javni ključ iz KMS-a u registar ključeva ustanove (docs/PRODUKCIJA.md, korak 9).
  4. Budžetska uzbuna i CloudTrail za KMS (plan produkcije, korak 13).
KRAJ
