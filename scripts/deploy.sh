#!/usr/bin/env bash
#
# EC2 배포. 로컬에서 실행한다.
#
#   ./scripts/deploy.sh [host] [keypath]
#
# 실측으로 확인된 함정들이 반영돼 있다 (2026-07-30 검증):
#   · t3.small(1.9GB)에서 next build 는 스왑 없이도 되지만 --max-old-space-size 를 줘야 안전하다
#   · output:"standalone" 이라 `next start` 가 아니라 node .next/standalone/server.js 로 띄운다
#   · standalone 은 public/ 과 .next/static 을 자동 포함하지 않는다 — 직접 복사해야 한다
#   · AL2023 기본 nginx.conf 안의 server 블록이 conf.d 설정을 가린다 — 비활성화해야 한다
#   · pkill -f "standalone/server.js" 는 SSH 명령 문자열 자신을 매칭해 셸을 죽인다 — PID 로 종료한다
#   · 서비스 유닛 이름은 브랜딩 변경으로 tradepilot → tradelink 가 됐다 (2026-07-31).
#     이름을 하드코딩했더니 restart 만 조용히 실패하고 **구버전이 계속 떠 있었다** —
#     rsync·빌드가 성공해서 배포가 된 것처럼 보인다. 그래서 서버에서 실제 이름을 찾는다.
#   · 서버의 .next 를 지우지 않고 빌드하면 라우트를 추가했을 때 client reference
#     manifest 가 어긋나 전 화면이 500 이 된다 (2026-08-01 /review 추가 때 발생).
#     rsync --delete 가 .next 를 제외하므로 잔재가 계속 쌓인다.
#   · /api/health 만으로 배포 성공을 판정하면 안 된다. 위 사고 때 health 는 ok 였다.
set -euo pipefail

# 43.201.21.5 는 죽은 인스턴스다(2026-08-01 무응답 확인). 기본값이 죽은 주소를 가리키면
# 인자 없이 돌린 배포가 조용히 엉뚱한 곳으로 간다.
HOST="${1:-13.125.44.18}"
KEY="${2:-$HOME/security/kb-ai.pem}"
USER=ec2-user
REMOTE="$USER@$HOST"
SSH="ssh -i $KEY -o ConnectTimeout=15"
APP=/home/ec2-user/app

say() { printf "\n▸ %s\n" "$1"; }

say "소스 동기화"
# --delete 를 쓰므로 로컬에 없는 파일은 서버에서 지워진다. .env 는 제외 목록에 없어서
# 로컬 .env 가 비어 있으면 **서버 .env 가 삭제되고 앱이 죽는다**. worktree 를 새로 판
# 직후에 특히 쉽게 밟는다(.env 는 gitignore 라 따라오지 않는다). 먼저 막는다.
if [ ! -s .env ] || ! grep -q '^DATABASE_URL=postgres' .env; then
  echo "  ✗ 로컬 .env 가 없거나 DATABASE_URL 이 비어 있다." >&2
  echo "    이대로 rsync --delete 하면 서버 .env 가 지워진다. tradelink/.env 에서 복사하라." >&2
  exit 1
fi

rsync -az --delete \
  --exclude node_modules --exclude .next --exclude .git \
  --exclude .playwright-mcp --exclude logs \
  -e "ssh -i $KEY" ./ "$REMOTE:$APP/"

say "의존성 설치"
$SSH "$REMOTE" "cd $APP && corepack pnpm install --frozen-lockfile 2>&1 | tail -2"

# 유닛 이름을 빌드 전에 찾는다. 빌드 전에 서비스를 내려야 .next 를 지울 수 있다.
SERVICE="${SERVICE:-$($SSH "$REMOTE" "systemctl list-unit-files --type=service --no-legend | awk '{print \$1}' | grep -E '^(tradelink|tradepilot)\.service$' | head -1")}"
if [ -z "$SERVICE" ]; then
  echo "  ✗ tradelink/tradepilot 서비스 유닛을 찾지 못했다. SERVICE=<이름> 으로 지정하라." >&2
  exit 1
fi

say "동시 빌드 확인"
# 다른 세션이 같은 박스에서 빌드 중이면 next 가 "Another next build process is already
# running" 으로 죽거나, 더 나쁘게는 서로의 .next 를 반쯤 덮어써 manifest 가 깨진다.
# 실측: 2026-08-01 두 세션이 겹쳐 사이트 전체가 500 이 됐다. 겹치면 그냥 멈춘다.
# '[n]ext' 로 쓰는 이유: pgrep -f 는 원격에서 이 명령을 실행하는 셸의 명령줄까지
# 훑는다. 'next build' 라고 그대로 쓰면 자기 자신을 매칭해 **항상** 빌드가 도는
# 것으로 판정하고 배포가 영원히 막힌다. (헤더의 pkill 함정과 같은 이유)
if $SSH "$REMOTE" "pgrep -f '[n]ext build' >/dev/null"; then
  echo "  ✗ 서버에서 다른 빌드가 이미 돌고 있다. 끝난 뒤 다시 실행하라." >&2
  echo "    확인: ssh … \"pgrep -af '[n]ext build'\"" >&2
  exit 1
fi
echo "  진행 중인 빌드 없음"

say "서비스 중지 · 이전 빌드 정리"
# ★ .next 를 지우고 빌드한다.
#   rsync --delete 는 .next 를 제외하므로 서버의 .next 는 배포를 거듭할수록 이전
#   판본의 잔재를 쌓는다. 라우트를 새로 추가하면 client reference manifest 가
#   어긋나 **전 화면이 500** 이 된다 (2026-08-01 /review 추가 때 실제로 발생).
#   실행 중인 서버가 .next 를 잡고 있어 먼저 내려야 지워진다 — 지우는 동안
#   서버가 읽으면 ENOENT 로 빌드가 깨진다.
#   대가는 빌드 시간만큼의 다운타임(약 1분)이다. 조용히 깨진 배포보다 낫다.
$SSH "$REMOTE" "sudo systemctl stop $SERVICE && cd $APP && rm -rf .next && echo '  중지·정리 완료'"

say "빌드"
# 빌드를 SSH 세션에 매달아 두지 않는다.
#
# 실측(2026-08-01): 세션에 붙은 채로 돌리면 라우트 표까지 출력한 뒤 SIGTERM(exit 143)으로
# 죽는 경우가 있다. 죽는 지점이 하필 **standalone 번들을 쓰기 직전**이라
# `.next/server` 와 `.next/static` 은 남고 `.next/standalone` 만 통째로 사라진다.
# 그 상태로 재시작하면 서비스는 active 인데 전 페이지가 500 이 된다
# (Cannot find module '.next/standalone/.next/server/middleware-manifest.json').
# 빌드 로그만 보면 성공으로 보여서 원인을 찾는 데 오래 걸린다.
#
# setsid 로 떼어 내면 세션이 끊겨도 살아남는다. 끝날 때까지 여기서 기다린다.
#
# 완료 판정에 pgrep 을 쓰지 않는다. `pgrep -f 'next.*build'` 는 **자기 자신의 SSH
# 명령 문자열**을 매칭해 영원히 끝나지 않는다(이 스크립트가 pkill 에 대해 위에
# 적어 둔 함정과 같은 것이다). 빌드가 끝난 뒤 종료코드를 파일로 남기고 그 파일을 기다린다.
$SSH "$REMOTE" "cd $APP && rm -f /tmp/build.log /tmp/build.done && \
  setsid nohup sh -c 'NODE_OPTIONS=--max-old-space-size=1400 corepack pnpm run build > /tmp/build.log 2>&1; echo \$? > /tmp/build.done' \
  > /dev/null 2>&1 < /dev/null & echo 시작"
$SSH "$REMOTE" "while [ ! -f /tmp/build.done ]; do sleep 5; done; tail -4 /tmp/build.log; exit \$(cat /tmp/build.done)"

# 번들이 실제로 나왔는지 확인한다. 없으면 여기서 멈춘다 —
# 재시작까지 진행하면 방금 죽인 것이 무엇인지 모르는 채로 서비스가 내려간다.
$SSH "$REMOTE" "test -f $APP/.next/standalone/server.js" || {
  echo "  ✗ 빌드가 .next/standalone 을 만들지 못했다. 서버의 /tmp/build.log 를 확인하라." >&2
  echo "    이 상태로 재시작하면 전 페이지가 500 이 된다. 기존 서비스는 건드리지 않고 중단한다." >&2
  exit 1
}

say "standalone 자산 배치"
# standalone 번들은 static/public 을 포함하지 않는다
# 인계 PDF 는 assets/fonts 의 Pretendard 를 process.cwd() 기준으로 읽는다.
# 서비스가 standalone 디렉터리에서 뜨는 경우를 대비해 같이 복사한다.
# Base Graph 는 process.cwd() 기준 경로로 읽는다(해시 검증 때문에 번들링하지 않는다).
# 판본을 여기 적지 않는다 — 경로는 TRADEGRAPH_BASE_GRAPH_PATH 가 정하고,
# data/tradegraph 를 통째로 복사하므로 어느 판본을 가리켜도 따라온다.
# 이것도 standalone 이 자동으로 안 가져오는 자산이라 직접 복사해야 한다 —
# 빠뜨리면 /api/tradegraph/* 가 MANIFEST.json ENOENT 로 전부 죽는다.
$SSH "$REMOTE" "cd $APP && cp -r public .next/standalone/ && cp -r assets .next/standalone/ && mkdir -p .next/standalone/data && cp -r data/tradegraph .next/standalone/data/ && mkdir -p .next/standalone/.next && cp -r .next/static .next/standalone/.next/"

say "서비스 기동"
echo "  유닛 $SERVICE"
$SSH "$REMOTE" "sudo systemctl restart $SERVICE && sleep 5 && systemctl is-active $SERVICE"

say "확인"
# 상세 진단은 토큰이 있어야 열린다. 서버의 .env 를 그대로 읽어 쓴다 —
# 토큰을 로컬 셸이나 ps 출력에 남기지 않기 위해서다.
$SSH "$REMOTE" "cd $APP && set -a && . ./.env && set +a && curl -s --max-time 20 -H \"Authorization: Bearer \$HEALTH_TOKEN\" localhost/api/health" | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(f\"  status   {d['status']} (mode={d['mode']})\")
for k,v in d['services'].items():
    print(f\"  {k:9} {v.get('status')}\")
"
say "화면 확인"
# ★ /api/health 만 보면 안 된다.
#   health 는 런타임·DB·환율 공급자만 본다. 2026-08-01 배포에서 client reference
#   manifest 가 깨져 **전 화면이 500** 인데도 health 는 ok 를 돌려줬고, 배포가
#   성공한 것으로 보고됐다. 실제로 화면이 뜨는지 여기서 확인한다.
#
#   경로를 늘릴 때는 "깨지면 사용자가 바로 아는" 것만 넣는다. 목록이 길어지면
#   배포가 느려지고, 느려지면 다음 사람이 이 단계를 지운다.
ROUTES="/dashboard /trades /market /graph /review /api/tradegraph/proposals"
FAILED=""
for route in $ROUTES; do
  code=$($SSH "$REMOTE" "curl -s -o /dev/null --max-time 20 -w '%{http_code}' localhost$route" || echo "000")
  printf "  %-32s %s\n" "$route" "$code"
  case "$code" in
    2*|3*) ;;
    *) FAILED="$FAILED $route($code)" ;;
  esac
done
if [ -n "$FAILED" ]; then
  echo "" >&2
  echo "  ✗ 배포는 끝났지만 화면이 뜨지 않는다:$FAILED" >&2
  echo "    로그: ssh … 'journalctl -u $SERVICE --since \"-5 min\" | tail -30'" >&2
  echo "    manifest 오류면 서버에서 .next 를 지우고 다시 빌드해야 한다." >&2
  exit 1
fi

printf "\n  http://%s/\n\n" "$HOST"
