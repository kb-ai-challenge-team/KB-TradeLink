/**
 * 짧은 TTL 인메모리 캐시.
 *
 * 필요한 이유: 한 화면을 그리는 데 환율·시계열·시뮬레이션이 여러 번 필요하다.
 * 캐시가 없으면 782행 시계열 조회와 20,000경로 시뮬레이션이 요청마다 중복 실행되고,
 * Supabase 풀러의 커넥션 한도(pool_size 15)를 넘겨 500 이 난다.
 *
 * 인스턴스가 1대라는 운영 전제(토스 토큰 제약)와 같은 맥락이라 프로세스 로컬로 충분하다.
 * TTL 은 짧게 둬서 환율 신선도 표시가 어긋나지 않게 한다.
 */
interface Entry<T> {
  value: Promise<T>;
  expiresAt: number;
}

const store = new Map<string, Entry<unknown>>();

export function cached<T>(key: string, ttlMs: number, factory: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && hit.expiresAt > now) return hit.value;

  const value = factory().catch((error) => {
    // 실패한 결과를 캐시에 남기지 않는다
    store.delete(key);
    throw error;
  });
  store.set(key, { value, expiresAt: now + ttlMs });
  return value;
}

export function invalidate(prefix = ""): void {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}
