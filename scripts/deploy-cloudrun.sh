#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: PROJECT_ID is required (set PROJECT_ID env var or gcloud config core/project)." >&2
  exit 1
fi

REGION="${REGION:-us-east1}"
REPO="${REPO:-housing-scout}"
RUNTIME_SA="${RUNTIME_SA:-housing-scout-runtime@${PROJECT_ID}.iam.gserviceaccount.com}"
TAG="${TAG:-$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)}"
LLM_MONTHLY_BUDGET_USD="${LLM_MONTHLY_BUDGET_USD:-10}"
LLM_MODEL_FAST="${LLM_MODEL_FAST:-gemini-3.5-flash-lite}"
LLM_MODEL_REASONING="${LLM_MODEL_REASONING:-gemini-helium}"
EMAIL_FROM="${EMAIL_FROM:-}"
VITE_SENTRY_DSN="${VITE_SENTRY_DSN:-}"
WEB_APP_URL="${WEB_APP_URL:-}"
BETTER_AUTH_URL="${BETTER_AUTH_URL:-}"
BOOTSTRAP_ADMIN_EMAILS="${BOOTSTRAP_ADMIN_EMAILS:-}"

if [[ -n "${WEB_APP_URL}" && ! "${WEB_APP_URL}" =~ ^https:// ]]; then
  echo "Error: WEB_APP_URL must start with https:// (avoid sourcing local http://localhost values from .env)." >&2
  exit 1
fi
if [[ -n "${BETTER_AUTH_URL}" && ! "${BETTER_AUTH_URL}" =~ ^https:// ]]; then
  echo "Error: BETTER_AUTH_URL must start with https:// (avoid sourcing local http://localhost values from .env)." >&2
  exit 1
fi

API_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/housing-scout-api:${TAG}"
WORKER_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/housing-scout-worker:${TAG}"

if [[ -z "${BOOTSTRAP_ADMIN_EMAILS}" ]]; then
  BOOTSTRAP_ADMIN_EMAILS="$(
    gcloud run services describe housing-scout-api \
      --project="${PROJECT_ID}" \
      --region="${REGION}" \
      --format="value(spec.template.spec.containers[0].env.filter(name:BOOTSTRAP_ADMIN_EMAILS).extract(value).flatten())" \
      --quiet 2>/dev/null || true
  )"
fi

if [[ -z "${EMAIL_FROM}" ]]; then
  EMAIL_FROM="$(
    gcloud run services describe housing-scout-api \
      --project="${PROJECT_ID}" \
      --region="${REGION}" \
      --format="value(spec.template.spec.containers[0].env.filter(name:EMAIL_FROM).extract(value).flatten())" \
      --quiet 2>/dev/null || true
  )"
fi

if [[ -z "${BOOTSTRAP_ADMIN_EMAILS}" ]]; then
  echo "Error: BOOTSTRAP_ADMIN_EMAILS is required for initial deploy." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

yaml_escape() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//$'\n'/\\n}"
  printf '"%s"' "${value}"
}

write_env_line() {
  local file="$1"
  local key="$2"
  local value="$3"
  printf '%s: %s\n' "${key}" "$(yaml_escape "${value}")" >>"${file}"
}

secret_exists() {
  local name="$1"
  gcloud secrets describe "${name}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1
}

join_by_comma() {
  local IFS=','
  echo "$*"
}

echo "==> Checking optional secrets in Secret Manager..."
OPTIONAL_SHARED_SECRETS=()
for secret_name in RESEND_API_KEY SENTRY_DSN EMAIL_ACTION_SECRET; do
  if secret_exists "${secret_name}"; then
    OPTIONAL_SHARED_SECRETS+=("${secret_name}=${secret_name}:latest")
    echo "    Found optional secret: ${secret_name}"
  fi
done

API_SECRETS_LIST=(
  "DATABASE_URL=DATABASE_URL:latest"
  "BETTER_AUTH_SECRET=BETTER_AUTH_SECRET:latest"
  "GOOGLE_CLIENT_ID=GOOGLE_CLIENT_ID:latest"
  "GOOGLE_CLIENT_SECRET=GOOGLE_CLIENT_SECRET:latest"
  "GOOGLE_GENERATIVE_AI_API_KEY=GOOGLE_GENERATIVE_AI_API_KEY:latest"
  "${OPTIONAL_SHARED_SECRETS[@]}"
)
API_SECRETS="$(join_by_comma "${API_SECRETS_LIST[@]}")"

WORKER_SECRETS_LIST=(
  "DATABASE_URL=DATABASE_URL:latest"
  "BETTER_AUTH_SECRET=BETTER_AUTH_SECRET:latest"
  "GOOGLE_GENERATIVE_AI_API_KEY=GOOGLE_GENERATIVE_AI_API_KEY:latest"
  "${OPTIONAL_SHARED_SECRETS[@]}"
)
WORKER_SECRETS="$(join_by_comma "${WORKER_SECRETS_LIST[@]}")"

echo "==> Building and pushing images via Cloud Build (tag: ${TAG})..."
gcloud builds submit \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --config=cloudbuild.yaml \
  --substitutions="_REGION=${REGION},_REPO=${REPO},_TAG=${TAG},_VITE_SENTRY_DSN=${VITE_SENTRY_DSN}" \
  --quiet \
  .

MIGRATE_ENV_FILE="${TMP_DIR}/migrate.env.yaml"
: >"${MIGRATE_ENV_FILE}"
write_env_line "${MIGRATE_ENV_FILE}" "NODE_ENV" "production"
write_env_line "${MIGRATE_ENV_FILE}" "TZ" "UTC"
write_env_line "${MIGRATE_ENV_FILE}" "DB_CONNECTION_TIMEOUT_MS" "15000"

echo "==> Deploying migration & seed job (housing-scout-migrate)..."
gcloud run jobs deploy housing-scout-migrate \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${WORKER_IMAGE}" \
  --command="sh" \
  --args="-c,node packages/db/dist/migrate.js && node packages/db/dist/seed/run.js" \
  --service-account="${RUNTIME_SA}" \
  --memory=512Mi \
  --cpu=1 \
  --max-retries=1 \
  --task-timeout=300s \
  --env-vars-file="${MIGRATE_ENV_FILE}" \
  --set-secrets="DATABASE_URL=DATABASE_URL:latest" \
  --quiet

echo "==> Executing migration & seed job..."
gcloud run jobs execute housing-scout-migrate \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --wait \
  --quiet

API_ENV_FILE="${TMP_DIR}/api.env.yaml"
: >"${API_ENV_FILE}"
write_env_line "${API_ENV_FILE}" "NODE_ENV" "production"
write_env_line "${API_ENV_FILE}" "TZ" "UTC"
write_env_line "${API_ENV_FILE}" "DB_CONNECTION_TIMEOUT_MS" "10000"
write_env_line "${API_ENV_FILE}" "DB_HEALTH_CHECK_TIMEOUT_MS" "5000"
write_env_line "${API_ENV_FILE}" "DB_POOL_MAX" "5"
write_env_line "${API_ENV_FILE}" "LLM_MODEL_FAST" "${LLM_MODEL_FAST}"
write_env_line "${API_ENV_FILE}" "LLM_MODEL_REASONING" "${LLM_MODEL_REASONING}"
write_env_line "${API_ENV_FILE}" "LLM_MONTHLY_BUDGET_USD" "${LLM_MONTHLY_BUDGET_USD}"
write_env_line "${API_ENV_FILE}" "BOOTSTRAP_ADMIN_EMAILS" "${BOOTSTRAP_ADMIN_EMAILS}"
write_env_line "${API_ENV_FILE}" "OTEL_RECORD_LLM_IO" "false"
if [[ -n "${EMAIL_FROM}" ]]; then
  write_env_line "${API_ENV_FILE}" "EMAIL_FROM" "${EMAIL_FROM}"
fi
if [[ -n "${BETTER_AUTH_URL}" ]]; then
  write_env_line "${API_ENV_FILE}" "BETTER_AUTH_URL" "${BETTER_AUTH_URL}"
fi
if [[ -n "${WEB_APP_URL}" ]]; then
  write_env_line "${API_ENV_FILE}" "WEB_APP_URL" "${WEB_APP_URL}"
fi

echo "==> Deploying API service (housing-scout-api)..."
gcloud run deploy housing-scout-api \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${API_IMAGE}" \
  --service-account="${RUNTIME_SA}" \
  --allow-unauthenticated \
  --min-instances=0 \
  --max-instances=2 \
  --memory=512Mi \
  --cpu=1 \
  --port=8080 \
  --startup-probe="httpGet.path=/health,httpGet.port=8080,initialDelaySeconds=2,periodSeconds=10,timeoutSeconds=8,failureThreshold=6" \
  --env-vars-file="${API_ENV_FILE}" \
  --set-secrets="${API_SECRETS}" \
  --quiet

SERVICE_URL="$(
  gcloud run services describe housing-scout-api \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --format="value(status.url)" \
    --quiet
)"
SERVICE_URL="${SERVICE_URL%/}"

RESOLVED_WEB_APP_URL="${WEB_APP_URL:-${SERVICE_URL}}"
RESOLVED_BETTER_AUTH_URL="${BETTER_AUTH_URL:-${RESOLVED_WEB_APP_URL}}"

if [[ -z "${WEB_APP_URL}" || -z "${BETTER_AUTH_URL}" ]]; then
  echo "==> Updating API auth/web URLs to ${RESOLVED_WEB_APP_URL}..."
  gcloud run services update housing-scout-api \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --update-env-vars="BETTER_AUTH_URL=${RESOLVED_BETTER_AUTH_URL},WEB_APP_URL=${RESOLVED_WEB_APP_URL}" \
    --quiet
fi

WORKER_ENV_FILE="${TMP_DIR}/worker.env.yaml"
: >"${WORKER_ENV_FILE}"
write_env_line "${WORKER_ENV_FILE}" "NODE_ENV" "production"
write_env_line "${WORKER_ENV_FILE}" "TZ" "UTC"
write_env_line "${WORKER_ENV_FILE}" "DB_CONNECTION_TIMEOUT_MS" "10000"
write_env_line "${WORKER_ENV_FILE}" "DB_POOL_MAX" "5"
write_env_line "${WORKER_ENV_FILE}" "LLM_MODEL_FAST" "${LLM_MODEL_FAST}"
write_env_line "${WORKER_ENV_FILE}" "LLM_MODEL_REASONING" "${LLM_MODEL_REASONING}"
write_env_line "${WORKER_ENV_FILE}" "LLM_MONTHLY_BUDGET_USD" "${LLM_MONTHLY_BUDGET_USD}"
write_env_line "${WORKER_ENV_FILE}" "BETTER_AUTH_URL" "${RESOLVED_BETTER_AUTH_URL}"
write_env_line "${WORKER_ENV_FILE}" "WEB_APP_URL" "${RESOLVED_WEB_APP_URL}"
write_env_line "${WORKER_ENV_FILE}" "OTEL_RECORD_LLM_IO" "false"
if [[ -n "${EMAIL_FROM}" ]]; then
  write_env_line "${WORKER_ENV_FILE}" "EMAIL_FROM" "${EMAIL_FROM}"
fi

echo "==> Deploying worker job (housing-scout-worker)..."
gcloud run jobs deploy housing-scout-worker \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${WORKER_IMAGE}" \
  --service-account="${RUNTIME_SA}" \
  --memory=512Mi \
  --cpu=1 \
  --max-retries=1 \
  --task-timeout=900s \
  --env-vars-file="${WORKER_ENV_FILE}" \
  --set-secrets="${WORKER_SECRETS}" \
  --quiet

echo "==> Verifying live health endpoint at ${SERVICE_URL}/health..."
HEALTH_BODY="$(curl -fsS --retry 3 --retry-delay 2 "${SERVICE_URL}/health")"
echo "GET ${SERVICE_URL}/health -> ${HEALTH_BODY}"
if [[ "${HEALTH_BODY}" != '{"status":"ok","database":"up"}' ]]; then
  echo "Error: Unexpected health response." >&2
  exit 1
fi

echo "==> Deploy complete!"
echo "    Service URL: ${SERVICE_URL}"
echo "    OAuth Callback URI: ${RESOLVED_BETTER_AUTH_URL}/api/auth/callback/google"
