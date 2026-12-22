# 도면·일람표 변환기

구조 일람표 PDF에서 배근 정보를 읽어 구조 평면도 PDF의 부호 옆에 주석으로 넣는 웹 도구입니다. 벽체·보·기둥·기초를 지원합니다.
AI를 쓰지 않습니다. PDF의 텍스트 레이어를 규칙으로 읽으며, 도면은 외부로 전송되지 않고 브라우저 안에서만 처리됩니다.
처음 한 번 인터넷에 연결해 열면 이후에는 오프라인에서도 동작합니다.

CAD 출력 시 "텍스트를 선으로 변환" 옵션을 꺼야 합니다. 삽입 결과의 최종 확인은 담당자가 합니다.

## 개발

Node.js 24.22.1과 pnpm 11.2.0을 사용합니다.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

| 명령         | 동작                                                         |
| ------------ | ------------------------------------------------------------ |
| `pnpm build` | 정적 파일과 오프라인 캐시 목록을 `docs`에 생성               |
| `pnpm test`  | 이전 단일 HTML과 새 빌드의 인식 결과·출력 파일이 같은지 비교 |
| `pnpm check` | 포맷, Oxlint, 타입, Knip 검사                                |
| `pnpm fmt`   | Oxfmt로 소스 정리                                            |

`pnpm test`는 `docs`의 빌드 결과를 검사하므로 `pnpm build` 다음에 실행합니다. Chromium이 없으면 `pnpm exec playwright install chromium`으로 받습니다.

## 코드 구조

- `src/app`: 화면 골격 (React 19, TypeScript). 구성은 CM포켓과 같고 색상은 이전 버전을 유지
- `src/styles`: 화면 틀, 메뉴, 결과 표, 정착·이음표 스타일
- `src/engine/annotator.js`: 일람표 인식, 주석 배치, PDF 생성을 담당하는 엔진. 결과 영역을 id로 찾아 채웁니다.
- `src/sw.ts`, `scripts/build-service-worker.mjs`: 오프라인 캐시 (Serwist)
- `tests`: 모의 도면과 비교 테스트. 실제 현장 도면은 저장소에 넣지 않습니다.
- `legacy/Wall_text_v2.17.html`: 전환 전 단일 HTML 버전. 내려받아 더블클릭하면 실행됩니다(인터넷 필요).

pdf.js는 3.11.174로 고정했습니다. 버전에 따라 글자를 나누는 방식이 달라져 인식 결과가 바뀔 수 있습니다.
이 버전의 알려진 취약점(CVE-2024-4367)은 `isEvalSupported: false`로 막았습니다.

## 배포

GitHub Pages가 `main` 브랜치의 `/docs` 폴더를 제공합니다. 소스를 고치면 `pnpm build` 후 `docs`도 함께 커밋합니다.

## 라이브러리

pdf.js(Apache-2.0), pdf-lib·fontkit·React·Serwist·Phosphor Icons(MIT), JSZip(MIT 또는 GPL-3.0), 나눔고딕([OFL](public/fonts/OFL.txt)), Pretendard·Inter(OFL)
