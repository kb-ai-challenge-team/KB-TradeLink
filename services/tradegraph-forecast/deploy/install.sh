#!/usr/bin/env bash
# Chronos-2 예측 서비스 설치 — Amazon Linux 2023 / t3.large (2 vCPU · 8GB)
#
# 반복 실행해도 안전하다. 이미 있는 건 건너뛴다.
# 실행: sudo bash deploy/install.sh   (services/tradegraph-forecast 안에서)

set -euo pipefail

APP_DIR=/opt/chronos-forecast
STATE_DIR=/var/lib/chronos
CACHE_DIR="${STATE_DIR}/hf-cache"
SERVICE_USER=chronos
MODEL_ID=amazon/chronos-2
MODEL_REVISION=29ec3766d36d6f73f0696f85560a422f50e8498c

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> 디스크 여유 확인"
# venv(torch 포함) ~2GB + 모델 ~0.5GB. 여유가 4GB 미만이면 설치 중간에 터진다.
AVAIL_MB=$(df -Pm / | awk 'NR==2 {print $4}')
if [ "${AVAIL_MB}" -lt 4096 ]; then
  echo "!! / 여유공간이 ${AVAIL_MB}MB 뿐입니다. 최소 4GB 가 필요합니다." >&2
  echo "   EBS 볼륨을 늘린 뒤 growpart /dev/nvme0n1 1 && xfs_growfs / 를 실행하세요." >&2
  exit 1
fi

echo "==> Python 3.11 설치 (AL2023 기본은 3.9 — contracts.py 의 TypeAlias 가 3.10+ 요구)"
if ! command -v python3.11 >/dev/null 2>&1; then
  dnf install -y python3.11 python3.11-pip
fi
python3.11 --version

echo "==> 서비스 계정·디렉터리"
id -u "${SERVICE_USER}" >/dev/null 2>&1 || useradd --system --home-dir "${STATE_DIR}" --shell /sbin/nologin "${SERVICE_USER}"
mkdir -p "${APP_DIR}" "${CACHE_DIR}"

echo "==> 소스 배치"
rm -rf "${APP_DIR}/tradegraph_forecast" "${APP_DIR}/deploy"
cp -r "${SRC_DIR}/tradegraph_forecast" "${APP_DIR}/"
cp -r "${SRC_DIR}/deploy" "${APP_DIR}/"
cp "${SRC_DIR}/requirements.txt" "${APP_DIR}/"

echo "==> venv + 의존성"
[ -d "${APP_DIR}/.venv" ] || python3.11 -m venv "${APP_DIR}/.venv"
PIP="${APP_DIR}/.venv/bin/pip"
"${PIP}" install --no-cache-dir --upgrade pip
# CPU 전용 wheel 을 먼저 넣는다. 기본 인덱스로 받으면 CUDA 런타임까지 딸려와
# 수 GB 를 더 먹고, 이 박스에는 GPU 가 없어 쓸모도 없다.
"${PIP}" install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu "torch>=2.2,<3"
"${PIP}" install --no-cache-dir -r "${APP_DIR}/requirements.txt"

echo "==> 모델 사전 다운로드 (revision 고정)"
# 여기서 한 번 받아두면 서비스는 LOCAL_FILES_ONLY=true 로 뜬다.
# 발표 중 네트워크가 끊기거나 HF 가 느려도 영향을 받지 않는다.
HF_HOME="${CACHE_DIR}" "${APP_DIR}/.venv/bin/python" - <<PY
from huggingface_hub import snapshot_download
path = snapshot_download(
    repo_id="${MODEL_ID}",
    revision="${MODEL_REVISION}",
    cache_dir="${CACHE_DIR}",
)
print("model cached at", path)
PY

chown -R "${SERVICE_USER}:${SERVICE_USER}" "${APP_DIR}" "${STATE_DIR}"

echo "==> systemd 유닛"
install -m 0644 "${SRC_DIR}/deploy/chronos-forecast.service" /etc/systemd/system/chronos-forecast.service
systemctl daemon-reload
systemctl enable chronos-forecast.service
systemctl restart chronos-forecast.service

echo "==> 기동 확인"
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8100/health >/dev/null 2>&1; then
    curl -fsS http://127.0.0.1:8100/health
    echo
    echo "완료. 127.0.0.1:8100 에서 동작합니다 (외부 노출 없음)."
    exit 0
  fi
  sleep 5
done

echo "!! 기동 실패. journalctl -u chronos-forecast -n 100 --no-pager 를 확인하세요." >&2
exit 1
