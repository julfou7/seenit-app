#!/usr/bin/env bash
set -Eeuo pipefail

readonly EXPECTED_PROJECT='gen-lang-client-0201895414'
readonly DEFAULT_DATABASE='default'
readonly AI_DATABASE='ai-studio-seenit-065aead8-cc5a-4b86-9f25-dd812194ffa4'
readonly ROLLBACK_ARTIFACT_DATABASE='(default)'
readonly DEFAULT_LOCATION='eur3'
readonly AI_LOCATION='us-west1'
readonly CLOUD_RUN_REGION='europe-west1'
readonly CLOUD_RUN_SERVICE='seenit-app'
readonly CANONICAL_ORIGIN='https://seenit.cloud.run'
readonly FIREBASE_TOOLS_VERSION='14.16.0'

# #504 : `preflight-only` s'arrête avant toute mutation, `migrate` enchaîne les phases, `resume` ne rejoue que
# la restauration de default depuis l'export d'un run interrompu.
MODE="${SEENIT_MIGRATION_MODE:-preflight-only}"
PROJECT_ID="${GCP_PROJECT_ID:-}"
EXPECTED_SHA="${SEENIT_MIGRATION_SHA:-}"
RUN_ID="${GITHUB_RUN_ID:-local}"
RUN_ATTEMPT="${GITHUB_RUN_ATTEMPT:-1}"
STATE_DIR="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/seenit-firestore-migration-${RUN_ID}-${RUN_ATTEMPT}"
VERIFY_DEFAULT="seenit-verify-default-${RUN_ID}-${RUN_ATTEMPT}"
VERIFY_AI="seenit-verify-aistudio-${RUN_ID}-${RUN_ATTEMPT}"
DEFAULT_BUCKET="${PROJECT_ID}-fs-default-${RUN_ID}-${RUN_ATTEMPT}"
AI_BUCKET="${PROJECT_ID}-fs-aistudio-${RUN_ID}-${RUN_ATTEMPT}"
DEFAULT_EXPORT="gs://${DEFAULT_BUCKET}/default"
AI_EXPORT="gs://${AI_BUCKET}/ai-studio"
STATE_FILE="$STATE_DIR/migration-state.json"
SOURCE_RUN_ID="$RUN_ID"
SOURCE_RUN_ATTEMPT="$RUN_ATTEMPT"

TRAFFIC_LOCKED=false
PUBLIC_ACCESS_VIA_DISABLED_CHECK=false
PUBLIC_ACCESS_VIA_ALL_USERS=false
RULES_LOCKED=false
ROLLBACK_ARTIFACT_PRESENT=false
DEFAULT_PROTECTION_DISABLED=false
DEFAULT_DELETED=false
DEFAULT_RESTORED=false
AI_DELETED=false
MIGRATION_SUCCEEDED=false
MUTATIONS_ENGAGED=false
CURRENT_PHASE='preflight'
COMPLETED_PHASES=''

log() {
  printf '[Firestore migration] %s\n' "$*"
}

public_access_modes_json() {
  jq -nc \
    --argjson disabled "$PUBLIC_ACCESS_VIA_DISABLED_CHECK" \
    --argjson allUsers "$PUBLIC_ACCESS_VIA_ALL_USERS" \
    '[if $disabled then "invoker-iam-disabled" else empty end, if $allUsers then "all-users" else empty end]'
}

# Checkpoint redigé : aucune donnée de document, aucun membre IAM. Il suffit à `resume` pour restaurer default.
write_state() {
  local status="$1"
  local source='null' ai_source='null'
  if [[ -s "$STATE_DIR/default-source-digest.json" ]]; then
    source="$(jq -c '{documentCount, collectionGroupCounts, digest}' "$STATE_DIR/default-source-digest.json")"
  fi
  if [[ -s "$STATE_DIR/ai-source-digest.json" ]]; then
    ai_source="$(jq -c '{documentCount, digest}' "$STATE_DIR/ai-source-digest.json")"
  fi
  jq -n \
    --arg status "$status" \
    --arg project "$PROJECT_ID" \
    --arg sha "$EXPECTED_SHA" \
    --arg runId "$SOURCE_RUN_ID" \
    --arg runAttempt "$SOURCE_RUN_ATTEMPT" \
    --arg phase "$CURRENT_PHASE" \
    --arg completed "$COMPLETED_PHASES" \
    --arg defaultExport "$DEFAULT_EXPORT" \
    --arg aiExport "$AI_EXPORT" \
    --argjson defaultSource "$source" \
    --argjson aiSource "$ai_source" \
    --argjson publicAccessModes "$(public_access_modes_json)" \
    --argjson trafficLocked "$TRAFFIC_LOCKED" \
    --argjson rulesLocked "$RULES_LOCKED" \
    --argjson aiDeleted "$AI_DELETED" \
    --argjson defaultDeleted "$DEFAULT_DELETED" \
    --argjson defaultRestored "$DEFAULT_RESTORED" \
    '{schemaVersion: 1, kind: "migration", status: $status, project: $project, sha: $sha,
      runId: $runId, runAttempt: $runAttempt, phase: $phase,
      completedPhases: ($completed | split(" ") | map(select(. != ""))),
      defaultExport: $defaultExport, aiExport: $aiExport, defaultSource: $defaultSource, aiSource: $aiSource,
      publicAccessModes: $publicAccessModes, trafficLocked: $trafficLocked, rulesLocked: $rulesLocked,
      aiDeleted: $aiDeleted, defaultDeleted: $defaultDeleted, defaultRestored: $defaultRestored}' \
    > "$STATE_FILE"
}

run_phase() {
  CURRENT_PHASE="$1"
  log "Phase ${CURRENT_PHASE} : début."
  write_state 'running'
  "phase_${CURRENT_PHASE}"
  COMPLETED_PHASES="${COMPLETED_PHASES} ${CURRENT_PHASE}"
  write_state 'running'
  log "Phase ${CURRENT_PHASE} : terminée."
}

database_json() {
  local database_id="$1"
  gcloud firestore databases describe \
    --project "$PROJECT_ID" \
    --database "$database_id" \
    --format=json
}

database_exists() {
  database_json "$1" >/dev/null 2>&1
}

deploy_rules() {
  local config_file="$1"
  npx --yes "firebase-tools@${FIREBASE_TOOLS_VERSION}" deploy \
    --project "$PROJECT_ID" \
    --config "$config_file" \
    --only firestore:rules \
    --non-interactive
}

restore_rules_if_locked() {
  if [[ "$RULES_LOCKED" != 'true' ]]; then
    return 0
  fi
  deploy_rules firebase.json || return 1
  RULES_LOCKED=false
  log 'Règles Firestore canoniques restaurées.'
}

canonical_health_is_public() {
  local output_file="$1"
  local health_status
  health_status="$(curl --silent --show-error --max-time 15 \
    --output "$output_file" \
    --write-out '%{http_code}' \
    "${CANONICAL_ORIGIN}/api/health" || true)"
  [[ "$health_status" == '200' ]] \
    && jq -e '.status == "ok" and .service == "seenit-backend" and .identity == "canonical"' \
      "$output_file" >/dev/null
}

capture_public_access_mode() {
  local service_file="$STATE_DIR/cloud-run-service.json"
  local policy_file="$STATE_DIR/cloud-run-policy.json"

  PUBLIC_ACCESS_VIA_DISABLED_CHECK=false
  PUBLIC_ACCESS_VIA_ALL_USERS=false

  gcloud run services describe "$CLOUD_RUN_SERVICE" \
    --project "$PROJECT_ID" \
    --region "$CLOUD_RUN_REGION" \
    --format=json > "$service_file"
  gcloud run services get-iam-policy "$CLOUD_RUN_SERVICE" \
    --project "$PROJECT_ID" \
    --region "$CLOUD_RUN_REGION" \
    --format=json > "$policy_file"

  if jq -e '((.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] // "false") | tostring) == "true"' \
      "$service_file" >/dev/null; then
    PUBLIC_ACCESS_VIA_DISABLED_CHECK=true
  fi
  if jq -e 'any(.bindings[]?; .role == "roles/run.invoker" and any(.members[]?; . == "allUsers"))' \
      "$policy_file" >/dev/null; then
    PUBLIC_ACCESS_VIA_ALL_USERS=true
  fi

  if [[ "$PUBLIC_ACCESS_VIA_DISABLED_CHECK" != 'true' && "$PUBLIC_ACCESS_VIA_ALL_USERS" != 'true' ]]; then
    log 'Aucun mode public Cloud Run supporté n’est détecté ; bascule refusée.'
    return 1
  fi
  if ! canonical_health_is_public "$STATE_DIR/health-before-lock.json"; then
    log 'Le endpoint canonique /api/health n’est pas publiquement sain ; bascule refusée.'
    return 1
  fi
}

restore_public_traffic() {
  if [[ "$TRAFFIC_LOCKED" != 'true' ]]; then
    return 0
  fi

  if [[ "$PUBLIC_ACCESS_VIA_ALL_USERS" == 'true' ]]; then
    gcloud run services add-iam-policy-binding "$CLOUD_RUN_SERVICE" \
      --project "$PROJECT_ID" \
      --region "$CLOUD_RUN_REGION" \
      --member='allUsers' \
      --role='roles/run.invoker' \
      --quiet >/dev/null || return 1
  fi
  if [[ "$PUBLIC_ACCESS_VIA_DISABLED_CHECK" == 'true' ]]; then
    gcloud run services update "$CLOUD_RUN_SERVICE" \
      --project "$PROJECT_ID" \
      --region "$CLOUD_RUN_REGION" \
      --no-invoker-iam-check \
      --quiet >/dev/null || return 1
  fi

  TRAFFIC_LOCKED=false
  log 'Accès public Cloud Run restauré selon son mode d’origine.'
}

lock_public_traffic() {
  local policy_after_check="$STATE_DIR/cloud-run-policy-after-invoker-check.json"

  capture_public_access_mode
  TRAFFIC_LOCKED=true

  if [[ "$PUBLIC_ACCESS_VIA_DISABLED_CHECK" == 'true' ]]; then
    gcloud run services update "$CLOUD_RUN_SERVICE" \
      --project "$PROJECT_ID" \
      --region "$CLOUD_RUN_REGION" \
      --invoker-iam-check \
      --quiet >/dev/null
  fi

  if [[ "$PUBLIC_ACCESS_VIA_ALL_USERS" == 'true' ]]; then
    gcloud run services get-iam-policy "$CLOUD_RUN_SERVICE" \
      --project "$PROJECT_ID" \
      --region "$CLOUD_RUN_REGION" \
      --format=json > "$policy_after_check"
    if jq -e 'any(.bindings[]?; .role == "roles/run.invoker" and any(.members[]?; . == "allUsers"))' \
        "$policy_after_check" >/dev/null; then
      gcloud run services remove-iam-policy-binding "$CLOUD_RUN_SERVICE" \
        --project "$PROJECT_ID" \
        --region "$CLOUD_RUN_REGION" \
        --member='allUsers' \
        --role='roles/run.invoker' \
        --quiet >/dev/null
    fi
  fi

  if canonical_health_is_public "$STATE_DIR/health-after-lock.json"; then
    log 'Le backend canonique reste publiquement invocable après verrouillage ; bascule refusée.'
    return 1
  fi
  log 'Accès public Cloud Run suspendu sans changer durablement son mode d’invocation.'
}

write_digest() {
  local database_id="$1"
  local output_file="$2"
  GOOGLE_CLOUD_PROJECT="$PROJECT_ID" node scripts/firestore-database-digest.cjs "$database_id" > "$output_file" \
    || return 1
  jq -e '.documentCount >= 0 and (.digest | test("^[0-9a-f]{64}$")) and (.collectionGroupCounts | type == "object")' \
    "$output_file" >/dev/null
}

compare_digests() {
  local source_file="$1"
  local target_file="$2"
  local source_contract target_contract
  source_contract="$(jq -Sc '{documentCount, collectionGroupCounts, digest}' "$source_file")" || return 1
  target_contract="$(jq -Sc '{documentCount, collectionGroupCounts, digest}' "$target_file")" || return 1
  if [[ -z "$source_contract" || "$source_contract" != "$target_contract" ]]; then
    log 'Les digests documentaires divergent ; aucune suppression supplémentaire ne sera exécutée.'
    return 1
  fi
}

delete_database_if_present() {
  local database_id="$1"
  local current etag
  if ! current="$(database_json "$database_id" 2>/dev/null)"; then
    return 0
  fi
  etag="$(jq -r '.etag' <<<"$current")"
  gcloud firestore databases delete \
    --project "$PROJECT_ID" \
    --database "$database_id" \
    --etag "$etag" \
    --quiet
}

create_default_with_retry() {
  local attempt
  if database_exists "$DEFAULT_DATABASE"; then
    return 0
  fi
  for attempt in $(seq 1 40); do
    if gcloud firestore databases create \
      --project "$PROJECT_ID" \
      --database "$DEFAULT_DATABASE" \
      --location "$DEFAULT_LOCATION" \
      --edition=standard \
      --type=firestore-native \
      --delete-protection \
      --quiet; then
      DEFAULT_PROTECTION_DISABLED=false
      return 0
    fi
    log "L’identifiant default n’est pas encore réutilisable (tentative ${attempt}/40)."
    sleep 15
  done
  return 1
}

# Appelée sous `||`/`if`, où `set -e` est inactif : chaque étape doit propager son échec, sinon le trafic
# rouvrirait sans preuve d'intégrité.
restore_default_from_export() {
  local restored_digest="$1"
  create_default_with_retry || return 1
  if [[ "$DEFAULT_PROTECTION_DISABLED" == 'true' ]]; then
    gcloud firestore databases update \
      --project "$PROJECT_ID" \
      --database "$DEFAULT_DATABASE" \
      --delete-protection \
      --quiet || return 1
    DEFAULT_PROTECTION_DISABLED=false
  fi
  gcloud firestore import "$DEFAULT_EXPORT" \
    --project "$PROJECT_ID" \
    --database "$DEFAULT_DATABASE" \
    --quiet || return 1
  write_digest "$DEFAULT_DATABASE" "$restored_digest" || return 1
  compare_digests "$STATE_DIR/default-source-digest.json" "$restored_digest" || return 1
  DEFAULT_RESTORED=true
}

reopen_service() {
  restore_rules_if_locked || return 1
  restore_public_traffic || return 1
}

recover_on_failure() {
  local status=$?
  local final_status='rolled_back'
  trap - EXIT
  if [[ "$MIGRATION_SUCCEEDED" == 'true' ]]; then
    exit "$status"
  fi

  log "Échec de la migration (phase ${CURRENT_PHASE}, code ${status})."
  if [[ "$MUTATIONS_ENGAGED" != 'true' ]]; then
    log 'Le préflight n’a produit aucune mutation ; aucun rollback nécessaire.'
    exit "$status"
  fi
  set +e
  if [[ "$MODE" == 'migrate' ]]; then
    delete_database_if_present "$VERIFY_DEFAULT"
    delete_database_if_present "$VERIFY_AI"
  fi

  if [[ "$DEFAULT_DELETED" == 'true' && "$DEFAULT_RESTORED" != 'true' ]]; then
    if [[ "$MODE" == 'resume' ]]; then
      # La reprise vient d'échouer sur ces mêmes étapes : les rejouer aussitôt n'apporterait rien.
      final_status='rollback_incomplete'
    else
      log 'Tentative de restauration d’urgence de default.'
      restore_default_from_export "$STATE_DIR/default-recovery-digest.json" || final_status='rollback_incomplete'
    fi
  elif [[ "$DEFAULT_PROTECTION_DISABLED" == 'true' ]]; then
    gcloud firestore databases update \
      --project "$PROJECT_ID" \
      --database "$DEFAULT_DATABASE" \
      --delete-protection \
      --quiet || final_status='rollback_incomplete'
  fi

  # Une default déjà restaurée et rouverte n'est jamais réimportée : cela écraserait les écritures récentes.
  if [[ "$DEFAULT_DELETED" != 'true' || "$DEFAULT_RESTORED" == 'true' ]]; then
    reopen_service || final_status='rollback_incomplete'
  fi
  write_state "$final_status"
  if [[ "$final_status" == 'rollback_incomplete' ]]; then
    log "ROLLBACK INCOMPLET : maintenance conservée si default n’est pas prouvée ; reprendre avec resume=${SOURCE_RUN_ID}."
  else
    log 'ROLLBACK COMPLET : service rouvert avec une base default intacte ou vérifiée.'
  fi
  exit "$status"
}

run_preflight() {
  export GCP_PROJECT_ID="$PROJECT_ID"
  export VERIFY_DEFAULT VERIFY_AI DEFAULT_BUCKET AI_BUCKET
  node scripts/firestore-migration-preflight.cjs "$MODE" "$STATE_DIR"
}

create_export_bucket() {
  local bucket="$1"
  local location="$2"
  if ! gcloud storage buckets describe "gs://${bucket}" --format=json >/dev/null 2>&1; then
    gcloud storage buckets create "gs://${bucket}" \
      --project "$PROJECT_ID" \
      --location "$location" \
      --default-storage-class=STANDARD \
      --uniform-bucket-level-access \
      --public-access-prevention \
      --soft-delete-duration=0s \
      --lifecycle-file=config/firestore-export-lifecycle.json
  fi
  gcloud storage buckets describe "gs://${bucket}" --format=json \
    | jq -e --arg location "${location^^}" \
      -f config/firestore-export-bucket-guard.jq >/dev/null
}

create_rehearsal_databases() {
  delete_database_if_present "$VERIFY_DEFAULT"
  delete_database_if_present "$VERIFY_AI"
  gcloud firestore databases create \
    --project "$PROJECT_ID" \
    --database "$VERIFY_DEFAULT" \
    --location "$DEFAULT_LOCATION" \
    --edition=standard \
    --type=firestore-native \
    --quiet
  gcloud firestore databases create \
    --project "$PROJECT_ID" \
    --database "$VERIFY_AI" \
    --location "$AI_LOCATION" \
    --edition=enterprise \
    --type=firestore-native \
    --enable-firestore-data-access \
    --no-enable-mongodb-compatible-data-access \
    --no-enable-realtime-updates \
    --quiet
}

phase_prepare() {
  if [[ "$ROLLBACK_ARTIFACT_PRESENT" == 'true' ]]; then
    delete_database_if_present "$ROLLBACK_ARTIFACT_DATABASE"
    log 'Base (default) vide créée par le rollback précédent supprimée.'
  fi
  create_export_bucket "$DEFAULT_BUCKET" 'EU'
  create_export_bucket "$AI_BUCKET" "$AI_LOCATION"
  log 'Buckets privés à expiration 30 jours créés.'
}

# Le verrou précède l'export : un export pris pendant des écritures n'aurait pas de digest comparable.
phase_lock() {
  lock_public_traffic
  RULES_LOCKED=true
  deploy_rules firebase.migration-lockdown.json
  sleep 30
  log 'Écritures client et backend figées.'
}

phase_export() {
  write_digest "$DEFAULT_DATABASE" "$STATE_DIR/default-source-digest.json"
  write_digest "$AI_DATABASE" "$STATE_DIR/ai-source-digest.json"
  gcloud firestore export "$DEFAULT_EXPORT" \
    --project "$PROJECT_ID" \
    --database "$DEFAULT_DATABASE" \
    --quiet
  gcloud firestore export "$AI_EXPORT" \
    --project "$PROJECT_ID" \
    --database "$AI_DATABASE" \
    --quiet
  log 'Exports des deux bases terminés.'
}

phase_rehearsal() {
  create_rehearsal_databases
  gcloud firestore import "$DEFAULT_EXPORT" \
    --project "$PROJECT_ID" \
    --database "$VERIFY_DEFAULT" \
    --quiet
  gcloud firestore import "$AI_EXPORT" \
    --project "$PROJECT_ID" \
    --database "$VERIFY_AI" \
    --quiet
  write_digest "$VERIFY_DEFAULT" "$STATE_DIR/default-rehearsal-digest.json"
  write_digest "$VERIFY_AI" "$STATE_DIR/ai-rehearsal-digest.json"
  compare_digests "$STATE_DIR/default-source-digest.json" "$STATE_DIR/default-rehearsal-digest.json"
  compare_digests "$STATE_DIR/ai-source-digest.json" "$STATE_DIR/ai-rehearsal-digest.json"
  delete_database_if_present "$VERIFY_DEFAULT"
  delete_database_if_present "$VERIFY_AI"
  log 'Les deux restaurations de répétition sont bit-à-bit équivalentes au niveau documentaire.'
}

phase_cutover() {
  local default_etag ai_etag
  ai_etag="$(jq -r '.etag' "$STATE_DIR/ai-before.json")"
  gcloud firestore databases delete \
    --project "$PROJECT_ID" \
    --database "$AI_DATABASE" \
    --etag "$ai_etag" \
    --quiet
  AI_DELETED=true
  log 'Base AI Studio supprimée après preuve de restauration.'

  DEFAULT_PROTECTION_DISABLED=true
  gcloud firestore databases update \
    --project "$PROJECT_ID" \
    --database "$DEFAULT_DATABASE" \
    --no-delete-protection \
    --quiet
  default_etag="$(database_json "$DEFAULT_DATABASE" | jq -r '.etag')"
  # Engagé avant l'appel : une suppression aboutie côté GCP mais signalée en erreur doit aussi être restaurée.
  DEFAULT_DELETED=true
  write_state 'running'
  gcloud firestore databases delete \
    --project "$PROJECT_ID" \
    --database "$DEFAULT_DATABASE" \
    --etag "$default_etag" \
    --quiet
  log 'Ancienne default supprimée après export et répétition.'
}

phase_restore() {
  local final_meta
  restore_default_from_export "$STATE_DIR/default-final-digest.json"
  final_meta="$(database_json "$DEFAULT_DATABASE")"
  jq -e --arg location "$DEFAULT_LOCATION" '
    .locationId == $location
    and .databaseEdition == "STANDARD"
    and .type == "FIRESTORE_NATIVE"
    and .freeTier == true
    and .deleteProtectionState == "DELETE_PROTECTION_ENABLED"
    and .pointInTimeRecoveryEnablement == "POINT_IN_TIME_RECOVERY_DISABLED"
  ' <<<"$final_meta" >/dev/null || {
    log 'La nouvelle default n’a pas récupéré le quota gratuit ou sa configuration canonique.'
    return 1
  }
}

phase_reopen() {
  local attempt health_status
  reopen_service
  health_status=''
  for attempt in $(seq 1 12); do
    health_status="$(curl --silent --show-error --max-time 15 --output "$STATE_DIR/health.json" --write-out '%{http_code}' "${CANONICAL_ORIGIN}/api/health" || true)"
    if [[ "$health_status" == '200' ]] \
      && jq -e '.status == "ok" and .service == "seenit-backend" and .identity == "canonical"' \
        "$STATE_DIR/health.json" >/dev/null; then
      break
    fi
    log "Smoke production en attente (tentative ${attempt}/12, HTTP ${health_status:-curl_error})."
    sleep 5
  done
  [[ "$health_status" == '200' ]] \
    && jq -e '.status == "ok" and .service == "seenit-backend" and .identity == "canonical"' \
      "$STATE_DIR/health.json" >/dev/null || {
        log "Smoke production en échec (HTTP ${health_status:-curl_error})."
        return 1
      }
}

phase_finalize() {
  gcloud firestore databases list --project "$PROJECT_ID" --format=json > "$STATE_DIR/databases-after.json"
  jq -e --arg default "$DEFAULT_DATABASE" --arg project "$PROJECT_ID" '
    [.[] | select((.deleteTime // "") == "")] as $active
    | ($active | length) == 1
    and $active[0].name == ("projects/" + $project + "/databases/" + $default)
    and $active[0].freeTier == true
    and $active[0].deleteProtectionState == "DELETE_PROTECTION_ENABLED"
  ' "$STATE_DIR/databases-after.json" >/dev/null
}

load_resume_state() {
  local state="$SEENIT_MIGRATION_RESUME_STATE"
  SOURCE_RUN_ID="$(jq -r '.runId' "$state")"
  SOURCE_RUN_ATTEMPT="$(jq -r '.runAttempt' "$state")"
  DEFAULT_EXPORT="$(jq -r '.defaultExport' "$state")"
  AI_EXPORT="$(jq -r '.aiExport' "$state")"
  COMPLETED_PHASES="$(jq -r '.completedPhases | join(" ")' "$state")"
  PUBLIC_ACCESS_VIA_DISABLED_CHECK="$(jq -r '.publicAccessModes | any(. == "invoker-iam-disabled")' "$state")"
  PUBLIC_ACCESS_VIA_ALL_USERS="$(jq -r '.publicAccessModes | any(. == "all-users")' "$state")"
  jq -c '.defaultSource' "$state" > "$STATE_DIR/default-source-digest.json"
  TRAFFIC_LOCKED=true
  RULES_LOCKED=true
  AI_DELETED=true
  DEFAULT_DELETED=true
  DEFAULT_PROTECTION_DISABLED=true
}

main() {
  local phase
  local phases=(prepare lock export rehearsal cutover restore reopen finalize)
  run_preflight
  log 'Préflight canonique validé.'
  case "$MODE" in
    preflight-only)
      MIGRATION_SUCCEEDED=true
      log 'Mode preflight-only : arrêt avant toute mutation.'
      return 0
      ;;
    migrate)
      ROLLBACK_ARTIFACT_PRESENT="$(jq -r '.facts.rollbackArtifactPresent' "$STATE_DIR/preflight.json")"
      ;;
    resume)
      load_resume_state
      phases=(restore reopen finalize)
      ;;
  esac
  MUTATIONS_ENGAGED=true
  for phase in "${phases[@]}"; do
    run_phase "$phase"
  done
  MIGRATION_SUCCEEDED=true
  write_state 'succeeded'
  log 'Migration terminée : default est seule, en eur3 Standard, protégée et éligible au quota gratuit.'
}

# Sourcé par un test ou un opérateur, le script n'expose que ses phases.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  trap recover_on_failure EXIT
  main
fi
