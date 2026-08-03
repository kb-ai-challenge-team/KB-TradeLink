"""기동 직후 실제 추론을 1회 돌려 warm 경로를 만든다.

systemd ExecStartPost 에서 실행된다. 이게 끝나야 유닛이 active 로 올라가므로,
서비스가 "떴다"고 표시되는 순간부터 사용자 요청이 warm 경로를 탄다.

워밍업 실패로 서비스를 죽이지는 않는다 (exit 0). 모델은 살아 있는데
워밍업 요청 하나가 실패했다고 전체를 내리면 가용성이 더 나빠진다.
"""

from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/chronos-forecast/deploy")
from payload import build_request  # noqa: E402

BASE = "http://127.0.0.1:8100"
READY_TIMEOUT_SEC = 420


def wait_ready() -> bool:
    deadline = time.monotonic() + READY_TIMEOUT_SEC
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{BASE}/health", timeout=5) as response:
                body = json.loads(response.read())
                if body.get("ready") is True:
                    return True
                print(f"[warmup] not ready yet: {body.get('error') or body.get('status')}")
        except (urllib.error.URLError, OSError, ValueError) as exc:
            print(f"[warmup] waiting for service: {exc}")
        time.sleep(5)
    return False


def main() -> int:
    if not wait_ready():
        print("[warmup] 서비스가 준비되지 않아 워밍업을 건너뜁니다.", file=sys.stderr)
        return 0

    request = urllib.request.Request(
        f"{BASE}/forecast",
        data=json.dumps(build_request()).encode(),
        headers={"content-type": "application/json"},
        method="POST",
    )
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            body = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        print(f"[warmup] HTTP {exc.code}: {exc.read()[:400]!r}", file=sys.stderr)
        return 0
    except (urllib.error.URLError, OSError) as exc:
        print(f"[warmup] 실패: {exc}", file=sys.stderr)
        return 0

    elapsed = time.monotonic() - started
    points = len(body.get("quantiles", []))
    print(f"[warmup] 완료 — {elapsed:.1f}s · quantile {points}개 · model={body.get('modelName')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
