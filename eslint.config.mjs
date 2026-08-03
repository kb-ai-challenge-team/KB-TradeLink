import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      /**
       * fixture 상수 재도입 차단.
       *
       * 이 프로젝트의 가장 큰 결함은 화면·규칙엔진·챗이 `lib/fixtures/demo-deal.ts`
       * 를 직접 import 해서, 사용자가 무엇을 입력하든 같은 결과가 나온 것이었다.
       * 모든 파생 계산은 DealTwin 의 순수 함수여야 한다.
       *
       * 새 시연 데이터가 필요하면 상수가 아니라 `scripts/seed-demo-deal.ts` 로
       * DB 에 행을 넣는다 — 신규 거래와 코드 경로가 100% 같아야 한다.
       */
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/lib/fixtures/*", "@/lib/fixtures/*"],
              message:
                "fixture 상수를 import 하지 마세요. 계산은 DealTwin 에서 파생시키고, " +
                "시연 데이터가 필요하면 scripts/seed-demo-deal.ts 로 DB 에 넣으세요.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
